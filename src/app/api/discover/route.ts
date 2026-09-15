import { NextRequest, NextResponse } from 'next/server';

const BASE_URL = 'https://newsapi.org/v2/top-headlines';

/** Categories NewsAPI actually supports for top-headlines. */
const CATEGORIES = new Set([
    'business',
    'entertainment',
    'general',
    'health',
    'science',
    'sports',
    'technology',
]);
const DEFAULT_CATEGORY = 'technology';

const MAX_QUERY_LENGTH = 100;
/** NewsAPI's free tier has a small daily quota — serve cached results instead of one upstream call per visitor. */
const REVALIDATE_SECONDS = 300;
const UPSTREAM_TIMEOUT_MS = 8000;

/**
 * Client-safe messages keyed by NewsAPI's own error codes. Upstream text is never
 * forwarded verbatim — it can echo back request details we don't want to expose.
 */
const ERROR_RESPONSES: Record<string, { status: number; message: string }> = {
    apiKeyMissing: { status: 500, message: 'News service is not configured.' },
    apiKeyInvalid: { status: 500, message: 'News service is not configured.' },
    apiKeyDisabled: { status: 500, message: 'News service is not configured.' },
    rateLimited: { status: 429, message: 'News service is temporarily unavailable. Please try again later.' },
    parametersMissing: { status: 400, message: 'Invalid request.' },
    sourceDoesNotExist: { status: 400, message: 'Invalid request.' },
};
const UPSTREAM_FAILURE = { status: 502, message: 'Failed to fetch news' };

export async function GET(req: NextRequest) {
    const apiKey = process.env.NEWS_API_KEY;
    if (!apiKey) {
        console.error('[discover] NEWS_API_KEY is not set');
        return NextResponse.json({ error: UPSTREAM_FAILURE.message }, { status: 500 });
    }

    const { searchParams } = new URL(req.url);
    const q = (searchParams.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH);
    const requested = searchParams.get('category') ?? '';
    const category = CATEGORIES.has(requested) ? requested : DEFAULT_CATEGORY;

    const params = new URLSearchParams({
        language: 'en',
        pageSize: '20',
        ...(q ? { q } : { category }),
    });

    try {
        // Key travels in a header, never the URL — so it can't leak through cache keys, logs or error output.
        const res = await fetch(`${BASE_URL}?${params}`, {
            headers: { 'X-Api-Key': apiKey },
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
            next: { revalidate: REVALIDATE_SECONDS },
        });
        const data = await res.json().catch(() => null);

        if (!res.ok || data?.status === 'error') {
            const code: string = data?.code ?? `http_${res.status}`;
            console.error(`[discover] upstream error ${code}: ${data?.message ?? res.statusText}`);
            const failure = ERROR_RESPONSES[code] ?? UPSTREAM_FAILURE;
            return NextResponse.json({ error: failure.message }, { status: failure.status });
        }

        return NextResponse.json(
            { articles: data?.articles ?? [], totalResults: data?.totalResults ?? 0 },
            {
                headers: {
                    'Cache-Control': `public, s-maxage=${REVALIDATE_SECONDS}, stale-while-revalidate=60`,
                },
            }
        );
    } catch (err) {
        console.error('[discover] upstream request failed:', err instanceof Error ? err.message : err);
        return NextResponse.json({ error: UPSTREAM_FAILURE.message }, { status: UPSTREAM_FAILURE.status });
    }
}
