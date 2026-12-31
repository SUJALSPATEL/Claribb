-- ============================================================
-- CLARIBB Schema v3 — Collab Feature
-- Run this in Supabase SQL Editor (Dashboard > SQL Editor)
-- Adds: research_servers, server_members tables
-- Superseded by complete_setup.sql, which already contains these tables.
-- ============================================================

-- ============================================================
-- TABLE: research_servers
-- ============================================================
CREATE TABLE IF NOT EXISTS research_servers (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            TEXT NOT NULL,
    description     TEXT DEFAULT '',
    icon            TEXT DEFAULT '🔬',
    owner_id        UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    invite_code     TEXT UNIQUE NOT NULL,
    is_public       BOOLEAN DEFAULT FALSE,
    members_count   INT DEFAULT 1,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Index for fast invite code lookups  
CREATE UNIQUE INDEX IF NOT EXISTS research_servers_invite_code_idx ON research_servers (invite_code);

-- Index for public server discovery
CREATE INDEX IF NOT EXISTS research_servers_public_idx ON research_servers (is_public, members_count DESC);

-- ============================================================
-- TABLE: server_members
-- ============================================================
CREATE TABLE IF NOT EXISTS server_members (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id   UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role        TEXT DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at   TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (server_id, user_id)
);

-- Index for quick member lookups
CREATE INDEX IF NOT EXISTS server_members_user_idx ON server_members (user_id);
CREATE INDEX IF NOT EXISTS server_members_server_idx ON server_members (server_id);

-- ============================================================
-- Auto-update members_count when someone joins/leaves
-- ============================================================
CREATE OR REPLACE FUNCTION update_server_members_count()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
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

-- ============================================================
-- Row Level Security (RLS)
-- ============================================================
ALTER TABLE research_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE server_members   ENABLE ROW LEVEL SECURITY;

-- Access policies live in complete_setup.sql, together with the helper functions they
-- need. The ones that used to be here referenced each other and failed with "infinite
-- recursion detected in policy". Run complete_setup.sql after this file; until then
-- RLS denies all direct access.
