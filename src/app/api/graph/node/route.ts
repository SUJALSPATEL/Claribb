import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, isUuid } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { retrieveMemories } from '@/lib/memory/store';
import { SIMILARITY } from '@/lib/memory/thresholds';
import { limitMemoryPreview } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

interface NodeMemory {
    id: string;
    content: string;
    source_type: string;
    source_label: string;
    importance_score: number;
    created_at: string;
    similarity?: number;
}

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const { searchParams } = new URL(req.url);
        const conceptId = searchParams.get('conceptId');
        if (!conceptId) throw new ApiError(400, 'conceptId and projectId required');
        const project = await requireProject(user.id, searchParams.get('projectId'));
        if (!isUuid(conceptId)) throw new ApiError(404, 'Concept not found');
        await limitMemoryPreview(user.id);
        const supabase = createAdminSupabaseClient();

        const { data: concept, error: conceptError } = await supabase
            .from('concepts')
            .select('id, label, weight, cluster, color, created_at')
            .eq('id', conceptId)
            .eq('project_id', project.id)
            .eq('user_id', user.id)
            .maybeSingle();
        if (conceptError) throw new Error(conceptError.message);
        if (!concept) throw new ApiError(404, 'Concept not found');

        const relationships = (column: 'from_concept_id' | 'to_concept_id') => supabase
            .from('concept_relationships')
            .select('id, relationship_type, strength, from_concept_id, to_concept_id')
            .eq(column, concept.id)
            .eq('project_id', project.id)
            .limit(6);

        // Substring matches on the concept's first word supplement the search by meaning
        const firstWord = concept.label.split(' ')[0].replace(/[\\%_]/g, '\\$&');
        const [relFrom, relTo, textMatches, semanticMatches] = await Promise.all([
            relationships('from_concept_id'),
            relationships('to_concept_id'),
            supabase
                .from('memory_chunks')
                .select('id, content, source_type, source_label, importance_score, created_at')
                .eq('project_id', project.id)
                .eq('user_id', user.id)
                .ilike('content', `%${firstWord}%`)
                .order('importance_score', { ascending: false })
                .limit(4),
            retrieveMemories(concept.label, project.id, user.id, { threshold: SIMILARITY.broad, limit: 6, trackAccess: false })
                .catch(error => {
                    console.error('[graph/node] semantic search', error);
                    return null;
                }),
        ]);
        const loadError = relFrom.error ?? relTo.error ?? textMatches.error;
        if (loadError) throw new Error(loadError.message);

        const related = [
            ...(relFrom.data ?? []).map(r => ({ ...r, direction: 'from', target_id: r.to_concept_id })),
            ...(relTo.data ?? []).map(r => ({ ...r, direction: 'to', source_id: r.from_concept_id })),
        ];
        const relatedIds = [...new Set(related.map(r => r.direction === 'from' ? r.to_concept_id : r.from_concept_id))].slice(0, 8);

        let relatedConcepts: Array<{ id: string; label: string; weight: number; cluster: string }> = [];
        if (relatedIds.length > 0) {
            const { data, error } = await supabase
                .from('concepts')
                .select('id, label, weight, cluster')
                .in('id', relatedIds)
                .eq('project_id', project.id)
                .eq('user_id', user.id);
            if (error) throw new Error(error.message);
            relatedConcepts = data ?? [];
        }

        const memories = new Map<string, NodeMemory>();
        for (const memory of [...(semanticMatches ?? []), ...(textMatches.data ?? [])] as NodeMemory[]) {
            if (!memories.has(memory.id)) memories.set(memory.id, memory);
        }

        return NextResponse.json({
            concept,
            memories: [...memories.values()].slice(0, 8),
            semanticSearchAvailable: semanticMatches !== null,
            relatedConcepts,
            relationships: related,
        });
    } catch (error) {
        return errorResponse(error, 'graph/node', 'Failed to fetch node details');
    }
}
