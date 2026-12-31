/**
 * Embeds memories again whose vector is missing, unusable or from another model.
 * Run after supabase/complete_setup.sql, and whenever EMBEDDING_MODEL changes:
 *
 *     npm run memories:reembed            (add -- --dry-run to only count)
 *
 * Safe to interrupt and repeat: finished rows are skipped the next time.
 */
import { createClient } from '@supabase/supabase-js';

// Keep in step with src/lib/openai.ts (a test compares them).
export const EMBEDDING_MODEL = 'embed-multilingual-v3.0';
const MODEL_DIMENSIONS = 1024;
const EMBEDDING_DIMENSIONS = 1536;
const BATCH = 90;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function embed(texts) {
    for (let attempt = 1; ; attempt++) {
        const res = await fetch('https://api.cohere.com/v1/embed', {
            method: 'POST',
            headers: { Authorization: `Bearer ${process.env.COHERE_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ texts: texts.map(t => t.slice(0, 8000)), model: EMBEDDING_MODEL, input_type: 'search_document', truncate: 'END' }),
            signal: AbortSignal.timeout(30_000),
        });
        if ((res.status === 429 || res.status >= 500) && attempt < 5) {
            await sleep(attempt * 5000);
            continue;
        }
        if (!res.ok) throw new Error(`Cohere answered with status ${res.status}`);
        const { embeddings } = await res.json();
        if (embeddings?.length !== texts.length || embeddings.some(e => e.length !== MODEL_DIMENSIONS || !e.some(Boolean))) {
            throw new Error('Cohere returned an unexpected response');
        }
        return embeddings.map(e => `[${[...e, ...new Array(EMBEDDING_DIMENSIONS - MODEL_DIMENSIONS).fill(0)].join(',')}]`);
    }
}

async function main() {
    const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, COHERE_API_KEY } = process.env;
    if (!url || !key || !COHERE_API_KEY) throw new Error('NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and COHERE_API_KEY are required');
    const db = createClient(url, key, { auth: { persistSession: false } });
    const outdated = query => query.or(`embedding.is.null,metadata->>embedding_model.is.null,metadata->>embedding_model.neq.${EMBEDDING_MODEL}`);

    const { count, error } = await outdated(db.from('memory_chunks').select('id', { count: 'exact', head: true }));
    if (error) throw new Error(error.message || 'Could not read memory_chunks');
    console.log(`${count} memories need a new embedding.`);
    if (process.argv.includes('--dry-run')) return;

    let done = 0;
    let lastId = '00000000-0000-0000-0000-000000000000';
    for (;;) {
        const { data: rows, error: readError } = await outdated(db.from('memory_chunks').select('id, content, metadata'))
            .gt('id', lastId).order('id').limit(BATCH);
        if (readError) throw new Error(readError.message);
        if (rows.length === 0) break;

        const vectors = await embed(rows.map(row => row.content));
        for (const [i, row] of rows.entries()) {
            const { error: writeError } = await db.from('memory_chunks')
                .update({ embedding: vectors[i], metadata: { ...row.metadata, embedding_model: EMBEDDING_MODEL } })
                .eq('id', row.id);
            if (writeError) throw new Error(writeError.message);
        }
        lastId = rows.at(-1).id;
        done += rows.length;
        console.log(`${done}/${count}`);
    }
    console.log('Done.');
}

if (process.argv[1]?.endsWith('reembed-memories.mjs')) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
