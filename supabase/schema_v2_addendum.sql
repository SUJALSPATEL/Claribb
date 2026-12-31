-- ============================================================
-- CLARIBB Schema v2 — Memory search addendum
--
-- complete_setup.sql already includes everything here. Use this file only to add
-- memory search to a database without touching its policies. It can run after
-- complete_setup.sql or schema.sql, any number of times.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
SET search_path = public, extensions;

-- ──────────────────────────────────────────────────────────
-- MEMORY SEARCH
-- This section is identical in complete_setup.sql and schema_v2_addendum.sql
-- (tests/sql/setup.test.ts fails if the two drift apart).
-- ──────────────────────────────────────────────────────────

-- Databases created by earlier versions stored embeddings as TEXT. Convert in place.
-- Unparseable, wrong-sized and all-zero values were never searchable, so they become
-- NULL; the memory text itself is untouched and can be re-embedded
-- (npm run memories:reembed).
CREATE OR REPLACE FUNCTION pg_temp.to_embedding(raw TEXT)
RETURNS vector LANGUAGE plpgsql AS $$
DECLARE
    parsed vector;
BEGIN
    parsed := raw::vector(1536);
    IF vector_norm(parsed) = 0 THEN
        RETURN NULL;
    END IF;
    RETURN parsed;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'memory_chunks'
          AND column_name = 'embedding' AND data_type = 'text'
    ) THEN
        ALTER TABLE memory_chunks ALTER COLUMN embedding DROP DEFAULT;
        ALTER TABLE memory_chunks
            ALTER COLUMN embedding TYPE vector(1536) USING pg_temp.to_embedding(embedding);
    END IF;
END $$;

-- Search is exact within one project, so the filter columns are what need an index.
-- (A global HNSW/IVFFlat index is applied before the project filter and can silently
-- drop matches that belong to small projects.)
CREATE INDEX IF NOT EXISTS memory_chunks_project_user_idx ON memory_chunks (project_id, user_id);

-- Remove earlier signatures: CREATE OR REPLACE cannot change a return type, and
-- leaving an overload behind makes the RPC call ambiguous.
DROP FUNCTION IF EXISTS search_memories(vector, UUID, UUID, DOUBLE PRECISION, INT);
DROP FUNCTION IF EXISTS search_memories(vector, UUID, UUID, DOUBLE PRECISION, INT, TEXT);

-- Vectors from different embedding models are not comparable, so only rows produced
-- by the requested model are considered. Rows without a recorded model predate the
-- switch to multilingual embeddings and were created by embed-english-v3.0.
CREATE FUNCTION search_memories(
    query_embedding       vector(1536),
    match_project_id      UUID,
    match_user_id         UUID,
    match_threshold       DOUBLE PRECISION DEFAULT 0.4,
    match_count           INT DEFAULT 8,
    match_embedding_model TEXT DEFAULT 'embed-multilingual-v3.0'
)
RETURNS TABLE (
    id               UUID,
    content          TEXT,
    source_type      TEXT,
    source_label     TEXT,
    importance_score DOUBLE PRECISION,
    access_count     INT,
    metadata         JSONB,
    created_at       TIMESTAMPTZ,
    similarity       DOUBLE PRECISION
)
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
    WITH candidates AS MATERIALIZED (
        SELECT mc.*, 1 - (mc.embedding <=> query_embedding) AS score
        FROM memory_chunks mc
        WHERE mc.project_id = match_project_id
          AND mc.user_id = match_user_id
          AND mc.embedding IS NOT NULL
          AND COALESCE(mc.metadata->>'embedding_model', 'embed-english-v3.0') = match_embedding_model
    )
    SELECT c.id, c.content, c.source_type, c.source_label, c.importance_score,
           c.access_count, c.metadata, c.created_at, c.score
    FROM candidates c
    WHERE c.score >= match_threshold
    ORDER BY c.score DESC, c.id
    LIMIT LEAST(GREATEST(match_count, 0), 50);
$$;

CREATE OR REPLACE FUNCTION increment_access_count(memory_ids UUID[])
RETURNS VOID LANGUAGE sql
SET search_path = public
AS $$
    UPDATE memory_chunks
    SET access_count = COALESCE(access_count, 0) + 1, last_accessed = now()
    WHERE id = ANY(memory_ids);
$$;

CREATE OR REPLACE FUNCTION increment_concept_weights(concept_ids UUID[])
RETURNS VOID LANGUAGE sql
SET search_path = public
AS $$
    UPDATE concepts SET weight = COALESCE(weight, 1) + 1 WHERE id = ANY(concept_ids);
$$;

-- These take ids as arguments, so only the server (service role) may call them.
REVOKE ALL ON FUNCTION search_memories(vector, UUID, UUID, DOUBLE PRECISION, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION increment_access_count(UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION increment_concept_weights(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_memories(vector, UUID, UUID, DOUBLE PRECISION, INT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION increment_access_count(UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION increment_concept_weights(UUID[]) TO service_role;
-- END MEMORY SEARCH

RESET search_path;
NOTIFY pgrst, 'reload schema';
