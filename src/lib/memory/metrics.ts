import { createAdminSupabaseClient } from '@/lib/supabase/server';

export interface ProjectMetrics {
    /** Stored memory chunks. */
    memories: number;
    /** Sessions that were ended and summarised. Merely opening a workspace does not count. */
    completedSessions: number;
    /** Distinct concepts in the knowledge graph. */
    concepts: number;
    /** Questions that session summaries recorded as resolved. */
    resolvedQuestions: number;
    /** 0–100, see computeDepthScore. */
    depthScore: number;
}

/**
 * How much research a project has accumulated, 0–100. Each input counts up to a target:
 * 100 memories (35 points), 20 completed sessions (25), 40 concepts (25) and 10 resolved
 * questions (15). The same data always gives the same score.
 */
export function computeDepthScore(counts: Omit<ProjectMetrics, 'depthScore'>): number {
    return Math.round(
        Math.min(counts.memories / 100, 1) * 35 +
        Math.min(counts.completedSessions / 20, 1) * 25 +
        Math.min(counts.concepts / 40, 1) * 25 +
        Math.min(counts.resolvedQuestions / 10, 1) * 15
    );
}

/** Counts are scoped to the user, so callers need no separate ownership check to stay safe. */
export async function getProjectMetrics(projectId: string, userId: string): Promise<ProjectMetrics> {
    const supabase = createAdminSupabaseClient();
    const count = (table: 'memory_chunks' | 'concepts') => supabase
        .from(table).select('id', { count: 'exact', head: true }).eq('project_id', projectId).eq('user_id', userId);

    const [memories, concepts, sessions] = await Promise.all([
        count('memory_chunks'),
        count('concepts'),
        supabase.from('sessions').select('resolved_questions').eq('project_id', projectId).eq('user_id', userId).not('ended_at', 'is', null),
    ]);
    const error = memories.error ?? concepts.error ?? sessions.error;
    if (error) throw new Error(`Metrics lookup failed: ${error.message}`);

    const completed = sessions.data ?? [];
    const counts = {
        memories: memories.count ?? 0,
        completedSessions: completed.length,
        concepts: concepts.count ?? 0,
        resolvedQuestions: completed.reduce((sum, s) => sum + (Array.isArray(s.resolved_questions) ? s.resolved_questions.length : 0), 0),
    };
    return { ...counts, depthScore: computeDepthScore(counts) };
}
