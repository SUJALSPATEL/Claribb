import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, isUuid, readJson, requireText } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { getProjectMetrics } from '@/lib/memory/metrics';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

const optionalText = (value: unknown, maxLength: number, fallback: string) =>
    typeof value === 'string' && value ? value.slice(0, maxLength) : fallback;

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const { data: projects, error } = await createAdminSupabaseClient()
            .from('projects')
            .select('*')
            .eq('user_id', user.id)
            .order('updated_at', { ascending: false });
        if (error) throw new Error(error.message);

        return NextResponse.json({
            projects: await Promise.all((projects ?? []).map(async project => {
                const metrics = await getProjectMetrics(project.id, user.id);
                return {
                    ...project,
                    memory_count: metrics.memories,
                    session_count: metrics.completedSessions,
                    concept_count: metrics.concepts,
                    depth_score: metrics.depthScore,
                };
            })),
        });
    } catch (error) {
        return errorResponse(error, 'projects GET', 'Failed to fetch projects');
    }
}

export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const { data: project, error } = await createAdminSupabaseClient()
            .from('projects')
            .insert({
                user_id: user.id,
                name: requireText(body.name, 'name', 200),
                description: optionalText(body.description, 2000, ''),
                color: optionalText(body.color, 20, '#6366f1'),
                icon: optionalText(body.icon, 16, '🔬'),
            })
            .select()
            .single();
        if (error) throw new Error(error.message);
        return NextResponse.json({ project });
    } catch (error) {
        return errorResponse(error, 'projects POST', 'Failed to create project');
    }
}

export async function DELETE(req: NextRequest) {
    try {
        // The demo account is shared: one visitor must not remove what others are using
        const user = await requireUser(req, { allowDemo: false });
        const id = new URL(req.url).searchParams.get('id');
        if (!id) throw new ApiError(400, 'id required');
        if (!isUuid(id)) throw new ApiError(404, 'Project not found');

        const { error } = await createAdminSupabaseClient().from('projects').delete().eq('id', id).eq('user_id', user.id);
        if (error) throw new Error(error.message);
        return NextResponse.json({ success: true });
    } catch (error) {
        return errorResponse(error, 'projects DELETE', 'Failed to delete project');
    }
}
