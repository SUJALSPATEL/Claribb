import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, isUuid, readJson, requireText } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { limitServerJoin } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

/** Join with an invite code, or by id when the server is public. */
export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req, { allowDemo: false });
        const body = await readJson(req);
        const admin = createAdminSupabaseClient();
        let lookup = admin.from('research_servers').select('*');

        if (body.server_id !== undefined) {
            if (!isUuid(body.server_id)) throw new ApiError(404, 'Server not found');
            lookup = lookup.eq('id', body.server_id).eq('is_public', true);
        } else {
            // Accept both "CLR-XXXXXX" and just "XXXXXX"
            const code = requireText(body.invite_code, 'invite_code', 40).toUpperCase();
            lookup = lookup.eq('invite_code', code.startsWith('CLR-') ? code : `CLR-${code}`);
        }

        await limitServerJoin(user.id);
        const { data: server, error } = await lookup.maybeSingle();
        if (error) throw new Error(error.message);
        if (!server) {
            throw new ApiError(404, 'Server not found. This code may be expired or invalid. Ask the server owner to share a fresh invite code.');
        }

        const { error: joinError } = await admin
            .from('server_members')
            .insert({ server_id: server.id, user_id: user.id, role: 'member' });
        // 23505: the (server, user) pair already exists
        if (joinError?.code === '23505') return NextResponse.json({ server, already_member: true });
        if (joinError) throw new Error(joinError.message);

        return NextResponse.json({ server, joined: true });
    } catch (error) {
        return errorResponse(error, 'servers/join', 'Failed to join the server');
    }
}
