import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, createDatabase, id } from '../helpers/database';

const [owner, member, outsider] = [id(1), id(2), id(3)];
const [privateServer, publicServer] = [id(40), id(41)];
const [ownerProject, outsiderProject, ownerSession] = [id(10), id(11), id(12)];
let db: PGlite;

beforeAll(async () => {
    db = await createDatabase('complete_setup.sql');
    await db.query(`INSERT INTO auth.users (id) VALUES ($1),($2),($3)`, [owner, member, outsider]);
    await db.query(`INSERT INTO research_servers (id, name, owner_id, invite_code, is_public, members_count) VALUES
        ($1,'private',$3,'CLR-PRIVATE',false,0), ($2,'public',$3,'CLR-PUBLIC',true,0)`, [privateServer, publicServer, owner]);
    await db.query(`INSERT INTO server_members (server_id, user_id, role) VALUES
        ($1,$3,'owner'), ($1,$4,'member'), ($2,$3,'owner')`, [privateServer, publicServer, owner, member]);
    await db.query(`INSERT INTO server_messages (server_id, user_id, user_name, content) VALUES ($1,$2,'Owner','hello')`, [privateServer, owner]);
    await db.query(`INSERT INTO projects (id, user_id, name) VALUES ($1,$2,'mine'), ($3,$4,'theirs')`,
        [ownerProject, owner, outsiderProject, outsider]);
    await db.query(`INSERT INTO sessions (id, project_id, user_id) VALUES ($1,$2,$3)`, [ownerSession, ownerProject, owner]);
});
afterAll(() => db.close());

describe('server access (formerly infinite recursion)', () => {
    const servers = (user: string) =>
        asUser<{ name: string }>(db, user, `SELECT name FROM research_servers ORDER BY name`).then(r => r.map(x => x.name));

    it('shows members their servers and everyone else only public ones', async () => {
        expect(await servers(owner)).toEqual(['private', 'public']);
        expect(await servers(member)).toEqual(['private', 'public']);
        expect(await servers(outsider)).toEqual(['public']);
    });

    it('lets members read messages, which also authorises Realtime, and no one else', async () => {
        const read = (user: string | null) => asUser(db, user, `SELECT content FROM server_messages`);
        expect(await read(owner)).toEqual([{ content: 'hello' }]);
        expect(await read(member)).toEqual([{ content: 'hello' }]);
        expect(await read(outsider)).toEqual([]);
        expect(await read(null)).toEqual([]);
    });

    it('shows the owner every membership and a member only their own', async () => {
        const read = (user: string) => asUser(db, user, `SELECT user_id FROM server_members WHERE server_id = $1`, [privateServer]);
        expect(await read(owner)).toHaveLength(2);
        expect(await read(member)).toEqual([{ user_id: member }]);
        expect(await read(outsider)).toEqual([]);
    });

    it('never exposes invite codes through the public API', async () => {
        await expect(asUser(db, outsider, `SELECT invite_code FROM research_servers`)).rejects.toThrow(/permission denied/);
    });

    it('blocks joining, impersonating and changing visibility without going through the API', async () => {
        await expect(asUser(db, outsider, `INSERT INTO server_members (server_id, user_id, role) VALUES ($1,$2,'owner')`,
            [privateServer, outsider])).rejects.toThrow(/row-level security/);
        await expect(asUser(db, member, `INSERT INTO server_messages (server_id, user_id, user_name, role, content) VALUES ($1,$2,'Owner','ai','fake')`,
            [privateServer, member])).rejects.toThrow(/row-level security/);
        await expect(asUser(db, owner, `UPDATE research_servers SET is_public = false WHERE id = $1`, [publicServer]))
            .rejects.toThrow(/permission denied/);
    });

    it('lets a member leave and keeps the member count right', async () => {
        await db.query(`INSERT INTO server_members (server_id, user_id) VALUES ($1,$2)`, [publicServer, member]);
        await asUser(db, member, `DELETE FROM server_members WHERE server_id = $1`, [publicServer]);
        expect((await db.query(`SELECT members_count FROM research_servers WHERE id = $1`, [publicServer])).rows)
            .toEqual([{ members_count: 1 }]);
    });
});

describe('project data', () => {
    it.each([
        ['a memory', `INSERT INTO memory_chunks (project_id, user_id, content) VALUES ($1,$2,'x')`],
        ['a concept', `INSERT INTO concepts (project_id, user_id, label) VALUES ($1,$2,'x')`],
        ['a session', `INSERT INTO sessions (project_id, user_id) VALUES ($1,$2)`],
        ['a digest', `INSERT INTO research_digests (project_id, user_id) VALUES ($1,$2)`],
    ])('stops a user attaching %s to someone else\'s project', async (_name, sql) => {
        await expect(asUser(db, outsider, sql, [ownerProject, outsider])).rejects.toThrow(/row-level security/);
        await expect(asUser(db, outsider, sql, [outsiderProject, outsider])).resolves.toBeDefined();
    });

    it('stops a user writing into someone else\'s session', async () => {
        const sql = `INSERT INTO messages (session_id, project_id, user_id, role, content) VALUES ($1,$2,$3,'user','x')`;
        await expect(asUser(db, outsider, sql, [ownerSession, ownerProject, outsider])).rejects.toThrow(/row-level security/);
        await expect(asUser(db, owner, sql, [ownerSession, ownerProject, owner])).resolves.toBeDefined();
    });

    it('hides projects from other users', async () => {
        expect(await asUser(db, outsider, `SELECT name FROM projects`)).toEqual([{ name: 'theirs' }]);
        expect(await asUser(db, null, `SELECT name FROM projects`)).toEqual([]);
    });
});
