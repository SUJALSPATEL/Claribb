import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, isUuid, readJson, requireText } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { limitServerMessages } from '@/lib/security/rate-limit';
import { getDisplayName, requireMembership } from '@/lib/servers/access';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';

const MAX_PAGE = 100;

/** Points at the oldest message of a page. The id breaks ties between equal timestamps. */
function parseCursor(value: string): { createdAt: string; id: string } {
    const separator = value.lastIndexOf('_');
    const createdAt = value.slice(0, separator);
    const id = value.slice(separator + 1);
    // Both parts go into a filter expression, so accept nothing but a timestamp and a UUID
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(createdAt) || !isUuid(id)) {
        throw new ApiError(400, 'Invalid cursor');
    }
    return { createdAt, id };
}

/**
 * GET /api/servers/[serverId]/messages?limit=100&before=<cursor>
 * Returns the newest messages, or the newest ones older than `before`, in chronological
 * order. `nextCursor` is null once the start of the conversation is reached.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ serverId: string }> }) {
    try {
        const { serverId } = await params;
        const user = await requireUser(req);
        await requireMembership(serverId, user.id);

        const { searchParams } = new URL(req.url);
        const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '', 10) || MAX_PAGE, 1), MAX_PAGE);
        const before = searchParams.get('before');

        let query = createAdminSupabaseClient()
            .from('server_messages')
            .select('*')
            .eq('server_id', serverId);
        if (before) {
            const { createdAt, id } = parseCursor(before);
            query = query.or(`created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${id})`);
        }
        // One extra row shows whether there is another page
        const { data, error } = await query
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(limit + 1);
        if (error) throw new Error(error.message);

        const page = (data ?? []).slice(0, limit);
        const oldest = page.at(-1);
        return NextResponse.json({
            messages: page.reverse(),
            nextCursor: (data ?? []).length > limit && oldest ? `${oldest.created_at}_${oldest.id}` : null,
        });
    } catch (error) {
        return errorResponse(error, 'messages GET', 'Failed to load messages');
    }
}

/** POST /api/servers/[serverId]/messages — the author always comes from the session. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ serverId: string }> }) {
    try {
        const { serverId } = await params;
        const user = await requireUser(req, { allowDemo: false });
        await requireMembership(serverId, user.id);
        const content = requireText((await readJson(req)).content, 'content', 8000);
        await limitServerMessages(user.id);

        const { data: message, error } = await createAdminSupabaseClient()
            .from('server_messages')
            .insert({
                server_id: serverId,
                user_id: user.id,
                user_name: await getDisplayName(user),
                role: 'user',
                content,
            })
            .select()
            .single();
        if (error) throw new Error(error.message);
        return NextResponse.json({ message });
    } catch (error) {
        return errorResponse(error, 'messages POST', 'Failed to send the message');
    }
}
