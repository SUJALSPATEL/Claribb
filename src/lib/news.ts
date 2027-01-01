import 'server-only';
import { ApiError } from '@/lib/api/errors';
import type { NewsArticle } from '@/types';

/*
 * News from World News API (worldnewsapi.com). The free plan allows 50 points a day and a
 * request costs 1 to 1.3, so results are kept on the server and shared by everyone: about
 * 24 points a day for the categories, which leaves room for the searches limitNewsSearch allows.
 */
const BASE_URL = 'https://api.worldnewsapi.com';
const CATEGORY_TTL_SECONDS = 6 * 60 * 60;
const SEARCH_TTL_SECONDS = 60 * 60;
const TIMEOUT_MS = 10_000;
const MAX_RESULTS = 20;

export const NEWS_CATEGORIES = ['technology', 'science', 'general', 'business', 'health'] as const;
export type NewsCategory = typeof NEWS_CATEGORIES[number];

interface UpstreamArticle {
    title?: unknown;
    summary?: unknown;
    text?: unknown;
    url?: unknown;
    image?: unknown;
    publish_date?: unknown;
}

/** Today's top stories for `general`, otherwise the latest articles in the category. */
export async function newsByCategory(category: NewsCategory): Promise<NewsArticle[]> {
    if (category === 'general') {
        const { top_news: clusters } = await request('top-news', { 'source-country': 'us', language: 'en', 'max-news-per-cluster': '1' }, CATEGORY_TTL_SECONDS);
        return toArticles(Array.isArray(clusters) ? clusters.flatMap(cluster => cluster?.news?.[0] ?? []) : []);
    }
    const { news } = await request('search-news', {
        categories: category, language: 'en', number: String(MAX_RESULTS), sort: 'publish-time', 'sort-direction': 'DESC',
    }, CATEGORY_TTL_SECONDS);
    return toArticles(news);
}

/** Words to search for. Characters with a meaning in the provider's query syntax are dropped. */
export function newsSearchTerms(query: string): string[] {
    return query.toLowerCase().slice(0, 100).split(/[^\p{L}\p{M}\p{N}'’.+#-]+/u).map(word => word.replace(/^[-+.'’]+|[-.'’]+$/g, '')).filter(Boolean);
}

/** Articles containing every word, those with the words in their title first. */
export async function searchNews(terms: string[]): Promise<NewsArticle[]> {
    const { news } = await request('search-news', {
        text: terms.join(' '), language: 'en', number: '30', sort: 'publish-time', 'sort-direction': 'DESC',
    }, SEARCH_TTL_SECONDS);
    const inTitle = (article: NewsArticle) => terms.filter(term => article.title.toLowerCase().includes(term)).length;
    return toArticles(news).sort((a, b) => inTitle(b) - inTitle(a));
}

async function request(path: string, params: Record<string, string>, ttlSeconds: number): Promise<Record<string, unknown>> {
    const apiKey = process.env.WORLD_NEWS_API_KEY;
    if (!apiKey) {
        console.error('[news] WORLD_NEWS_API_KEY is not set');
        throw new ApiError(503, 'News is not set up yet.');
    }

    let res: Response;
    try {
        res = await fetch(`${BASE_URL}/${path}?${new URLSearchParams(params)}`, {
            // In a header, never the URL, which can end up in logs and error messages
            headers: { 'x-api-key': apiKey },
            // Following a redirect would hand the key to wherever it points
            redirect: 'error',
            signal: AbortSignal.timeout(TIMEOUT_MS),
            next: { revalidate: ttlSeconds },
        });
    } catch (error) {
        console.error('[news] request failed:', error instanceof Error ? error.name : 'unknown error');
        throw new ApiError(502, 'News could not be loaded. Please try again.');
    }

    if (!res.ok) {
        // Only the status: the provider's own text is neither logged nor passed on
        console.error(`[news] provider answered ${res.status}`);
        if (res.status === 401 || res.status === 403) throw new ApiError(503, 'News is not set up yet.');
        if (res.status === 402 || res.status === 429) throw new ApiError(429, 'The news limit has been reached for now. Please try again later.');
        throw new ApiError(502, 'News could not be loaded. Please try again.');
    }
    const body: unknown = await res.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new ApiError(502, 'News could not be loaded. Please try again.');
    return body as Record<string, unknown>;
}

function webUrl(value: unknown, protocols: string[]): URL | null {
    if (typeof value !== 'string' || !URL.canParse(value)) return null;
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url : null;
}

const plainText = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

/** Keeps only what the page shows. Links and pictures come from other sites, so they are checked. */
function toArticles(items: unknown): NewsArticle[] {
    const seen = new Set<string>();
    return (Array.isArray(items) ? items as Array<UpstreamArticle | null> : []).flatMap(item => {
        const title = plainText(item?.title);
        const url = webUrl(item?.url, ['https:', 'http:']);
        if (!item || !title || !url || seen.has(title.toLowerCase()) || seen.has(url.href)) return [];
        seen.add(title.toLowerCase()).add(url.href);
        // Dates look like "2026-12-31 11:09:35", in UTC
        const published = Date.parse(`${plainText(item.publish_date).replace(' ', 'T')}Z`);
        return [{
            title: title.slice(0, 300),
            description: (plainText(item.summary) || plainText(item.text)).slice(0, 300),
            url: url.href,
            image: webUrl(item.image, ['https:'])?.href ?? null,
            source: url.hostname.replace(/^www\./, ''),
            publishedAt: Number.isNaN(published) ? null : new Date(published).toISOString(),
        }];
    });
}
