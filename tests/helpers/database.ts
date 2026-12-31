import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

/** The parts of a Supabase project that the setup scripts rely on. */
const SUPABASE_STUB = `
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
        $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA extensions;
    GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
    CREATE PUBLICATION supabase_realtime;
`;

/** Supabase's API resolves types from both schemas. */
const API_SEARCH_PATH = 'SET LOCAL search_path = public, extensions';

export const sqlFile = (name: string) => readFileSync(`supabase/${name}`, 'utf8');

export async function createDatabase(...scripts: string[]) {
    const db = await PGlite.create({ extensions: { vector } });
    await db.exec(SUPABASE_STUB);
    for (const script of scripts) await db.exec(sqlFile(script));
    return db;
}

/** Runs `sql` the way PostgREST would for a signed-in user (or `null` for anon). */
export async function asUser<T = Record<string, unknown>>(
    db: PGlite, userId: string | null, sql: string, params: unknown[] = []
) {
    return db.transaction(async tx => {
        await tx.exec(`${API_SEARCH_PATH}; SET LOCAL ROLE ${userId ? 'authenticated' : 'anon'}`);
        await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId ?? '']);
        return (await tx.query<T>(sql, params)).rows;
    });
}

export async function asService<T = Record<string, unknown>>(db: PGlite, sql: string, params: unknown[] = []) {
    return db.transaction(async tx => {
        await tx.exec(`${API_SEARCH_PATH}; SET LOCAL ROLE service_role`);
        return (await tx.query<T>(sql, params)).rows;
    });
}

/** A 1536-dimension vector literal with the given leading values. */
export const vec = (...lead: number[]) => `[${[...lead, ...new Array(1536 - lead.length).fill(0)].join(',')}]`;

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
