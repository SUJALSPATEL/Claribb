-- ============================================================
-- CLARIBB Complete Database Setup
-- Run this ENTIRE script in Supabase SQL Editor as one query.
--
-- Safe on a new project AND on an existing one: every statement can be
-- re-run, no rows are deleted, and an older TEXT embedding column is
-- converted to pgvector in place.
-- ============================================================

-- pgvector backs semantic memory search
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
SET search_path = public, extensions;

-- ──────────────────────────────────────────────────────────
-- CORE TABLES
-- ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    color TEXT DEFAULT '#6366f1',
    icon TEXT DEFAULT '🔬',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    title TEXT DEFAULT 'Research Session',
    summary TEXT DEFAULT '',
    open_questions JSONB DEFAULT '[]',
    resolved_questions JSONB DEFAULT '[]',
    message_count INT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT now(),
    ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    memories_used JSONB DEFAULT '[]',
    agent_outputs JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Memory chunks. metadata.embedding_model records which model produced the vector.
CREATE TABLE IF NOT EXISTS memory_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    embedding vector(1536),
    source_type TEXT DEFAULT 'chat',
    source_label TEXT DEFAULT '',
    importance_score FLOAT DEFAULT 0.5,
    access_count INT DEFAULT 0,
    last_accessed TIMESTAMPTZ DEFAULT now(),
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS concepts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    cluster TEXT DEFAULT 'general',
    weight INT DEFAULT 1,
    color TEXT DEFAULT '#6366f1',
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(project_id, label)
);

CREATE TABLE IF NOT EXISTS concept_relationships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    from_concept_id UUID NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    to_concept_id UUID NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    relationship_type TEXT DEFAULT 'related' CHECK (
        relationship_type IN ('supports', 'contradicts', 'extends', 'questions', 'related', 'references')
    ),
    strength FLOAT DEFAULT 0.5,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(project_id, from_concept_id, to_concept_id)
);

CREATE TABLE IF NOT EXISTS research_digests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    connections_found JSONB DEFAULT '[]',
    gaps_detected JSONB DEFAULT '[]',
    open_questions JSONB DEFAULT '[]',
    is_read BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT DEFAULT '',
    avatar_url TEXT DEFAULT '',
    research_domain TEXT DEFAULT '',
    preferences JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- ──────────────────────────────────────────────────────────
-- COLLAB TABLES
-- ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS research_servers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    icon TEXT DEFAULT '🔬',
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    invite_code TEXT UNIQUE NOT NULL,
    is_public BOOLEAN DEFAULT FALSE,
    members_count INT DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS research_servers_invite_code_idx ON research_servers (invite_code);
CREATE INDEX IF NOT EXISTS research_servers_public_idx ON research_servers (is_public, members_count DESC);

CREATE TABLE IF NOT EXISTS server_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (server_id, user_id)
);

CREATE INDEX IF NOT EXISTS server_members_user_idx ON server_members (user_id);
CREATE INDEX IF NOT EXISTS server_members_server_idx ON server_members (server_id);

CREATE TABLE IF NOT EXISTS server_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    user_name TEXT NOT NULL DEFAULT 'Researcher',
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'ai')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_server_messages_server_id ON server_messages(server_id, created_at DESC);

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

-- ──────────────────────────────────────────────────────────
-- LOOKUP INDEXES
-- ──────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS messages_session_idx ON messages (session_id, created_at, id);
CREATE INDEX IF NOT EXISTS sessions_project_idx ON sessions (project_id, user_id, created_at DESC);

-- ──────────────────────────────────────────────────────────
-- RATE LIMITING (shared by every serverless instance)
-- ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS rate_limits (
    key        TEXT PRIMARY KEY,
    count      INT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expires_idx ON rate_limits (expires_at);

-- Counts one hit against `p_key` and reports whether it is within the limit.
-- A single upsert keeps concurrent requests from racing past the limit.
CREATE OR REPLACE FUNCTION consume_rate_limit(p_key TEXT, p_limit INT, p_window_seconds INT)
RETURNS TABLE (allowed BOOLEAN, retry_after INT)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    hit rate_limits%ROWTYPE;
BEGIN
    IF random() < 0.01 THEN
        DELETE FROM rate_limits WHERE expires_at < now() - INTERVAL '1 hour';
    END IF;

    INSERT INTO rate_limits AS rl (key, count, expires_at)
    VALUES (p_key, 1, now() + make_interval(secs => p_window_seconds))
    ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rl.expires_at <= now() THEN 1 ELSE rl.count + 1 END,
        expires_at = CASE WHEN rl.expires_at <= now() THEN EXCLUDED.expires_at ELSE rl.expires_at END
    RETURNING * INTO hit;

    RETURN QUERY SELECT
        hit.count <= p_limit,
        GREATEST(1, CEIL(EXTRACT(EPOCH FROM hit.expires_at - now())))::INT;
END;
$$;

REVOKE ALL ON TABLE rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE rate_limits TO service_role;
REVOKE ALL ON FUNCTION consume_rate_limit(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_rate_limit(TEXT, INT, INT) TO service_role;

-- ──────────────────────────────────────────────────────────
-- TRIGGER: AUTO UPDATE members_count
-- ──────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION update_server_members_count()
-- SECURITY DEFINER: a member leaving may not update research_servers themselves.
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE research_servers SET members_count = members_count + 1, updated_at = NOW() WHERE id = NEW.server_id;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE research_servers SET members_count = GREATEST(1, members_count - 1), updated_at = NOW() WHERE id = OLD.server_id;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_server_members_count ON server_members;
CREATE TRIGGER trg_server_members_count
    AFTER INSERT OR DELETE ON server_members
    FOR EACH ROW EXECUTE FUNCTION update_server_members_count();

-- ──────────────────────────────────────────────────────────
-- ROW LEVEL SECURITY (RLS)
-- ──────────────────────────────────────────────────────────

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE concepts ENABLE ROW LEVEL SECURITY;
ALTER TABLE concept_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_digests ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE server_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE server_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY; -- no policies: service role only

-- Membership lookups used by the policies below. server_members and research_servers
-- each need to consult the other; doing that inside their policies recurses forever.
-- SECURITY DEFINER reads the tables without re-entering RLS, and both functions only
-- ever answer for the calling user.
CREATE OR REPLACE FUNCTION is_server_member(p_server_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (SELECT 1 FROM server_members WHERE server_id = p_server_id AND user_id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION is_server_owner(p_server_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (SELECT 1 FROM research_servers WHERE id = p_server_id AND owner_id = auth.uid());
$$;

REVOKE ALL ON FUNCTION is_server_member(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION is_server_owner(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION is_server_member(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION is_server_owner(UUID) TO authenticated, service_role;

-- Replace every earlier policy on CLARIBB's own tables. Policies are OR-ed together,
-- so an outdated one left behind would undo the rules below.
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN SELECT policyname, tablename FROM pg_policies
             WHERE schemaname = 'public' AND tablename IN (
                'projects', 'sessions', 'messages', 'memory_chunks', 'concepts',
                'concept_relationships', 'research_digests', 'user_profiles',
                'research_servers', 'server_members', 'server_messages', 'rate_limits')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;

-- Core policies. Writes also require owning the target project, otherwise a user could
-- attach rows to someone else's project simply by supplying its id.
CREATE POLICY "proj_all" ON projects FOR ALL TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "sess_all" ON sessions FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid() AND EXISTS (
        SELECT 1 FROM projects p WHERE p.id = project_id AND p.user_id = auth.uid()));
CREATE POLICY "msgs_all" ON messages FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid() AND EXISTS (
        SELECT 1 FROM sessions s
        WHERE s.id = session_id AND s.project_id = messages.project_id AND s.user_id = auth.uid()));
CREATE POLICY "mem_all" ON memory_chunks FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid() AND EXISTS (
        SELECT 1 FROM projects p WHERE p.id = project_id AND p.user_id = auth.uid()));
CREATE POLICY "conc_all" ON concepts FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid() AND EXISTS (
        SELECT 1 FROM projects p WHERE p.id = project_id AND p.user_id = auth.uid()));
CREATE POLICY "rel_all" ON concept_relationships FOR ALL TO authenticated
    USING (EXISTS (
        SELECT 1 FROM projects p WHERE p.id = project_id AND p.user_id = auth.uid()))
    WITH CHECK (
        EXISTS (SELECT 1 FROM concepts c WHERE c.id = from_concept_id
                AND c.project_id = concept_relationships.project_id AND c.user_id = auth.uid())
        AND EXISTS (SELECT 1 FROM concepts c WHERE c.id = to_concept_id
                AND c.project_id = concept_relationships.project_id AND c.user_id = auth.uid()));
CREATE POLICY "dig_all" ON research_digests FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid() AND EXISTS (
        SELECT 1 FROM projects p WHERE p.id = project_id AND p.user_id = auth.uid()));
CREATE POLICY "prof_all" ON user_profiles FOR ALL TO authenticated
    USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- Server policies
CREATE POLICY "srv_sel" ON research_servers FOR SELECT TO authenticated
    USING (is_public OR owner_id = auth.uid() OR is_server_member(id));
CREATE POLICY "srv_ins" ON research_servers FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid());
CREATE POLICY "srv_upd" ON research_servers FOR UPDATE TO authenticated
    USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
CREATE POLICY "srv_del" ON research_servers FOR DELETE TO authenticated USING (owner_id = auth.uid());

-- RLS filters rows, not columns, and public servers are readable by everyone. Column
-- grants keep the invite code out of reach, and keep visibility changes in the API,
-- where the code is rotated.
REVOKE SELECT, UPDATE ON research_servers FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, name, description, icon, owner_id, is_public, members_count, created_at, updated_at)
    ON research_servers TO authenticated;
GRANT UPDATE (name, description, icon, updated_at) ON research_servers TO authenticated;

-- Member policies. Joining has no INSERT policy on purpose: the API checks the invite
-- code (or that the server is public) and inserts with the service role.
CREATE POLICY "smbr_sel" ON server_members FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR is_server_owner(server_id));
CREATE POLICY "smbr_del" ON server_members FOR DELETE TO authenticated USING (user_id = auth.uid());

-- Message policies. Members read (this also authorises Realtime). Sending goes through
-- the API, which sets the author name and the user/ai role.
CREATE POLICY "smsg_sel" ON server_messages FOR SELECT TO authenticated
    USING (is_server_member(server_id));

-- ──────────────────────────────────────────────────────────
-- REALTIME: live server chat
-- ──────────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (
           SELECT 1 FROM pg_publication_tables
           WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'server_messages')
    THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE server_messages;
    END IF;
END $$;

-- An earlier setup endpoint relied on a helper that runs arbitrary SQL. If one was
-- ever created by hand, make sure it cannot be called with a public key.
DO $$
DECLARE fn regprocedure;
BEGIN
    FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'exec_sql'
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    END LOOP;
END $$;

-- ──────────────────────────────────────────────────────────
-- RELOAD PGRST SCHEMA CACHE
-- ──────────────────────────────────────────────────────────
RESET search_path;
NOTIFY pgrst, 'reload schema';

SELECT 'SUCCESS: CLARIBB database is ready' AS result;
