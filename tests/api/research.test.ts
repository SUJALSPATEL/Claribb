import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Backend, events, request, startBackend, type TestUser } from '../helpers/backend';
import * as brief from '@/app/api/brief/route';
import * as deepResearch from '@/app/api/deep-research/route';
import * as digest from '@/app/api/digest/route';
import * as evolution from '@/app/api/evolution/route';
import * as graph from '@/app/api/graph/route';
import * as graphNode from '@/app/api/graph/node/route';
import * as hypotheses from '@/app/api/hypotheses/route';
import * as predict from '@/app/api/predict/route';
import * as projects from '@/app/api/projects/route';
import * as seed from '@/app/api/seed/route';
import * as serendipity from '@/app/api/serendipity/route';
import * as steelman from '@/app/api/steelman/route';
import { storeMemory } from '@/lib/memory/store';
import type { NextRequest } from 'next/server';

const PROJECT = randomUUID();
let backend: Backend;
let user: TestUser;

beforeAll(async () => { backend = await startBackend(); });
beforeEach(async () => {
    await backend.reset();
    user = await backend.addUser();
    await backend.sql(`INSERT INTO projects (id, user_id, name) VALUES ($1, $2, 'Sleep research')`, [PROJECT, user.id]);
});

const get = (handler: (req: NextRequest) => Promise<Response>, query = '') => handler(request(user, `/api?projectId=${PROJECT}${query}`));
const post = (handler: (req: NextRequest) => Promise<Response>, body = {}) => handler(request(user, '/api', { body: { projectId: PROJECT, ...body } }));
const remember = (content: string, projectId = PROJECT) => storeMemory({ userId: user.id, projectId, content, sourceType: 'note', sourceLabel: 'Note' });
const addSession = (summary: string, ended: boolean, day: number) => backend.sql(
    `INSERT INTO sessions (project_id, user_id, title, summary, open_questions, created_at, ended_at)
     VALUES ($1, $2, $3, $4, '["What next?"]', $5, $6)`,
    [PROJECT, user.id, `Session ${day}`, summary, `2026-01-0${day}`, ended ? `2026-01-0${day}T01:00:00Z` : null]);
const addConcept = async (label: string) => (await backend.sql<{ id: string }>(
    'INSERT INTO concepts (project_id, user_id, label, weight) VALUES ($1, $2, $3, 4) RETURNING id', [PROJECT, user.id, label]))[0].id;
const relate = (from: string, to: string, type: string) => backend.sql(
    'INSERT INTO concept_relationships (project_id, from_concept_id, to_concept_id, relationship_type) VALUES ($1, $2, $3, $4)', [PROJECT, from, to, type]);

describe('belief evolution', () => {
    it.each([0, 1])('needs two completed sessions and says so with %i', async completed => {
        if (completed) await addSession('First view', true, 1);
        await addSession('', false, 2); // still open
        await addSession('', true, 3); // ended without a summary
        const res = await get(evolution.GET);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ evolution: [], sessionCount: completed });
    });

    it('analyses completed sessions in order', async () => {
        await addSession('Second view', true, 2);
        await addSession('First view', true, 1);
        await addSession('Unfinished', false, 3);
        let prompt = '';
        backend.setReply(({ messages }) => { prompt = messages[1].content; return JSON.stringify({ current_position: 'Second view' }); });
        expect(await (await get(evolution.GET)).json()).toMatchObject({ current_position: 'Second view', sessionCount: 2 });
        expect(prompt.indexOf('First view')).toBeLessThan(prompt.indexOf('Second view'));
        expect(prompt).not.toContain('Unfinished');
    });

    it('does not present a database failure as "no sessions"', async () => {
        backend.failOn(/^GET \/sessions/);
        expect((await get(evolution.GET)).status).toBe(500);
    });
});

describe('hypotheses', () => {
    it('are based on concept links and past sessions', async () => {
        const [sleep, memory, stress] = [await addConcept('sleep'), await addConcept('memory'), await addConcept('stress')];
        await relate(sleep, memory, 'supports');
        await relate(stress, memory, 'contradicts');
        await addSession('We compared sleep stages.', true, 1);
        await remember('Slow wave sleep supports recall.');
        let prompt = '';
        backend.setReply(({ messages }) => { prompt = messages[1].content; return '```json\n[{"id":1,"title":"T"}]\n```'; });

        expect(await (await post(hypotheses.POST)).json()).toMatchObject({
            hypotheses: [{ id: 1 }], meta: { concepts: 3, relationships: 2, contradictions: 1, isolated: 0 },
        });
        expect(prompt).toContain('"sleep" supports "memory"');
        expect(prompt).toContain('We compared sleep stages.');
        expect(prompt).toContain('What next?');
    });

    it('fail visibly when the model answer is unusable', async () => {
        for (let i = 0; i < 4; i++) await addConcept(`c${i}`);
        await remember('Slow wave sleep supports recall.');
        backend.setReply(() => 'Sorry, no.');
        expect((await post(hypotheses.POST)).status).toBe(502);
    });
});

describe('knowledge graph', () => {
    it('returns nodes and edges, and surfaces failures', async () => {
        const [a, b] = [await addConcept('a'), await addConcept('b')];
        await relate(a, b, 'extends');
        expect(await (await get(graph.GET)).json()).toMatchObject({ nodes: [{}, {}], edges: [{ source_id: a, target_id: b }] });
        backend.failOn(/^GET \/concept_relationships/);
        expect((await get(graph.GET)).status).toBe(500);
    });

    it('leaves out links to concepts beyond the limit, and says how many concepts there are', async () => {
        const [often, rare] = [await addConcept('often'), await addConcept('rare')];
        await relate(often, rare, 'supports');
        await backend.sql(`INSERT INTO concepts (project_id, user_id, label, weight) SELECT project_id, user_id, 'c' || n, 5 FROM concepts, generate_series(1, 149) n WHERE label = 'often'`);
        await backend.sql(`UPDATE concepts SET weight = 9 WHERE label = 'often'`);
        const body = await (await get(graph.GET)).json();
        expect(body.totalConcepts).toBe(151);
        expect(body.nodes).toHaveLength(150);
        expect(body.nodes[0].label).toBe('often');
        expect(body.edges).toEqual([]);
    });

    it('answers 404 for a node that does not exist', async () => {
        expect((await get(graphNode.GET, `&conceptId=${randomUUID()}`)).status).toBe(404);
        expect((await get(graphNode.GET, '&conceptId=nonsense')).status).toBe(404);
        expect((await get(graphNode.GET)).status).toBe(400);
    });

    it('returns a node with its memories and relationships in both directions', async () => {
        const [sleep, memory, stress] = [await addConcept('sleep quality'), await addConcept('memory'), await addConcept('stress')];
        await relate(sleep, memory, 'supports');
        await relate(stress, sleep, 'contradicts');
        await remember('Good sleep quality matters.');
        await remember('Unrelated cooking recipe text.');

        const node = await (await get(graphNode.GET, `&conceptId=${sleep}`)).json();
        expect(node.concept.label).toBe('sleep quality');
        expect(node.semanticSearchAvailable).toBe(true);
        expect(node.memories.map((m: { content: string }) => m.content)).toEqual(['Good sleep quality matters.']);
        expect(node.memories[0].similarity).toBeGreaterThan(0.35);
        expect(node.relatedConcepts.map((c: { label: string }) => c.label).sort()).toEqual(['memory', 'stress']);
        expect(node.relationships.map((r: { direction: string }) => r.direction).sort()).toEqual(['from', 'to']);
    });

    it('falls back to text matches, and says so, while semantic search is down', async () => {
        const sleep = await addConcept('sleep');
        await remember('Good sleep matters.');
        backend.setEmbeddings(() => new Response('{}', { status: 400 }));
        expect(await (await get(graphNode.GET, `&conceptId=${sleep}`)).json()).toMatchObject({ semanticSearchAvailable: false, memories: [{ content: 'Good sleep matters.' }] });
    });
});

describe('deep research', () => {
    const page = `Sleep research page. ${'Slow wave sleep supports memory consolidation. '.repeat(5)}`;
    const result = (n: number) => `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`https://site${n}.example/a`)}&amp;rut=x">Site ${n}</a><a class="result__snippet" href="#">Snippet ${n}</a>`;
    beforeEach(() => {
        backend.setWeb(url => new Response(url.host.includes('duckduckgo') ? result(1) + result(2) : page));
        backend.setReply(({ response_format }) => response_format ? '{"queries":["one","two"]}' : '## Key Findings');
    });

    it('stores what it read for the signed-in user, where search can find it', async () => {
        const done = (await events(await post(deepResearch.POST, { query: 'sleep' }))).at(-1);
        expect(done).toMatchObject({ type: 'complete', synthesis: '## Key Findings', memoriesStored: 2, memoriesFailed: 0 });
        const rows = await backend.sql<{ user_id: string; url: string; searchable: boolean }>(
            `SELECT user_id, metadata->>'url' AS url, embedding IS NOT NULL AS searchable FROM memory_chunks ORDER BY 2`);
        expect(rows).toEqual([1, 2].map(n => ({ user_id: user.id, url: `https://site${n}.example/a`, searchable: true })));
    });

    it('reports pages it could not store', async () => {
        backend.failOn(/^POST \/memory_chunks/);
        expect((await events(await post(deepResearch.POST, { query: 'sleep' }))).at(-1)).toMatchObject({ type: 'complete', memoriesStored: 0, memoriesFailed: 2 });
    });

    it('does not write a report when no source was found', async () => {
        backend.setWeb(() => new Response('<html></html>'));
        expect((await events(await post(deepResearch.POST, { query: 'sleep' }))).at(-1)).toMatchObject({ type: 'error' });
    });

    it('is limited to five runs an hour per user', async () => {
        for (let i = 0; i < 5; i++) await (await post(deepResearch.POST, { query: 'sleep' })).text();
        const res = await post(deepResearch.POST, { query: 'sleep' });
        expect(res.status).toBe(429);
        expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    });
});

describe('predictions', () => {
    beforeEach(async () => {
        await addSession('First view', true, 1);
        await addSession('Second view', true, 2);
        await remember('Sleep matters for memory.');
        backend.setReply(() => JSON.stringify({ final_position_prediction: 'Sleep is essential', next_questions: [{ question: 'How long?' }] }));
    });

    it('are remembered with a usable vector', async () => {
        expect(await (await get(predict.GET)).json()).toMatchObject({ final_position_prediction: 'Sleep is essential', saved: true });
        expect(await backend.sql(`SELECT extensions.vector_norm(embedding) > 0 AS usable FROM memory_chunks WHERE metadata->>'type' = 'prediction'`)).toEqual([{ usable: true }]);
    });

    it('are still returned, marked as unsaved, when embeddings fail', async () => {
        backend.setEmbeddings(() => new Response('{}', { status: 400 }));
        expect(await (await get(predict.GET)).json()).toMatchObject({ final_position_prediction: 'Sleep is essential', saved: false });
        expect(await backend.sql(`SELECT id FROM memory_chunks WHERE metadata->>'type' = 'prediction'`)).toEqual([]);
    });
});

describe('other research tools', () => {
    it('serendipity searches the other projects of the same user only', async () => {
        const other = randomUUID();
        const stranger = await backend.addUser();
        const foreign = randomUUID();
        await backend.sql('INSERT INTO projects (id, user_id, name) VALUES ($1, $2, $3), ($4, $5, $6)', [other, user.id, 'Music', foreign, stranger.id, 'Foreign']);
        await remember('Rhythm supports memory recall.', other);
        await storeMemory({ userId: stranger.id, projectId: foreign, content: 'Rhythm supports memory recall secretly.', sourceType: 'note', sourceLabel: 'x' });
        let prompt = '';
        backend.setReply(({ messages }) => { prompt = JSON.stringify(messages); return JSON.stringify({ insights: [{ title: 'Rhythm' }] }); });
        expect((await post(serendipity.POST, { query: 'rhythm memory recall' })).status).toBe(200);
        expect(prompt).toContain('Music');
        expect(prompt).not.toContain('secretly');
    });

    it('steelman, brief and digest work on stored data', async () => {
        await remember('Sleep matters for memory.');
        await addConcept('sleep');
        await addSession('We compared sleep stages.', true, 1);
        backend.setReply(({ response_format }) => response_format ? JSON.stringify({ steelman: 'S', connections_found: [], gaps_detected: [], insight: 'I' }) : '# Brief');
        expect((await post(steelman.POST, { position: 'Sleep is optional' })).status).toBe(200);
        expect((await post(brief.POST)).status).toBe(200);
        const { digest: created } = await (await post(digest.POST)).json();
        expect(created.id).toEqual(expect.any(String));
        expect(await (await get(digest.GET)).json()).toMatchObject({ digest: { id: created.id } });
    });

    it('sample data is searchable, claims no usage, and counts honestly', async () => {
        const { seeded } = await (await post(seed.POST)).json();
        const [row] = await backend.sql('SELECT count(*)::int AS n, sum(access_count)::int AS used, count(embedding)::int AS searchable FROM memory_chunks');
        expect(row).toEqual({ n: seeded, used: 0, searchable: seeded });
    });

    it('project counts come from stored data and are stable', async () => {
        await remember('Sleep matters for memory.');
        await addConcept('sleep');
        await addSession('Done', true, 1);
        await addSession('', false, 2);
        const load = async () => (await (await projects.GET(request(user, '/api/projects'))).json()).projects[0];
        const first = await load();
        expect(first).toMatchObject({ memory_count: 1, concept_count: 1, session_count: 1 });
        expect(await load()).toEqual(first);
    });
});
