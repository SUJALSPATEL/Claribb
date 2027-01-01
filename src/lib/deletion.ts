import { createAdminSupabaseClient } from '@/lib/supabase/server';

// These use the service role, which bypasses RLS, so callers must check ownership first.

type Failure = { code?: string; message: string } | null;
const FOREIGN_KEY_VIOLATION = '23503';
const PAGE = 1000;
const KEYS_PER_REQUEST = 100;

/** Everything that belongs to a project, in an order that never breaks a reference. */
const PROJECT_TABLES = ['messages', 'sessions', 'concept_relationships', 'concepts', 'memory_chunks', 'research_digests'] as const;

function check(what: string, error: Failure) {
    if (error) throw new Error(`${what} could not be deleted: ${error.message}`);
}

/**
 * Deletes a project with its sessions, messages, memories, concepts and digests. Normally the
 * database removes those together with the project, in one step. A database that was set up
 * without cascading deletes refuses, and then they are removed first.
 */
export async function deleteProject(projectId: string, userId: string): Promise<void> {
    const supabase = createAdminSupabaseClient();
    const remove = async () => (await supabase.from('projects').delete().eq('id', projectId).eq('user_id', userId)).error;

    let error = await remove();
    if (error?.code === FOREIGN_KEY_VIOLATION) {
        for (const table of PROJECT_TABLES) {
            check(table, (await supabase.from(table).delete().eq('project_id', projectId)).error);
        }
        error = await remove();
    }
    check('Project', error);
}

/**
 * Deletes a session, its messages and the memories made from them. Memories go first: they
 * are found through the messages, so a failure part-way can be repaired by trying again.
 * Concepts stay, because a concept does not record which conversations mentioned it.
 */
export async function deleteSession({ userId, projectId, sessionId }: { userId: string; projectId: string; sessionId: string }): Promise<void> {
    const supabase = createAdminSupabaseClient();

    const memoryKeys = [`session:${sessionId}`];
    // Each page starts after the last id seen, so this ends whatever the server's row limit is
    for (let after = '00000000-0000-0000-0000-000000000000'; ;) {
        const { data, error } = await supabase
            .from('messages')
            .select('id')
            .eq('session_id', sessionId)
            .eq('user_id', userId)
            .eq('role', 'assistant')
            .gt('id', after)
            .order('id')
            .limit(PAGE);
        if (error) throw new Error(`Message lookup failed: ${error.message}`);
        if (!data?.length) break;
        memoryKeys.push(...data.map(message => `answer:${message.id}`));
        after = data[data.length - 1].id;
    }

    for (let i = 0; i < memoryKeys.length; i += KEYS_PER_REQUEST) {
        check('Memories', (await supabase
            .from('memory_chunks')
            .delete()
            .eq('project_id', projectId)
            .eq('user_id', userId)
            .in('metadata->>dedupe_key', memoryKeys.slice(i, i + KEYS_PER_REQUEST))).error);
    }

    // Messages are removed with the session wherever deletes cascade; doing it here covers the rest
    check('Messages', (await supabase.from('messages').delete().eq('session_id', sessionId).eq('user_id', userId)).error);
    check('Session', (await supabase.from('sessions').delete().eq('id', sessionId).eq('user_id', userId)).error);
}
