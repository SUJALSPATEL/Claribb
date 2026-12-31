import { requireProject } from '@/lib/auth/guard';
import { EMBEDDING_MODEL, embedDocuments, embedQuery, formatEmbedding, openai } from '@/lib/openai';
import { createAdminSupabaseClient } from '@/lib/supabase/server';
import type { ConceptRelationship, MemoryChunk } from '@/types';
import { chunkText, cleanText } from './chunker';
import { SIMILARITY } from './thresholds';

// These functions use the service role, which bypasses RLS. Everything that writes
// therefore checks project ownership itself instead of trusting its caller.

export interface StoreMemoryOptions {
    userId: string;
    projectId: string;
    content: string;
    sourceType: MemoryChunk['source_type'];
    sourceLabel: string;
    importanceScore?: number;
    metadata?: Record<string, unknown>;
    /** Storing the same key twice is a no-op, which makes retries safe. */
    dedupeKey?: string;
}

/** Chunks, embeds and stores text. Returns the number of chunks now stored for it. */
export async function storeMemory(opts: StoreMemoryOptions): Promise<number> {
    await requireProject(opts.userId, opts.projectId);
    const supabase = createAdminSupabaseClient();

    if (opts.dedupeKey) {
        const { count, error } = await supabase
            .from('memory_chunks')
            .select('id', { count: 'exact', head: true })
            .eq('project_id', opts.projectId)
            .eq('user_id', opts.userId)
            .eq('metadata->>dedupe_key', opts.dedupeKey);
        if (error) throw new Error(`Memory lookup failed: ${error.message}`);
        if (count) return count;
    }

    const chunks = chunkText(cleanText(opts.content));
    if (chunks.length === 0) return 0;

    const embeddings = await embedDocuments(chunks);

    // One insert statement, so either every chunk is stored or none is.
    const { error } = await supabase.from('memory_chunks').insert(chunks.map((content, i) => ({
        user_id: opts.userId,
        project_id: opts.projectId,
        content,
        embedding: formatEmbedding(embeddings[i]),
        source_type: opts.sourceType,
        source_label: opts.sourceLabel,
        importance_score: opts.importanceScore ?? 0.5,
        metadata: {
            ...opts.metadata,
            embedding_model: EMBEDDING_MODEL,
            ...(opts.dedupeKey ? { dedupe_key: opts.dedupeKey } : {}),
        },
    })));
    if (error) throw new Error(`Memory store failed: ${error.message}`);

    return chunks.length;
}

/** Finds the user's memories closest in meaning to `query`. Throws if search is unavailable. */
export async function retrieveMemories(
    query: string,
    projectId: string,
    userId: string,
    { threshold = SIMILARITY.relevant as number, limit = 8, trackAccess = true } = {}
): Promise<MemoryChunk[]> {
    return searchByEmbedding(await embedQuery(query), projectId, userId, { threshold, limit, trackAccess });
}

/** Same as retrieveMemories, for searching several projects with one embedded query. */
export async function searchByEmbedding(
    embedding: number[],
    projectId: string,
    userId: string,
    { threshold = SIMILARITY.relevant as number, limit = 8, trackAccess = true } = {}
): Promise<MemoryChunk[]> {
    const supabase = createAdminSupabaseClient();
    const { data, error } = await supabase.rpc('search_memories', {
        query_embedding: formatEmbedding(embedding),
        match_project_id: projectId,
        match_user_id: userId,
        match_threshold: threshold,
        match_count: limit,
        match_embedding_model: EMBEDDING_MODEL,
    });
    if (error) throw new Error(`Memory search failed: ${error.message}`);

    const memories = (data ?? []) as MemoryChunk[];
    if (trackAccess && memories.length > 0) {
        // Usage statistics only: a failure here must not cost the user their results.
        const { error: trackError } = await supabase.rpc('increment_access_count', { memory_ids: memories.map(m => m.id) });
        if (trackError) console.warn('[memory] access count not updated:', trackError.message);
    }
    return memories;
}

const RELATIONSHIP_TYPES: ReadonlySet<string> = new Set<ConceptRelationship['relationship_type']>(
    ['supports', 'contradicts', 'extends', 'questions', 'related', 'references']);

const normalizeLabel = (label: unknown) => typeof label === 'string' ? label.toLowerCase().trim().slice(0, 100) : '';

/**
 * Extracts concepts and relationships from text into the project's knowledge graph.
 * A concept's weight is the number of times it has come up: 1 when first seen, plus one
 * for each later extraction that mentions it.
 *
 * Returns how many concepts are new to the project. Throws if extraction or storage fails.
 */
export async function extractAndStoreConcepts(content: string, projectId: string, userId: string): Promise<number> {
    await requireProject(userId, projectId);

    const response = await openai.chat.completions.create({
        messages: [
            {
                role: 'system',
                content: `Extract key concepts and their relationships from the research text.
Return ONLY a JSON object in this exact format:
{
  "concepts": ["concept1", "concept2", ...],
  "relationships": [
    {"from": "concept1", "to": "concept2", "type": "supports|contradicts|extends|questions|related|references", "strength": 0.8}
  ]
}
Keep concepts concise (2-4 words). Extract 3-8 concepts. Extract 2-6 relationships.`,
            },
            { role: 'user', content: content.slice(0, 3000) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
        max_tokens: 1000,
    });

    const parsed = JSON.parse(response.choices[0].message.content || '{}') as {
        concepts?: unknown;
        relationships?: unknown;
    };
    const labels = [...new Set((Array.isArray(parsed.concepts) ? parsed.concepts : []).map(normalizeLabel).filter(Boolean))].slice(0, 12);
    if (labels.length === 0) return 0;

    const supabase = createAdminSupabaseClient();

    // Insert only what is new. Overwriting existing rows would reset their weight.
    const { data: created, error: insertError } = await supabase
        .from('concepts')
        .upsert(
            labels.map(label => ({ project_id: projectId, user_id: userId, label, cluster: 'general', weight: 1, color: '#6366f1' })),
            { onConflict: 'project_id,label', ignoreDuplicates: true }
        )
        .select('id');
    if (insertError) throw new Error(`Concept store failed: ${insertError.message}`);

    const { data: concepts, error: readError } = await supabase
        .from('concepts')
        .select('id, label')
        .eq('project_id', projectId)
        .eq('user_id', userId)
        .in('label', labels);
    if (readError) throw new Error(`Concept lookup failed: ${readError.message}`);

    const createdIds = new Set((created ?? []).map(c => c.id));
    const repeatedIds = (concepts ?? []).map(c => c.id).filter(id => !createdIds.has(id));
    if (repeatedIds.length > 0) {
        const { error } = await supabase.rpc('increment_concept_weights', { concept_ids: repeatedIds });
        if (error) throw new Error(`Concept weight update failed: ${error.message}`);
    }

    const idByLabel = new Map((concepts ?? []).map(c => [c.label, c.id]));
    const relationships = (Array.isArray(parsed.relationships) ? parsed.relationships : []).flatMap(r => {
        const from = idByLabel.get(normalizeLabel(r?.from));
        const to = idByLabel.get(normalizeLabel(r?.to));
        if (!from || !to || from === to) return [];
        const strength = Number(r.strength);
        return [{
            project_id: projectId,
            from_concept_id: from,
            to_concept_id: to,
            relationship_type: RELATIONSHIP_TYPES.has(r.type) ? r.type : 'related',
            strength: Number.isFinite(strength) ? Math.min(Math.max(strength, 0), 1) : 0.5,
        }];
    });
    if (relationships.length > 0) {
        const { error } = await supabase
            .from('concept_relationships')
            .upsert(relationships, { onConflict: 'project_id,from_concept_id,to_concept_id', ignoreDuplicates: true });
        if (error) throw new Error(`Relationship store failed: ${error.message}`);
    }

    return createdIds.size;
}
