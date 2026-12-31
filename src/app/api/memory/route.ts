import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, readJson, requireText } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { extractAndStoreConcepts, retrieveMemories, storeMemory } from '@/lib/memory/store';
import { limitAi, limitMemoryPreview } from '@/lib/security/rate-limit';
import { fetchPublicPage } from '@/lib/security/safe-fetch';
import { createAdminSupabaseClient } from '@/lib/supabase/server';
import { extractPage } from '@/lib/text';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_NOTE = 50_000;
const MAX_PAGE_TEXT = 8000;

// POST: add a note or a web page to a project's memory
export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const project = await requireProject(user.id, body.projectId);
        const customLabel = typeof body.sourceLabel === 'string' ? body.sourceLabel.trim().slice(0, 200) : '';

        let content: string;
        let label: string;
        let sourceType: 'note' | 'url';

        if (body.type === 'text') {
            content = requireText(body.content, 'content', MAX_NOTE);
            label = customLabel || `Note — ${new Date().toLocaleDateString()}`;
            sourceType = 'note';
            await limitAi(user.id);
        } else if (body.type === 'url') {
            const url = requireText(body.url, 'url', 2048);
            await limitAi(user.id);
            const page = await fetchPublicPage(url);
            const extracted = extractPage(page.text);
            content = extracted.content.slice(0, MAX_PAGE_TEXT);
            label = (extracted.title || page.url).slice(0, 200);
            sourceType = 'url';
        } else {
            throw new ApiError(400, 'type (text/url) and content/url required');
        }

        if (content.length < 20) throw new ApiError(400, 'Content too short to embed');

        const chunksStored = await storeMemory({
            userId: user.id,
            projectId: project.id,
            content,
            sourceType,
            sourceLabel: label,
            importanceScore: 0.7,
        });

        // The memory is already stored, so a graph failure is reported without failing the request.
        const conceptsAdded = await extractAndStoreConcepts(content, project.id, user.id).catch(error => {
            console.error('[memory POST] concepts', error);
            return 'failed' as const;
        });

        return NextResponse.json({ success: true, chunksStored, conceptsAdded, label, sourceType });
    } catch (error) {
        return errorResponse(error, 'memory POST', 'Failed to add memory');
    }
}

// GET: list a project's memories, or search them by meaning with ?query=
export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const { searchParams } = new URL(req.url);
        const project = await requireProject(user.id, searchParams.get('projectId'));
        const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '20', 10) || 20, 1), 100);
        const query = searchParams.get('query')?.trim().slice(0, 500);

        if (query) {
            await limitMemoryPreview(user.id);
            const memories = await retrieveMemories(query, project.id, user.id, { limit, trackAccess: false });
            return NextResponse.json({ memories });
        }

        const supabase = createAdminSupabaseClient();
        const { data, error } = await supabase
            .from('memory_chunks')
            .select('id, content, source_type, source_label, importance_score, access_count, created_at')
            .eq('project_id', project.id)
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(limit);
        if (error) throw new Error(error.message);

        return NextResponse.json({ memories: data ?? [] });
    } catch (error) {
        return errorResponse(error, 'memory GET', 'Failed to load memories');
    }
}
