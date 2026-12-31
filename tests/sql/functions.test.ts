import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createDatabase, id, vec } from '../helpers/database';

const [alice, bob] = [id(1), id(2)];
const [project, otherProject, bobProject] = [id(10), id(11), id(20)];
const MODEL = 'embed-multilingual-v3.0';
let db: PGlite;

beforeAll(async () => {
    db = await createDatabase('complete_setup.sql');
    await db.query(`INSERT INTO auth.users (id) VALUES ($1), ($2)`, [alice, bob]);
    await db.query(`INSERT INTO projects (id, user_id, name) VALUES ($1,$2,'a'), ($3,$2,'b'), ($4,$5,'c')`,
        [project, alice, otherProject, bobProject, bob]);
});
afterAll(() => db.close());

const addMemory = (content: string, embedding: string | null, projectId = project, userId = alice, model: string | null = MODEL) =>
    db.query(`INSERT INTO memory_chunks (user_id, project_id, content, embedding, metadata) VALUES ($1,$2,$3,$4,$5)`,
        [userId, projectId, content, embedding, model ? { embedding_model: model } : {}]);

describe('search_memories', () => {
    beforeAll(async () => {
        await addMemory('exact', vec(1));
        await addMemory('close', vec(1, 0.5));
        await addMemory('orthogonal', vec(0, 0, 1));
        await addMemory('no embedding', null);
        await addMemory('old english model', vec(1), project, alice, null);
        await addMemory('other project', vec(1), otherProject);
        await addMemory('other user', vec(1), bobProject, bob);
    });

    const search = (args: string, params: unknown[]) =>
        asService<{ content: string; similarity: number; metadata: unknown }>(db, `SELECT * FROM search_memories(${args})`, params);

    it('returns only this project and user, best match first, above the threshold', async () => {
        const rows = await search('$1::text::vector, $2, $3, 0.4, 8', [vec(1), project, alice]);
        expect(rows.map(r => r.content)).toEqual(['exact', 'close']);
        expect(rows[0].similarity).toBeCloseTo(1);
        expect(rows[1].similarity).toBeCloseTo(1 / Math.hypot(1, 0.5));
        expect(rows[0].metadata).toEqual({ embedding_model: MODEL });
    });

    it('honours the result limit', async () => {
        expect(await search('$1::text::vector, $2, $3, 0.4, 1', [vec(1), project, alice])).toHaveLength(1);
    });

    it('never compares vectors from different embedding models', async () => {
        const rows = await search(`$1::text::vector, $2, $3, 0.4, 8, 'embed-english-v3.0'`, [vec(1), project, alice]);
        expect(rows.map(r => r.content)).toEqual(['old english model']);
    });

    it('returns nothing for a project and user that do not belong together', async () => {
        expect(await search('$1::text::vector, $2, $3, 0.4, 8', [vec(1), bobProject, alice])).toEqual([]);
    });

    it('cannot be called with a public key', async () => {
        for (const user of [alice, null]) {
            await expect(asUser(db, user, `SELECT * FROM search_memories($1::text::vector, $2, $3)`, [vec(1), bobProject, bob]))
                .rejects.toThrow(/permission denied/);
        }
    });
});

describe('concept weights', () => {
    it('grow past 2 with every repeated mention', async () => {
        const [{ id: conceptId }] = await asService<{ id: string }>(db,
            `INSERT INTO concepts (project_id, user_id, label) VALUES ($1,$2,'rlhf') RETURNING id`, [project, alice]);
        for (let i = 0; i < 4; i++) await asService(db, `SELECT increment_concept_weights(ARRAY[$1]::uuid[])`, [conceptId]);
        expect(await asService(db, `SELECT weight FROM concepts WHERE id = $1`, [conceptId])).toEqual([{ weight: 5 }]);
    });
});

describe('consume_rate_limit', () => {
    const hit = async (key: string, limit = 2, window = 60) =>
        (await asService<{ allowed: boolean; retry_after: number }>(db, `SELECT * FROM consume_rate_limit($1,$2,$3)`, [key, limit, window]))[0];

    it('allows up to the limit, then blocks and says when to retry', async () => {
        expect((await hit('k')).allowed).toBe(true);
        expect((await hit('k')).allowed).toBe(true);
        const blocked = await hit('k');
        expect(blocked.allowed).toBe(false);
        expect(blocked.retry_after).toBeGreaterThan(0);
        expect(blocked.retry_after).toBeLessThanOrEqual(60);
        expect((await hit('someone else')).allowed).toBe(true);
    });

    it('starts a new window after the old one expires', async () => {
        await hit('expiring', 1); await hit('expiring', 1);
        await db.query(`UPDATE rate_limits SET expires_at = now() - interval '1 second' WHERE key = 'expiring'`);
        expect((await hit('expiring', 1)).allowed).toBe(true);
    });

    it('cannot be read or reset with a public key', async () => {
        await expect(asUser(db, alice, `SELECT * FROM rate_limits`)).rejects.toThrow(/permission denied/);
        await expect(asUser(db, alice, `SELECT * FROM consume_rate_limit('k', 1, 1)`)).rejects.toThrow(/permission denied/);
    });
});

describe('saving messages', () => {
    it('rolls back the whole batch when one row is invalid, keeping what was there', async () => {
        const session = id(30);
        await db.query(`INSERT INTO sessions (id, project_id, user_id) VALUES ($1,$2,$3)`, [session, project, alice]);
        const insert = `INSERT INTO messages (id, session_id, project_id, user_id, role, content) VALUES `;
        await db.query(`${insert} ($1,$2,$3,$4,'user','kept')`, [id(31), session, project, alice]);
        await expect(db.query(`${insert} ($1,$2,$3,$4,'assistant','new'), ($5,$2,$3,$4,'system','bad role')`,
            [id(32), session, project, alice, id(33)])).rejects.toThrow(/check constraint/);
        expect((await db.query(`SELECT content FROM messages WHERE session_id = $1`, [session])).rows).toEqual([{ content: 'kept' }]);
    });
});
