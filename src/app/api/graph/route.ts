import { NextRequest, NextResponse } from 'next/server';
import { errorResponse } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, new URL(req.url).searchParams.get('projectId'));
        const supabase = createAdminSupabaseClient();

        const [concepts, relationships] = await Promise.all([
            supabase.from('concepts').select('*').eq('project_id', project.id).eq('user_id', user.id)
                .order('weight', { ascending: false }).limit(80),
            supabase.from('concept_relationships').select('*').eq('project_id', project.id).limit(200),
        ]);
        const loadError = concepts.error ?? relationships.error;
        if (loadError) throw new Error(loadError.message);

        return NextResponse.json({
            nodes: concepts.data ?? [],
            edges: (relationships.data ?? []).map(relationship => ({
                ...relationship,
                source_id: relationship.from_concept_id,
                target_id: relationship.to_concept_id,
            })),
        });
    } catch (error) {
        return errorResponse(error, 'graph', 'Failed to load the knowledge graph');
    }
}
