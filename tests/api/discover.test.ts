import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Backend, request, startBackend, type TestUser } from '../helpers/backend';
import * as discover from '@/app/api/discover/route';

const KEY = 'secret-news-key-0123456789';
const article = (title: string, extra: object = {}) => ({
    id: 1, title, summary: 'A summary.', text: 'Full text.', url: `https://www.news.example/${encodeURIComponent(title)}`,
    image: 'https://img.example/a.jpg', publish_date: '2026-12-31 11:09:35', sentiment: 0.1, author: 'Gale', ...extra,
});

let backend: Backend;
let user: TestUser;
let calls: Array<{ url: URL; request: Request }>;
let logged: string[];

beforeAll(async () => { backend = await startBackend(); });
beforeEach(async () => {
    await backend.reset();
    user = await backend.addUser();
    vi.stubEnv('WORLD_NEWS_API_KEY', KEY);
    calls = [];
    logged = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args.map(a => a instanceof Error ? a.stack : String(a)).join(' ')); });
});

const answer = (body: unknown, status = 200) => backend.setWeb((url, req) => {
    calls.push({ url, request: req });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
});
const get = (query = '', as: TestUser | null = user) => discover.GET(request(as, `/api/discover${query}`));

describe('discover', () => {
    it('is for signed-in users, and spends nothing on anyone else', async () => {
        answer({ news: [article('A')] });
        expect((await get('', null)).status).toBe(401);
        expect((await get('?q=earthquake', null)).status).toBe(401);
        expect(calls).toHaveLength(0);
    });

    it('sends the key in a header only, and never follows a redirect with it', async () => {
        answer({ news: [article('A')] });
        const res = await get('?category=science');
        expect(res.status).toBe(200);
        // A shared cache would answer without checking who asks
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        const [{ url, request: sent }] = calls;
        expect(url.origin + url.pathname).toBe('https://api.worldnewsapi.com/search-news');
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ categories: 'science', language: 'en' });
        expect(url.href).not.toContain(KEY);
        expect(sent.headers.get('x-api-key')).toBe(KEY);
        expect(sent.redirect).toBe('error');
    });

    it('returns only what the page shows, without unsafe links, broken entries or duplicates', async () => {
        answer({ news: [
            article('Good'), article('good'), article('Script', { url: 'javascript:alert(1)' }), article('', {}), null,
            article('Plain', { image: 'http://img.example/b.jpg', summary: null, publish_date: 'soon' }),
        ] });
        expect(await (await get()).json()).toEqual({ articles: [
            { title: 'Good', description: 'A summary.', url: 'https://www.news.example/Good', image: 'https://img.example/a.jpg', source: 'news.example', publishedAt: '2026-12-31T11:09:35.000Z' },
            { title: 'Plain', description: 'Full text.', url: 'https://www.news.example/Plain', image: null, source: 'news.example', publishedAt: null },
        ] });
    });

    it('shows one article per top story for the general category', async () => {
        answer({ top_news: [{ news: [article('One'), article('One again')] }, { news: [] }, { news: [article('Two')] }] });
        const { articles } = await (await get('?category=general')).json();
        expect(calls[0].url.pathname).toBe('/top-news');
        expect(articles.map((a: { title: string }) => a.title)).toEqual(['One', 'Two']);
    });

    it('searches for the plain words, and lists matches in the title first', async () => {
        answer({ news: [article('Something else'), article('Sleep and memory'), article('Better sleep')] });
        const { articles } = await (await get(`?q=${encodeURIComponent('"Sleep" (MEMORY) -*')}`)).json();
        expect(calls[0].url.searchParams.get('text')).toBe('sleep memory');
        expect(articles.map((a: { title: string }) => a.title)).toEqual(['Sleep and memory', 'Better sleep', 'Something else']);
    });

    it('refuses unusable input before spending anything', async () => {
        answer({ news: [] });
        expect((await get('?q=a')).status).toBe(400);
        expect((await get(`?q=${encodeURIComponent('()*')}`)).status).toBe(400);
        expect((await get('?category=nonsense')).status).toBe(400);
        expect(calls).toHaveLength(0);
    });

    it('limits searches per user and in total', async () => {
        answer({ news: [] });
        const search = async (as: TestUser) => (await get('?q=sleep', as)).status;
        for (let i = 0; i < 8; i++) expect(await search(user)).toBe(200);
        expect(await search(user)).toBe(429);
        const others = [await backend.addUser(), await backend.addUser()];
        const statuses = [];
        for (const other of others) for (let i = 0; i < 8; i++) statuses.push(await search(other));
        expect(statuses.filter(s => s === 200)).toHaveLength(12);
        // Browsing categories is not affected
        expect((await get('?category=health', user)).status).toBe(200);
    });

    it.each([
        [401, 503], [402, 429], [429, 429], [500, 502],
    ])('reports provider status %i as %i without revealing its text or the key', async (upstream, expected) => {
        answer(`{"message":"bad key ${KEY}"}`, upstream);
        const res = await get();
        expect(res.status).toBe(expected);
        expect(await res.text()).not.toMatch(/secret|bad key|worldnews/i);
        expect(logged.join('\n')).not.toContain(KEY);
    });

    it('handles a missing key, an unreachable provider and an unreadable answer', async () => {
        answer('not json');
        expect((await get()).status).toBe(502);
        backend.setWeb(() => { throw new TypeError(`fetch failed with x-api-key ${KEY}`); });
        expect((await get()).status).toBe(502);
        vi.stubEnv('WORLD_NEWS_API_KEY', '');
        expect((await get()).status).toBe(503);
        expect(logged.join('\n')).not.toContain(KEY);
    });
});
