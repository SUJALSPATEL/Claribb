import { NextRequest, NextResponse } from 'next/server';
import { errorResponse } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

/** The most mentioned concepts. More than this is unreadable on one canvas. */
const MAX_CONCEPTS = 150;

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, new URL(req.url).searchParams.get('projectId'));
        const supabase = createAdminSupabaseClient();

        const [concepts, relationships] = await Promise.all([
            supabase.from('concepts').select('*', { count: 'exact' }).eq('project_id', project.id).eq('user_id', user.id)
                .order('weight', { ascending: false }).order('created_at', { ascending: false }).limit(MAX_CONCEPTS),
            supabase.from('concept_relationships').select('*').eq('project_id', project.id)
                .order('strength', { ascending: false }).limit(1000),
        ]);
        const loadError = concepts.error ?? relationships.error;
        if (loadError) throw new Error(loadError.message);

        const nodes = concepts.data ?? [];
        const included = new Set(nodes.map(concept => concept.id));
        return NextResponse.json({
            projectName: project.name,
            totalConcepts: concepts.count ?? nodes.length,
            nodes,
            edges: (relationships.data ?? []).filter(r => included.has(r.from_concept_id) && included.has(r.to_concept_id)).map(relationship => ({
                ...relationship,
                source_id: relationship.from_concept_id,
                target_id: relationship.to_concept_id,
            })),
        });
    } catch (error) {
        return errorResponse(error, 'graph', 'Failed to load the knowledge graph');
    }
}
