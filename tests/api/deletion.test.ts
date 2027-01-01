import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Backend, events, request, startBackend, type TestUser } from '../helpers/backend';
import * as chat from '@/app/api/chat/route';
import * as projects from '@/app/api/projects/route';
import * as sessions from '@/app/api/sessions/route';
import { storeMemory } from '@/lib/memory/store';

const PROJECT = randomUUID();
const OTHER_PROJECT = randomUUID();
const TABLES = ['projects', 'sessions', 'messages', 'memory_chunks', 'concepts', 'concept_relationships', 'research_digests'] as const;

let backend: Backend;
let user: TestUser;

beforeAll(async () => { backend = await startBackend(); });
beforeEach(async () => {
    await backend.reset();
    user = await backend.addUser();
    await backend.sql(`INSERT INTO projects (id, user_id, name) VALUES ($1, $3, 'Sleep'), ($2, $3, 'Other')`, [PROJECT, OTHER_PROJECT, user.id]);
    backend.setReply(({ stream, messages }) => {
        if (stream) return 'Sleep consolidates memory by replaying recent experience during slow wave sleep.';
        const prompt = JSON.stringify(messages);
        if (prompt.includes('Extract key concepts')) return JSON.stringify({ concepts: ['sleep', 'memory'], relationships: [{ from: 'sleep', to: 'memory', type: 'supports', strength: 0.9 }] });
        if (prompt.includes('structured summary')) return JSON.stringify({ title: 'Sleep', summary: 'Sleep helps.' });
        return '{}';
    });
});

/** Opens a session, asks one question in it and optionally ends it. */
async function converse(projectId: string, { end = false } = {}): Promise<string> {
    const { session } = await (await sessions.POST(request(user, '/api/sessions', { body: { projectId } }))).json();
    await events(await chat.POST(request(user, '/api/chat', {
        body: { projectId, sessionId: session.id, message: 'How does sleep affect memory?', userMessageId: randomUUID(), assistantMessageId: randomUUID() },
    })));
    if (end) await sessions.PATCH(request(user, '/api/sessions', { method: 'PATCH', body: { projectId, sessionId: session.id } }));
    return session.id;
}
const deleteSession = (sessionId: string) => sessions.DELETE(request(user, `/api/sessions?projectId=${PROJECT}&sessionId=${sessionId}`, { method: 'DELETE' }));
const deleteProject = (as = user) => projects.DELETE(request(as, `/api/projects?id=${PROJECT}`, { method: 'DELETE' }));
const rows = async (projectId: string) => Object.fromEntries(await Promise.all(TABLES.map(async table => {
    const column = table === 'projects' ? 'id' : 'project_id';
    return [table, (await backend.sql(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [projectId])).length];
})));
const NOTHING = Object.fromEntries(TABLES.map(table => [table, 0]));

describe('deleting a session', () => {
    it('removes its messages and memories, and nothing else', async () => {
        const first = await converse(PROJECT, { end: true });
        await converse(PROJECT);
        await storeMemory({ userId: user.id, projectId: PROJECT, content: 'A note the user saved.', sourceType: 'note', sourceLabel: 'Note' });
        expect(await rows(PROJECT)).toMatchObject({ sessions: 2, messages: 4, memory_chunks: 4, concepts: 2 });

        expect((await deleteSession(first)).status).toBe(200);
        // Left: the other conversation with its memory, the note and the concepts
        expect(await rows(PROJECT)).toMatchObject({ projects: 1, sessions: 1, messages: 2, memory_chunks: 2, concepts: 2, concept_relationships: 1 });
        expect(await backend.sql('SELECT 1 FROM sessions WHERE id = $1', [first])).toHaveLength(0);
        expect((await deleteSession(first)).status).toBe(404);
    });

    it('finds the memories of conversations longer than one page', async () => {
        const id = await converse(PROJECT);
        await backend.sql(`WITH m AS (INSERT INTO messages (session_id, project_id, user_id, role, content) SELECT $1, $2, $3, 'assistant', 'x' FROM generate_series(1, 1100) RETURNING id)
            INSERT INTO memory_chunks (project_id, user_id, content, metadata) SELECT $2, $3, 'x', jsonb_build_object('dedupe_key', 'answer:' || id) FROM m`, [id, PROJECT, user.id]);
        expect((await deleteSession(id)).status).toBe(200);
        expect(await rows(PROJECT)).toMatchObject({ sessions: 0, messages: 0, memory_chunks: 0 });
    });

    it('can be repeated after a failure part-way', async () => {
        const id = await converse(PROJECT);
        for (const step of [/^DELETE \/memory_chunks/, /^DELETE \/messages/, /^DELETE \/sessions/]) {
            backend.failOn(step);
            expect((await deleteSession(id)).status).toBe(500);
            expect(await rows(PROJECT)).toMatchObject({ sessions: 1 });
        }
        backend.failOn(null);
        expect((await deleteSession(id)).status).toBe(200);
        expect(await rows(PROJECT)).toMatchObject({ sessions: 0, messages: 0, memory_chunks: 0 });
    });
});

describe('deleting a project', () => {
    beforeEach(async () => {
        for (const id of [PROJECT, OTHER_PROJECT]) {
            await converse(id, { end: true });
            await backend.sql('INSERT INTO research_digests (project_id, user_id) VALUES ($1, $2)', [id, user.id]);
        }
    });

    it('removes everything stored for it and leaves other projects alone', async () => {
        const other = await rows(OTHER_PROJECT);
        expect(Object.values(await rows(PROJECT)).every(count => Number(count) > 0)).toBe(true);
        expect((await deleteProject()).status).toBe(200);
        expect(await rows(PROJECT)).toEqual(NOTHING);
        expect(await rows(OTHER_PROJECT)).toEqual(other);
        expect((await deleteProject()).status).toBe(404);
    });

    it('works on a database whose references do not cascade', async () => {
        const constraints = await backend.sql<{ name: string; tbl: string; def: string }>(
            `SELECT conname AS name, conrelid::regclass::text AS tbl, pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE contype = 'f' AND confrelid IN ('projects'::regclass, 'sessions'::regclass, 'concepts'::regclass)`);
        expect(constraints.length).toBeGreaterThan(6);
        const redefine = async (change: (def: string) => string) => {
            for (const { name, tbl, def } of constraints) {
                await backend.sql(`ALTER TABLE ${tbl} DROP CONSTRAINT ${name}`);
                await backend.sql(`ALTER TABLE ${tbl} ADD CONSTRAINT ${name} ${change(def)}`);
            }
        };
        await redefine(def => def.replace(' ON DELETE CASCADE', ''));
        try {
            const other = await rows(OTHER_PROJECT);
            expect((await deleteProject()).status).toBe(200);
            expect(await rows(PROJECT)).toEqual(NOTHING);
            expect(await rows(OTHER_PROJECT)).toEqual(other);
        } finally {
            await redefine(def => def);
        }
    });

    it('reports a failure and keeps the project', async () => {
        const before = await rows(PROJECT);
        backend.failOn(/^DELETE \/projects/);
        expect((await deleteProject()).status).toBe(500);
        expect(await rows(PROJECT)).toEqual(before);
    });

    it('is refused for the shared demo account, as is deleting a session', async () => {
        const demo = await backend.addUser({ app_metadata: { is_demo: true } });
        await backend.sql('UPDATE projects SET user_id = $1 WHERE id = $2', [demo.id, PROJECT]);
        expect((await deleteProject(demo)).status).toBe(403);
        expect((await sessions.DELETE(request(demo, `/api/sessions?projectId=${PROJECT}&sessionId=${randomUUID()}`, { method: 'DELETE' }))).status).toBe(403);
        expect(await rows(PROJECT)).toMatchObject({ projects: 1, sessions: 1 });
    });
});
