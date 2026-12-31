import { NextRequest, NextResponse } from 'next/server';
import { errorResponse } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { getProjectMetrics } from '@/lib/memory/metrics';

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, new URL(req.url).searchParams.get('projectId'));
        return NextResponse.json({ metrics: await getProjectMetrics(project.id, user.id) });
    } catch (error) {
        return errorResponse(error, 'project metrics', 'Failed to load project metrics');
    }
}
