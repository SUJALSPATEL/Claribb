import { describe, expect, it } from 'vitest';
import { asService, createDatabase, id, sqlFile, vec } from '../helpers/database';

const searchSection = (file: string) => {
    const text = sqlFile(file).replace(/\r\n/g, '\n');
    return text.slice(text.indexOf('-- MEMORY SEARCH'), text.indexOf('-- END MEMORY SEARCH'));
};

describe('database setup scripts', () => {
    it('runs on a new project, can be re-run, and accepts the addendum before or after', async () => {
        const db = await createDatabase(
            'complete_setup.sql', 'schema_v2_addendum.sql', 'complete_setup.sql', 'schema_v2_addendum.sql'
        );
        const { rows } = await db.query<{ proname: string }>(
            `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY proname`);
        const names = rows.map(r => r.proname);
        for (const fn of ['search_memories', 'increment_access_count', 'increment_concept_weights', 'consume_rate_limit']) {
            expect(names.filter(n => n === fn)).toEqual([fn]);
        }
        const { rows: published } = await db.query(
            `SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'server_messages'`);
        expect(published).toHaveLength(1);
        await db.close();
    });

    it('upgrades a database built from the older numbered files', async () => {
        const db = await createDatabase(
            'schema.sql', 'schema_v2_addendum.sql', 'schema_v3_collab.sql', 'schema_v4_server_chat.sql', 'complete_setup.sql');
        const { rows } = await db.query<{ policyname: string }>(
            `SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'Users can%'`);
        expect(rows).toEqual([]);
        await db.close();
    });

    it('converts TEXT embeddings in place without losing memories', async () => {
        const db = await createDatabase();
        // The memory_chunks table exactly as earlier versions of complete_setup.sql made it.
        await db.exec(`
            CREATE TABLE projects (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, name TEXT NOT NULL,
                description TEXT, color TEXT, icon TEXT, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now());
            CREATE TABLE memory_chunks (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, project_id UUID NOT NULL,
                content TEXT NOT NULL, embedding TEXT DEFAULT NULL, source_type TEXT DEFAULT 'chat', source_label TEXT DEFAULT '',
                importance_score FLOAT DEFAULT 0.5, access_count INT DEFAULT 0, last_accessed TIMESTAMPTZ DEFAULT now(),
                metadata JSONB DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT now());
        `);
        const insert = (content: string, embedding: string | null) => db.query(
            `INSERT INTO memory_chunks (user_id, project_id, content, embedding) VALUES ($1, $2, $3, $4)`,
            [id(1), id(10), content, embedding]);
        await insert('valid', vec(1));
        await insert('zero', vec(0));
        await insert('wrong size', '[1,2,3]');
        await insert('garbage', 'not a vector');
        await insert('none', null);

        await db.exec(sqlFile('complete_setup.sql'));

        const { rows } = await db.query<{ content: string; searchable: boolean }>(
            `SELECT content, embedding IS NOT NULL AS searchable FROM memory_chunks ORDER BY content`);
        expect(rows).toEqual([
            { content: 'garbage', searchable: false }, { content: 'none', searchable: false },
            { content: 'valid', searchable: true }, { content: 'wrong size', searchable: false },
            { content: 'zero', searchable: false },
        ]);
        await db.close();
    });

    it('keeps the shared memory search section identical in both files', () => {
        expect(searchSection('complete_setup.sql').length).toBeGreaterThan(1000);
        expect(searchSection('schema_v2_addendum.sql')).toBe(searchSection('complete_setup.sql'));
    });

    it('leaves policies on unrelated tables alone', async () => {
        const db = await createDatabase('complete_setup.sql');
        await db.exec(`CREATE TABLE other_app (id INT); ALTER TABLE other_app ENABLE ROW LEVEL SECURITY;
                       CREATE POLICY keep_me ON other_app FOR SELECT USING (true);`);
        await db.exec(sqlFile('complete_setup.sql'));
        expect((await db.query(`SELECT 1 FROM pg_policies WHERE policyname = 'keep_me'`)).rows).toHaveLength(1);
        await asService(db, 'SELECT 1');
        await db.close();
    });
});
