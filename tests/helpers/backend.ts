/**
 * Runs API routes against a real database. Requests made by supabase-js are answered by a
 * small PostgREST stand-in on top of in-process Postgres, set up with the project's own SQL.
 * A route that names a missing column, function or constraint therefore fails here too.
 *
 * Only the remote services are replaced: Supabase Auth, Groq and Cohere.
 */
import { randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import { createDatabase } from './database';

export interface TestUser {
    id: string;
    email: string;
    token: string;
    app_metadata: Record<string, unknown>;
    user_metadata: Record<string, unknown>;
}

type ChatRequest = { messages: Array<{ role: string; content: string }>; stream?: boolean; response_format?: unknown };

const groq = vi.hoisted(() => ({ reply: (_request: unknown): string => '' }));
vi.mock('groq-sdk', () => ({
    default: class {
        chat = {
            completions: {
                create: async (request: ChatRequest) => {
                    const content = groq.reply(request);
                    if (!request.stream) return { choices: [{ message: { content } }] };
                    return (async function* () {
                        for (const part of content.match(/[\s\S]{1,20}/g) ?? []) yield { choices: [{ delta: { content: part } }] };
                    })();
                },
            },
        };
    },
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const column = (name: string) => {
    const [base, key] = name.split('->>');
    return key ? `${ident(base)}->>${quote(key)}` : ident(base);
};

/** Splits on commas outside quotes and parentheses. */
function split(list: string): string[] {
    const parts: string[] = [''];
    let depth = 0;
    let quoted = false;
    for (const char of list) {
        if (char === '"') quoted = !quoted;
        if (!quoted && char === '(') depth++;
        if (!quoted && char === ')') depth--;
        if (char === ',' && depth === 0 && !quoted) parts.push('');
        else parts[parts.length - 1] += char;
    }
    return parts;
}
const unquote = (value: string) => value.replace(/^"([\s\S]*)"$/, '$1');

function condition(name: string, expression: string): string {
    if (expression.startsWith('not.')) return `NOT (${condition(name, expression.slice(4))})`;
    const dot = expression.indexOf('.');
    const operator = expression.slice(0, dot);
    const value = expression.slice(dot + 1);
    const comparison = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=', ilike: 'ILIKE' }[operator];
    if (comparison) return `${column(name)} ${comparison} ${quote(unquote(value))}`;
    if (operator === 'is' && ['null', 'true', 'false'].includes(value)) return `${column(name)} IS ${value}`;
    if (operator === 'in') return `${column(name)} IN (${split(value.slice(1, -1)).map(v => quote(unquote(v))).join(',') || 'NULL'})`;
    throw new Error(`Unsupported filter: ${name}=${expression}`);
}

function logic(list: string, joiner: 'OR' | 'AND'): string {
    return `(${split(list).map(part => {
        const nested = /^(and|or)\(([\s\S]*)\)$/.exec(part);
        if (nested) return logic(nested[2], nested[1] === 'or' ? 'OR' : 'AND');
        const dot = part.indexOf('.');
        return condition(part.slice(0, dot), part.slice(dot + 1));
    }).join(` ${joiner} `)})`;
}

const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

function where(params: URLSearchParams): string {
    const conditions = [...params].filter(([key]) => !RESERVED.has(key))
        .map(([key, value]) => key === 'or' ? logic(value.slice(1, -1), 'OR') : condition(key, value));
    return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
}

const projection = (select: string | null) => split(select ?? '*').map(field => {
    const embedded = /^(\w+)\((.*)\)$/.exec(field);
    // The only embed in use: a membership's server
    if (embedded) return `(SELECT row_to_json(e) FROM ${ident(embedded[1])} e WHERE e.id = t.server_id) AS ${ident(embedded[1])}`;
    return field === '*' ? 't.*' : column(field);
}).join(', ');

export interface Backend {
    db: PGlite;
    addUser(overrides?: Partial<TestUser>): Promise<TestUser>;
    /** Runs SQL as the database owner. */
    sql<T = Record<string, unknown>>(query: string, params?: unknown[]): Promise<T[]>;
    /** Makes matching database requests fail, e.g. `POST /memory_chunks`. */
    failOn(pattern: RegExp | null): void;
    /** Every request that left the app, as `METHOD host/path`. */
    requests: string[];
    setReply(reply: (request: ChatRequest) => string): void;
    setEmbeddings(respond: ((texts: string[]) => Response) | null): void;
    /** Answers requests to any other website. Without it they fail. */
    setWeb(respond: ((url: URL, request: Request) => Response) | null): void;
    reset(): Promise<void>;
}

/** Texts sharing words get similar vectors. */
export function fakeEmbedding(text: string): number[] {
    const vector = new Array<number>(1024).fill(0);
    vector[0] = 0.01;
    for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
        let hash = 7;
        for (const char of word) hash = (hash * 31 + char.codePointAt(0)!) % 1023;
        vector[hash + 1] += 1;
    }
    return vector;
}

export async function startBackend(): Promise<Backend> {
    const db = await createDatabase('complete_setup.sql');
    const users = new Map<string, TestUser>();
    const requests: string[] = [];
    let failing: RegExp | null = null;
    let web: ((url: URL, request: Request) => Response) | null = null;
    let embeddings: ((texts: string[]) => Response) | null = null;

    const json = (body: unknown, status = 200, headers = {}) =>
        new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

    async function rest(method: string, url: URL, headers: Headers, body: string): Promise<Response> {
        const path = url.pathname.replace('/rest/v1', '');
        if (failing?.test(`${method} ${path}`)) return json({ message: 'simulated database failure', code: 'XX000' }, 500);
        const params = url.searchParams;
        const prefer = headers.get('prefer') ?? '';
        const wantsObject = headers.get('accept')?.includes('pgrst.object');

        try {
            const { rows, count } = await db.transaction(async tx => {
                await tx.exec('SET LOCAL search_path = public, extensions; SET LOCAL ROLE service_role');
                const query = async (sql: string, args: unknown[] = []) =>
                    (await tx.query<{ r: Record<string, unknown>[] }>(`WITH q AS (${sql}) SELECT coalesce(json_agg(q), '[]') AS r FROM q`, args)).rows[0].r;

                if (path.startsWith('/rpc/')) {
                    const name = path.slice(5);
                    const args = JSON.parse(body || '{}');
                    const signature = (await tx.query<{ args: string; returns: string }>(
                        `SELECT pg_get_function_identity_arguments(p.oid) AS args, format_type(prorettype, NULL) AS returns
                         FROM pg_proc p WHERE proname = $1 AND pronamespace = 'public'::regnamespace`, [name])).rows[0];
                    if (!signature) throw Object.assign(new Error(`Could not find the function public.${name}`), { code: 'PGRST202' });
                    const names = Object.keys(args);
                    const values = names.map(n => `${ident(n)} => (SELECT ${ident(n)} FROM json_to_record($1) AS x(${signature.args}))`);
                    if (signature.returns === 'void') {
                        await tx.query(`SELECT public.${ident(name)}(${values.join(', ')})`, [body]);
                        return { rows: [], count: 0 };
                    }
                    return { rows: await query(`SELECT * FROM public.${ident(name)}(${values.join(', ')})`, [body]), count: 0 };
                }

                const table = ident(path.slice(1));
                const filter = where(params);
                const returning = projection(params.get('select'));
                if (method === 'POST') {
                    const input = JSON.parse(body);
                    const list: Record<string, unknown>[] = Array.isArray(input) ? input : [input];
                    const listed = params.get('columns')?.split(',').map(unquote);
                    const inserted: Record<string, unknown>[] = [];
                    for (const row of list) {
                        const keys = prefer.includes('missing=default') || !listed ? Object.keys(row) : listed;
                        const target = params.get('on_conflict')?.split(',').map(ident).join(',');
                        const updates = keys.map(k => `${ident(k)} = EXCLUDED.${ident(k)}`).join(', ');
                        const conflict = !target ? '' : prefer.includes('resolution=ignore-duplicates')
                            ? `ON CONFLICT (${target}) DO NOTHING` : `ON CONFLICT (${target}) DO UPDATE SET ${updates}`;
                        inserted.push(...await query(
                            `INSERT INTO ${table} AS t (${keys.map(ident).join(',')}) SELECT ${keys.map(ident).join(',')}
                             FROM json_populate_record(NULL::public.${table}, $1) ${conflict} RETURNING ${returning}`, [JSON.stringify(row)]));
                    }
                    return { rows: inserted, count: inserted.length };
                }
                if (method === 'PATCH') {
                    const keys = Object.keys(JSON.parse(body));
                    const updated = await query(`UPDATE ${table} AS t SET ${keys.map(k => `${ident(k)} = (SELECT ${ident(k)} FROM json_populate_record(NULL::public.${table}, $1))`).join(', ')} ${filter} RETURNING ${returning}`, [body]);
                    return { rows: updated, count: updated.length };
                }
                if (method === 'DELETE') {
                    const deleted = await query(`DELETE FROM ${table} AS t ${filter} RETURNING ${returning}`);
                    return { rows: deleted, count: deleted.length };
                }
                const order = params.get('order')?.split(',').map(entry => {
                    const [name, direction] = entry.split('.');
                    return `${column(name)} ${direction === 'desc' ? 'DESC' : 'ASC'}`;
                }).join(', ');
                const total = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} t ${filter}`)).rows[0].n;
                const limit = params.get('limit');
                return {
                    // PostgREST returns at most 1000 rows on Supabase
                    rows: method === 'HEAD' ? [] : await query(`SELECT ${returning} FROM ${table} t ${filter} ${order ? `ORDER BY ${order}` : ''} LIMIT ${Math.min(Number(limit ?? 1000), 1000)} OFFSET ${Number(params.get('offset') ?? 0)}`),
                    count: total,
                };
            });

            if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': `*/${count}` } });
            if (wantsObject) {
                if (rows.length !== 1) return json({ code: 'PGRST116', message: 'not one row', details: `The result contains ${rows.length} rows` }, 406);
                return json(rows[0]);
            }
            return json(rows, 200, { 'content-range': `*/${count}` });
        } catch (error) {
            const { code, message } = error as { code?: string; message: string };
            return json({ code, message }, code === 'PGRST202' ? 404 : code === '23505' ? 409 : 400);
        }
    }

    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.host}${url.pathname}`);
        const body = await request.text();

        if (url.host === 'supabase.test') {
            if (url.pathname.startsWith('/rest/v1/')) return rest(request.method, url, request.headers, body);
            if (url.pathname === '/auth/v1/user') {
                const user = [...users.values()].find(u => `Bearer ${u.token}` === request.headers.get('authorization'));
                return user ? json(user) : json({ message: 'invalid token', code: 'bad_jwt' }, 401);
            }
            const adminUser = users.get(url.pathname.replace('/auth/v1/admin/users/', ''));
            if (adminUser) {
                if (request.method === 'PUT') Object.assign(adminUser, JSON.parse(body));
                return json(adminUser);
            }
        }
        if (url.host === 'api.cohere.com') {
            const { texts } = JSON.parse(body) as { texts: string[] };
            return embeddings ? embeddings(texts) : json({ embeddings: texts.map(fakeEmbedding) });
        }
        if (web) return web(url, request);
        throw new Error(`Unexpected request to ${url.host}${url.pathname}`);
    });

    const backend: Backend = {
        db,
        requests,
        async addUser(overrides = {}) {
            const id = overrides.id ?? randomUUID();
            const user: TestUser = { id, email: `${id.slice(0, 8)}@example.com`, token: `token-${id}`, app_metadata: {}, user_metadata: {}, ...overrides };
            await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, user.email]);
            users.set(id, user);
            return user;
        },
        sql: async <T>(query: string, params: unknown[] = []) => (await db.query<T>(query, params)).rows,
        failOn: pattern => { failing = pattern; },
        setReply: reply => { groq.reply = request => reply(request as ChatRequest); },
        setEmbeddings: respond => { embeddings = respond; },
        setWeb: respond => { web = respond; },
        async reset() {
            failing = null;
            // By default a web search finds nothing
            web = () => new Response('<html></html>');
            embeddings = null;
            requests.length = 0;
            groq.reply = () => { throw new Error('This test did not expect a model call'); };
            users.clear();
            await db.exec('TRUNCATE auth.users, rate_limits CASCADE');
        },
    };
    await backend.reset();
    return backend;
}

/** A request as the given user, or without credentials. */
export function request(user: TestUser | null, path: string, { method, body, headers = {} }: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    return new NextRequest(`http://app.test${path}`, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

/** Reads a server-sent event stream to its end. */
export async function events(response: Response): Promise<Array<Record<string, unknown>>> {
    return (await response.text()).split('\n\n').filter(Boolean).map(line => JSON.parse(line.replace(/^data: /, '')));
}
