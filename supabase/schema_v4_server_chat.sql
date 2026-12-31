-- Superseded by complete_setup.sql, which already contains this table.
-- Server chat messages table
CREATE TABLE IF NOT EXISTS server_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    user_name TEXT NOT NULL DEFAULT 'Researcher',
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'ai')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Index for fast server message fetching
CREATE INDEX IF NOT EXISTS idx_server_messages_server_id ON server_messages(server_id, created_at DESC);

-- Enable RLS
ALTER TABLE server_messages ENABLE ROW LEVEL SECURITY;

-- Policies and the Realtime publication are set up by complete_setup.sql; run it after
-- this file. Until then RLS denies all direct access.
