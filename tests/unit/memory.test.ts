import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chunkText, cleanText } from '@/lib/memory/chunker';
import { computeDepthScore } from '@/lib/memory/metrics';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, embedDocuments, embedQuery } from '@/lib/openai';
import { parseResults } from '@/lib/search/duckduckgo';
import { extractPage } from '@/lib/text';

describe('embeddings', () => {
    const fetchMock = vi.fn();
    const good = (n = 1) => Response.json({ embeddings: new Array(n).fill(new Array(1024).fill(0.1)) });
    beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

    it('use the multilingual model and tell queries from documents', async () => {
        fetchMock.mockImplementation(async () => good());
        expect(await embedQuery('नींद और स्मृति')).toHaveLength(EMBEDDING_DIMENSIONS);
        await embedDocuments(['text']);
        const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
        expect(bodies.map(b => [b.model, b.input_type])).toEqual([[EMBEDDING_MODEL, 'search_query'], [EMBEDDING_MODEL, 'search_document']]);
        expect(EMBEDDING_MODEL).toContain('multilingual');
    });

    it.each<[string, () => Response]>([
        ['all zeros', () => Response.json({ embeddings: [new Array(1024).fill(0)] })],
        ['the wrong size', () => Response.json({ embeddings: [[1, 2, 3]] })],
        ['not numbers', () => Response.json({ embeddings: [new Array(1024).fill(null)] })],
        ['missing', () => Response.json({})],
        ['refused', () => new Response('{}', { status: 401 })],
    ])('throw when the vector is %s', async (_name, respond) => {
        fetchMock.mockImplementation(async () => respond());
        await expect(embedQuery('x')).rejects.toMatchObject({ name: 'EmbeddingError', status: 503 });
    });

    it('throw without an API key and after repeated outages, but survive a short one', async () => {
        fetchMock.mockImplementationOnce(async () => new Response('', { status: 503 })).mockImplementationOnce(async () => good());
        const recovered = embedQuery('x');
        await vi.runAllTimersAsync();
        await expect(recovered).resolves.toHaveLength(EMBEDDING_DIMENSIONS);

        fetchMock.mockImplementation(async () => new Response('', { status: 429 }));
        const failing = expect(embedQuery('x')).rejects.toMatchObject({ status: 503 });
        await vi.runAllTimersAsync();
        await failing;

        vi.stubEnv('COHERE_API_KEY', '');
        await expect(embedQuery('x')).rejects.toMatchObject({ status: 503 });
    });

    it('match the model used by the re-embedding script', () => {
        expect(readFileSync('scripts/reembed-memories.mjs', 'utf8')).toContain(`EMBEDDING_MODEL = '${EMBEDDING_MODEL}'`);
    });
});

describe('chunking', () => {
    it('keeps short text', () => expect(chunkText('Short note.')).toEqual(['Short note.']));

    it('splits Hindi at the danda', () => {
        const text = 'नींद स्मृति को मजबूत करती है। '.repeat(120);
        const chunks = chunkText(cleanText(text));
        expect(chunks.length).toBeGreaterThan(1);
        for (const chunk of chunks) expect(chunk.endsWith('।')).toBe(true);
    });

    it('keeps chunks bounded, and every word, without any punctuation', () => {
        const words = Array.from({ length: 2000 }, (_, i) => `word${i}`);
        const chunks = chunkText(words.join(' '));
        expect(Math.max(...chunks.map(c => c.length))).toBeLessThanOrEqual(1600 + 320 + 1);
        const seen = new Set(chunks.join(' ').split(' '));
        expect(words.filter(w => !seen.has(w))).toEqual([]);
    });
});

describe('depth score', () => {
    const none = { memories: 0, completedSessions: 0, concepts: 0, resolvedQuestions: 0 };
    it('goes from 0 to 100 and never beyond', () => {
        expect(computeDepthScore(none)).toBe(0);
        expect(computeDepthScore({ memories: 100, completedSessions: 20, concepts: 40, resolvedQuestions: 10 })).toBe(100);
        expect(computeDepthScore({ memories: 1e6, completedSessions: 1e6, concepts: 1e6, resolvedQuestions: 1e6 })).toBe(100);
    });
    it('depends only on its input and grows with each count', () => {
        const base = { memories: 10, completedSessions: 2, concepts: 5, resolvedQuestions: 1 };
        expect(computeDepthScore(base)).toBe(computeDepthScore({ ...base }));
        for (const key of Object.keys(base) as Array<keyof typeof base>) {
            expect(computeDepthScore({ ...base, [key]: base[key] * 3 })).toBeGreaterThan(computeDepthScore(base));
        }
    });
});

describe('web pages', () => {
    it('extracts readable text', () => {
        const html = '<html><head><title>My &amp; page</title><style>x{}</style></head><body><NAV>menu</NAV><p>İstanbul</p><script>evil()</script><p>Body text</p></body></html>';
        const { content } = extractPage(html);
        expect(content).toContain('İstanbul Body text');
        expect(content).not.toMatch(/menu|evil|x\{\}/);
    });

    it('handles hostile markup in linear time', () => {
        const started = performance.now();
        extractPage('<script'.repeat(140_000));
        extractPage('<title>'.repeat(140_000));
        expect(performance.now() - started).toBeLessThan(2000);
    });

    it('takes real addresses from search results', () => {
        const html = `<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=1">A &amp; <b>B</b></a><a class="result__snippet" href="#">Text</a>
            <a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Bad</a>`;
        expect(parseResults(html, 5)).toEqual([{ url: 'https://example.com/a?b=1', title: 'A & B', snippet: 'Text' }]);
    });
});
