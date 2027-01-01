import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Backend, request, startBackend, type TestUser } from '../helpers/backend';
import * as brief from '@/app/api/brief/route';
import * as chat from '@/app/api/chat/route';
import * as deepResearch from '@/app/api/deep-research/route';
import * as digest from '@/app/api/digest/route';
import * as evolution from '@/app/api/evolution/route';
import * as graph from '@/app/api/graph/route';
import * as graphNode from '@/app/api/graph/node/route';
import * as hypotheses from '@/app/api/hypotheses/route';
import * as memory from '@/app/api/memory/route';
import * as metrics from '@/app/api/projects/metrics/route';
import * as predict from '@/app/api/predict/route';
import * as projects from '@/app/api/projects/route';
import * as seed from '@/app/api/seed/route';
import * as serendipity from '@/app/api/serendipity/route';
import * as sessions from '@/app/api/sessions/route';
import * as settings from '@/app/api/settings/route';
import * as steelman from '@/app/api/steelman/route';
import { extractAndStoreConcepts, storeMemory } from '@/lib/memory/store';
import type { NextRequest } from 'next/server';

type Handler = (req: NextRequest) => Promise<Response>;
interface Call { handler: Handler; path: (projectId: string) => string; method?: string; body?: (projectId: string) => unknown }

const SESSION = randomUUID();
const post = (handler: Handler, extra: object = {}): Call => ({ handler, path: () => '/api', body: projectId => ({ projectId, ...extra }) });
const get = (handler: Handler, extra = ''): Call => ({ handler, path: projectId => `/api?projectId=${projectId}${extra}` });

/** Every route that works on one project. */
const PROJECT_ROUTES: Record<string, Call> = {
    'POST brief': post(brief.POST),
    'POST hypotheses': post(hypotheses.POST),
    'POST chat': post(chat.POST, { message: 'hello', sessionId: SESSION, userMessageId: randomUUID(), assistantMessageId: randomUUID() }),
    'POST memory (note)': post(memory.POST, { type: 'text', content: 'a note that is long enough to be stored' }),
    'POST memory (url)': post(memory.POST, { type: 'url', url: 'https://example.com' }),
    'GET memory': get(memory.GET),
    'GET memory (search)': get(memory.GET, '&query=anything'),
    'POST deep-research': post(deepResearch.POST, { query: 'a question' }),
    'GET digest': get(digest.GET),
    'POST digest': post(digest.POST),
    'GET evolution': get(evolution.GET),
    'GET predict': get(predict.GET),
    'GET graph': get(graph.GET),
    'GET graph/node': get(graphNode.GET, `&conceptId=${randomUUID()}`),
    'GET metrics': get(metrics.GET),
    'POST seed': post(seed.POST),
    'POST serendipity': post(serendipity.POST, { query: 'anything' }),
    'POST steelman': post(steelman.POST, { position: 'a position' }),
    'GET sessions': get(sessions.GET),
    'GET session': get(sessions.GET, `&sessionId=${SESSION}`),
    'POST sessions': post(sessions.POST),
    'PUT sessions': { ...post(sessions.PUT, { sessionId: SESSION, messages: [{ id: randomUUID(), role: 'user', content: 'x' }] }), method: 'PUT' },
    'DELETE sessions': { ...get(sessions.DELETE, `&sessionId=${SESSION}`), method: 'DELETE' },
    'DELETE projects': { handler: projects.DELETE, path: projectId => `/api/projects?id=${projectId}`, method: 'DELETE' },
    'PATCH sessions': { ...post(sessions.PATCH, { sessionId: SESSION }), method: 'PATCH' },
};

let backend: Backend;
let alice: TestUser;
let bob: TestUser;
const ALICE_PROJECT = randomUUID();
const BOB_PROJECT = randomUUID();

const call = ({ handler, path, method, body }: Call, user: TestUser | null, projectId: string) =>
    handler(request(user, path(projectId), { method, body: body?.(projectId) }));

const contents = async () => ({
    memories: await backend.sql('SELECT * FROM memory_chunks ORDER BY id'),
    concepts: await backend.sql('SELECT * FROM concepts ORDER BY id'),
    sessions: await backend.sql('SELECT * FROM sessions ORDER BY id'),
    messages: await backend.sql('SELECT * FROM messages ORDER BY id'),
    digests: await backend.sql('SELECT * FROM research_digests ORDER BY id'),
});

beforeAll(async () => { backend = await startBackend(); });
beforeEach(async () => {
    await backend.reset();
    alice = await backend.addUser();
    bob = await backend.addUser();
    await backend.sql('INSERT INTO projects (id, user_id, name) VALUES ($1, $2, $3), ($4, $5, $6)',
        [ALICE_PROJECT, alice.id, 'Alice project', BOB_PROJECT, bob.id, 'Bob secret project']);
    await backend.sql('INSERT INTO sessions (id, project_id, user_id) VALUES ($1, $2, $3)', [SESSION, BOB_PROJECT, bob.id]);
    await backend.sql(`INSERT INTO concepts (project_id, user_id, label, weight) VALUES ($1, $2, 'bob concept', 5)`, [BOB_PROJECT, bob.id]);
});

describe.each(Object.entries(PROJECT_ROUTES))('%s', (_name, route) => {
    it('rejects requests without a valid session', async () => {
        expect((await call(route, null, BOB_PROJECT)).status).toBe(401);
        expect((await call(route, { ...bob, token: 'forged' }, BOB_PROJECT)).status).toBe(401);
    });

    it("answers for someone else's project exactly as for one that does not exist, and changes nothing", async () => {
        const before = await contents();
        const foreign = await call(route, alice, BOB_PROJECT);
        const missing = await call(route, alice, randomUUID());
        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(await foreign.text()).toBe(await missing.text());
        expect(await contents()).toEqual(before);
        expect(backend.requests.filter(r => !r.includes('supabase.test'))).toEqual([]);
    });
});

describe('routes without a project id', () => {
    it.each<[string, Handler, string]>([
        ['projects', projects.GET, 'GET'], ['projects', projects.POST, 'POST'], ['projects', projects.DELETE, 'DELETE'],
        ['settings', settings.GET, 'GET'], ['settings', settings.PATCH, 'PATCH'],
    ])('%s requires a session (%#)', async (_name, handler, method) => {
        expect((await handler(request(null, '/api', { method, body: method === 'GET' ? undefined : {} }))).status).toBe(401);
    });

    it("lists only the caller's projects and cannot delete anyone else's", async () => {
        const { projects: listed } = await (await projects.GET(request(alice, '/api/projects'))).json();
        expect(listed.map((p: { id: string }) => p.id)).toEqual([ALICE_PROJECT]);

        await projects.DELETE(request(alice, `/api/projects?id=${BOB_PROJECT}`, { method: 'DELETE' }));
        expect(await backend.sql('SELECT id FROM projects WHERE id = $1', [BOB_PROJECT])).toHaveLength(1);
    });
});

describe('within an own project', () => {
    it("does not reach another user's session", async () => {
        const res = await sessions.GET(request(alice, `/api/sessions?projectId=${ALICE_PROJECT}&sessionId=${SESSION}`));
        expect(res.status).toBe(404);
        const chatRes = await chat.POST(request(alice, '/api/chat', {
            body: { projectId: ALICE_PROJECT, sessionId: SESSION, message: 'hi', userMessageId: randomUUID(), assistantMessageId: randomUUID() },
        }));
        expect(chatRes.status).toBe(404);
        expect(await backend.sql('SELECT id FROM messages')).toHaveLength(0);
        const deletion = await sessions.DELETE(request(alice, `/api/sessions?projectId=${ALICE_PROJECT}&sessionId=${SESSION}`, { method: 'DELETE' }));
        expect(deletion.status).toBe(404);
        expect(await backend.sql('SELECT id FROM sessions')).toHaveLength(1);
    });

    it("does not reveal another user's concept", async () => {
        const [concept] = await backend.sql<{ id: string }>('SELECT id FROM concepts');
        const res = await graphNode.GET(request(alice, `/api/graph/node?projectId=${ALICE_PROJECT}&conceptId=${concept.id}`));
        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain('bob concept');
    });

    it("cannot overwrite another user's message by reusing its id", async () => {
        const messageId = randomUUID();
        const own = randomUUID();
        await backend.sql(`INSERT INTO messages (id, session_id, project_id, user_id, role, content) VALUES ($1, $2, $3, $4, 'user', 'original')`, [messageId, SESSION, BOB_PROJECT, bob.id]);
        await backend.sql('INSERT INTO sessions (id, project_id, user_id) VALUES ($1, $2, $3)', [own, ALICE_PROJECT, alice.id]);
        await sessions.PUT(request(alice, '/api/sessions', {
            method: 'PUT', body: { projectId: ALICE_PROJECT, sessionId: own, messages: [{ id: messageId, role: 'user', content: 'tampered' }] },
        }));
        expect(await backend.sql('SELECT content, user_id FROM messages')).toEqual([{ content: 'original', user_id: bob.id }]);
    });

    it('lets the owner store and read memories', async () => {
        backend.setReply(() => JSON.stringify({ concepts: ['spaced repetition'], relationships: [] }));
        const note = 'Spaced repetition improves long term retention of facts.';
        const res = await memory.POST(request(alice, '/api/memory', { body: { projectId: ALICE_PROJECT, type: 'text', content: note } }));
        expect(await res.json()).toMatchObject({ success: true, chunksStored: 1, conceptsAdded: 1 });

        const found = await (await memory.GET(request(alice, `/api/memory?projectId=${ALICE_PROJECT}&query=${encodeURIComponent('spaced repetition retention')}`))).json();
        expect(found.memories.map((m: { content: string }) => m.content)).toEqual([note]);
    });
});

describe('memory library (service role, so it must check ownership itself)', () => {
    it("refuses to write a memory into another user's project", async () => {
        await expect(storeMemory({ userId: alice.id, projectId: BOB_PROJECT, content: 'planted', sourceType: 'note', sourceLabel: 'x' }))
            .rejects.toMatchObject({ status: 404 });
        expect(await backend.sql('SELECT id FROM memory_chunks')).toHaveLength(0);
    });

    it("refuses to change another user's concepts", async () => {
        backend.setReply(() => JSON.stringify({ concepts: ['bob concept', 'planted'], relationships: [] }));
        await expect(extractAndStoreConcepts('bob concept', BOB_PROJECT, alice.id)).rejects.toMatchObject({ status: 404 });
        expect(await backend.sql('SELECT label, weight FROM concepts')).toEqual([{ label: 'bob concept', weight: 5 }]);
    });
});
