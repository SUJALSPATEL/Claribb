import { createHmac } from 'node:crypto';
import { ApiError } from '@/lib/api/errors';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

interface Rule {
    key: string;
    limit: number;
    windowSeconds: number;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Every AI feature draws on one per-user budget, so spreading calls over features or projects gains nothing. */
export const limitAi = (userId: string) => enforce([
    { key: `ai:minute:${userId}`, limit: 20, windowSeconds: MINUTE },
    { key: `ai:day:${userId}`, limit: 300, windowSeconds: DAY },
]);

/** Deep Research makes many calls per run, so it is capped separately. */
export const limitDeepResearch = (userId: string) => enforce([
    { key: `deep-research:hour:${userId}`, limit: 5, windowSeconds: HOUR },
    { key: `deep-research:day:${userId}`, limit: 15, windowSeconds: DAY },
]);

/** The preview that runs while typing: one embedding call each. */
export const limitMemoryPreview = (userId: string) => enforce([
    { key: `memory-preview:minute:${userId}`, limit: 30, windowSeconds: MINUTE },
]);

/** The overall cap bounds cost even if someone rotates through addresses. */
export const limitDemoChat = (req: Request) => enforce([
    { key: `demo-chat:minute:${clientId(req)}`, limit: 5, windowSeconds: MINUTE },
    { key: `demo-chat:day:${clientId(req)}`, limit: 15, windowSeconds: DAY },
    { key: 'demo-chat:day:everyone', limit: 500, windowSeconds: DAY },
]);

/** Searches share one small daily allowance with the category pages, see lib/news.ts. */
export const limitNewsSearch = (userId: string) => enforce([
    { key: `news-search:day:${userId}`, limit: 8, windowSeconds: DAY },
    { key: 'news-search:day:everyone', limit: 20, windowSeconds: DAY },
]);

export const limitDemoLogin = (req: Request) => enforce([
    { key: `demo-login:hour:${clientId(req)}`, limit: 5, windowSeconds: HOUR },
    { key: 'demo-login:day:everyone', limit: 200, windowSeconds: DAY },
]);

export const limitContact = (req: Request) => enforce([
    { key: `contact:burst:${clientId(req)}`, limit: 3, windowSeconds: 10 * MINUTE },
    { key: `contact:day:${clientId(req)}`, limit: 10, windowSeconds: DAY },
    { key: 'contact:day:everyone', limit: 100, windowSeconds: DAY },
]);

/** Slows down guessing invite codes. */
export const limitServerJoin = (userId: string) => enforce([
    { key: `server-join:hour:${userId}`, limit: 20, windowSeconds: HOUR },
]);

export const limitServerMessages = (userId: string) => enforce([
    { key: `server-message:minute:${userId}`, limit: 30, windowSeconds: MINUTE },
]);

async function enforce(rules: Rule[]): Promise<void> {
    for (const rule of rules) {
        const { allowed, retryAfter } = await consume(rule);
        if (!allowed) {
            throw new ApiError(429, 'Too many requests. Please try again later.', { 'Retry-After': String(retryAfter) });
        }
    }
}

async function consume(rule: Rule): Promise<{ allowed: boolean; retryAfter: number }> {
    const { data, error } = await createAdminSupabaseClient().rpc('consume_rate_limit', {
        p_key: rule.key,
        p_limit: rule.limit,
        p_window_seconds: rule.windowSeconds,
    });

    if (error?.code === 'PGRST202') {
        console.error('[rate-limit] consume_rate_limit is missing: run supabase/complete_setup.sql. Limits are per instance until then.');
        return consumeInMemory(rule);
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (error || typeof row?.allowed !== 'boolean') {
        // Without a working counter there is nothing to bound cost, so refuse.
        console.error('[rate-limit]', error?.message ?? 'unexpected response');
        throw new ApiError(503, 'Service temporarily unavailable. Please try again shortly.');
    }
    return { allowed: row.allowed, retryAfter: row.retry_after };
}

/** Stopgap for a database that has not been migrated yet. */
const memory = new Map<string, { count: number; expiresAt: number }>();

function consumeInMemory({ key, limit, windowSeconds }: Rule) {
    const now = Date.now();
    if (memory.size > 10_000) {
        for (const [k, entry] of memory) if (entry.expiresAt <= now) memory.delete(k);
    }
    let entry = memory.get(key);
    if (!entry || entry.expiresAt <= now) {
        entry = { count: 0, expiresAt: now + windowSeconds * 1000 };
        memory.set(key, entry);
    }
    entry.count++;
    return { allowed: entry.count <= limit, retryAfter: Math.ceil((entry.expiresAt - now) / 1000) };
}

/** A stable, non-reversible id for the caller's address. */
function clientId(req: Request): string {
    return createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY ?? '')
        .update(clientAddress(req.headers))
        .digest('hex')
        .slice(0, 32);
}

export function clientAddress(headers: Headers): string {
    // Vercel overwrites this header, so callers cannot set it there. Elsewhere, only the
    // last x-forwarded-for hop was written by our own proxy; earlier ones are caller input.
    const platform = process.env.VERCEL ? headers.get('x-vercel-forwarded-for') : null;
    const address = platform?.split(',')[0] ?? headers.get('x-forwarded-for')?.split(',').at(-1);
    return address?.trim() || 'unknown';
}
