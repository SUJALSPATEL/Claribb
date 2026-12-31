import { ApiError, isUuid } from '@/lib/api/errors';
import { createAdminSupabaseClient } from '@/lib/supabase/server';
import type { Session } from '@/types';

export interface SessionMessage {
    /** Chosen by the client, so saving the same message again is a no-op. */
    id: string;
    role: 'user' | 'assistant';
    content: string;
    created_at?: string;
}

export const MAX_MESSAGE_LENGTH = 50_000;
const MAX_MESSAGES_PER_SAVE = 100;

interface Scope {
    userId: string;
    projectId: string;
    sessionId: string;
}

export function parseMessages(value: unknown): SessionMessage[] {
    if (!Array.isArray(value) || value.length === 0) throw new ApiError(400, 'messages required');
    if (value.length > MAX_MESSAGES_PER_SAVE) throw new ApiError(400, `At most ${MAX_MESSAGES_PER_SAVE} messages can be saved at once`);

    return value.map(message => {
        const { id, role, content, created_at } = message ?? {};
        const valid = isUuid(id) && (role === 'user' || role === 'assistant')
            && typeof content === 'string' && content.trim() && content.length <= MAX_MESSAGE_LENGTH;
        if (!valid) throw new ApiError(400, 'Each message needs a valid id, role and content');
        const time = typeof created_at === 'string' ? Date.parse(created_at) : NaN;
        return {
            id, role, content,
            ...(Number.isNaN(time) ? {} : { created_at: new Date(Math.min(time, Date.now())).toISOString() }),
        };
    });
}

/** Loads a session only if it belongs to this user and project. */
export async function requireSession({ userId, projectId, sessionId }: { userId: string; projectId: string; sessionId: unknown }): Promise<Session> {
    if (!sessionId) throw new ApiError(400, 'sessionId required');
    if (!isUuid(sessionId)) throw new ApiError(404, 'Session not found');
    const { data, error } = await createAdminSupabaseClient()
        .from('sessions')
        .select('*')
        .eq('id', sessionId)
        .eq('user_id', userId)
        .eq('project_id', projectId)
        .maybeSingle();
    if (error) throw new Error(`Session lookup failed: ${error.message}`);
    if (!data) throw new ApiError(404, 'Session not found');
    return data as Session;
}

/**
 * Adds messages to a session. Existing messages are never changed or removed, and the
 * batch is one statement, so a failure leaves the conversation as it was.
 */
export async function saveMessages({ userId, projectId, sessionId }: Scope, messages: SessionMessage[]): Promise<void> {
    const supabase = createAdminSupabaseClient();
    const { error } = await supabase.from('messages').upsert(
        messages.map(message => ({ ...message, session_id: sessionId, project_id: projectId, user_id: userId })),
        // Without an explicit time the database default applies.
        { onConflict: 'id', ignoreDuplicates: true, defaultToNull: false }
    );
    if (error) throw new Error(`Message save failed: ${error.message}`);

    const { count, error: countError } = await supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('session_id', sessionId)
        .eq('user_id', userId);
    const { error: updateError } = countError ? { error: countError } : await supabase
        .from('sessions')
        .update({ message_count: count ?? 0 })
        .eq('id', sessionId)
        .eq('user_id', userId);
    // The messages are safe and the next save recounts, so this is not a failed save.
    if (updateError) console.error('[sessions] message count not updated:', updateError.message);
}

export async function loadMessages(sessionId: string, userId: string): Promise<SessionMessage[]> {
    const { data, error } = await createAdminSupabaseClient()
        .from('messages')
        .select('id, role, content, created_at')
        .eq('session_id', sessionId)
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
    if (error) throw new Error(`Message lookup failed: ${error.message}`);
    return (data ?? []) as SessionMessage[];
}

/** Summary and open questions of the last completed session, which carry over to the next. */
export async function getPreviousSession(projectId: string, userId: string): Promise<{ summary?: string; openQuestions: string[] }> {
    const { data, error } = await createAdminSupabaseClient()
        .from('sessions')
        .select('summary, open_questions')
        .eq('project_id', projectId)
        .eq('user_id', userId)
        .not('ended_at', 'is', null)
        .order('ended_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    if (error) throw new Error(`Previous session lookup failed: ${error.message}`);
    return {
        summary: data?.summary || undefined,
        openQuestions: Array.isArray(data?.open_questions) ? data.open_questions.slice(0, 10) : [],
    };
}
