import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, isUuid, readJson, requireText } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { limitServerJoin } from '@/lib/security/rate-limit';
import { generateInviteCode, PUBLIC_SERVER_FIELDS, requireMembership } from '@/lib/servers/access';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

const optionalText = (value: unknown, maxLength: number, fallback: string) =>
    typeof value === 'string' && value ? value.slice(0, maxLength) : fallback;

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const { searchParams } = new URL(req.url);
        const membersOf = searchParams.get('members');
        const code = searchParams.get('code');
        const admin = createAdminSupabaseClient();

        // Members of one server
        if (membersOf) {
            await requireMembership(membersOf, user.id);
            const { data: members, error } = await admin
                .from('server_members')
                .select('user_id, role, joined_at')
                .eq('server_id', membersOf)
                .order('joined_at', { ascending: true });
            if (error) throw new Error(error.message);

            const { data: profiles, error: profileError } = await admin
                .from('user_profiles')
                .select('id, full_name')
                .in('id', (members ?? []).map(m => m.user_id));
            if (profileError) throw new Error(profileError.message);

            const names = new Map((profiles ?? []).map(p => [p.id, p.full_name]));
            return NextResponse.json({
                members: (members ?? []).map(m => ({ ...m, name: names.get(m.user_id) || 'Researcher' })),
            });
        }

        // Preview of the server an invite code belongs to
        if (code) {
            await limitServerJoin(user.id);
            const { data, error } = await admin
                .from('research_servers')
                .select(PUBLIC_SERVER_FIELDS)
                .eq('invite_code', code.trim().toUpperCase())
                .maybeSingle();
            if (error) throw new Error(error.message);
            return NextResponse.json({ server: data });
        }

        // The caller's own servers. Members may invite others, so this includes the code.
        if (searchParams.get('mine') === 'true') {
            const { data, error } = await admin
                .from('server_members')
                .select('role, research_servers(*)')
                .eq('user_id', user.id)
                .order('joined_at', { ascending: false });
            if (error) throw new Error(error.message);
            return NextResponse.json({
                servers: (data ?? []).map(row => ({
                    ...(row.research_servers as unknown as Record<string, unknown>),
                    my_role: row.role,
                })),
            });
        }

        // Public directory, without invite codes: joining works by server id
        if (searchParams.get('public') === 'true') {
            let query = admin
                .from('research_servers')
                .select(PUBLIC_SERVER_FIELDS)
                .eq('is_public', true)
                .order('members_count', { ascending: false })
                .limit(20);
            const search = searchParams.get('q')?.trim().slice(0, 100);
            if (search) query = query.ilike('name', `%${search.replace(/[\\%_]/g, '\\$&')}%`);
            const { data, error } = await query;
            if (error) throw new Error(error.message);
            return NextResponse.json({ servers: data ?? [] });
        }

        return NextResponse.json({ servers: [] });
    } catch (error) {
        return errorResponse(error, 'servers GET', 'Failed to load servers');
    }
}

export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req, { allowDemo: false });
        const body = await readJson(req);
        const name = requireText(body.name, 'Server name', 100);
        const admin = createAdminSupabaseClient();

        const { data: server, error } = await admin
            .from('research_servers')
            .insert({
                name,
                description: optionalText(body.description, 1000, ''),
                icon: optionalText(body.icon, 16, '🔬'),
                owner_id: user.id,
                invite_code: generateInviteCode(),
                is_public: body.is_public === true,
                members_count: 0, // the membership trigger raises this to 1
            })
            .select()
            .single();
        if (error) throw new Error(error.message);

        const { error: memberError } = await admin
            .from('server_members')
            .insert({ server_id: server.id, user_id: user.id, role: 'owner' });
        if (memberError) throw new Error(memberError.message);

        return NextResponse.json({ server: { ...server, my_role: 'owner' } });
    } catch (error) {
        return errorResponse(error, 'servers POST', 'Failed to create server');
    }
}

// PATCH: change a server's visibility (owner only)
export async function PATCH(req: NextRequest) {
    try {
        const user = await requireUser(req, { allowDemo: false });
        const id = new URL(req.url).searchParams.get('id');
        if (!id) throw new ApiError(400, 'id required');
        if (!isUuid(id)) throw new ApiError(404, 'Server not found');
        const { is_public } = await readJson(req);
        if (typeof is_public !== 'boolean') throw new ApiError(400, 'is_public (boolean) required');

        const admin = createAdminSupabaseClient();
        const { data: existing, error: lookupError } = await admin
            .from('research_servers')
            .select('owner_id, is_public')
            .eq('id', id)
            .maybeSingle();
        if (lookupError) throw new Error(lookupError.message);
        // A private server is not acknowledged to anyone but its members
        if (!existing || (existing.owner_id !== user.id && !existing.is_public)) throw new ApiError(404, 'Server not found');
        if (existing.owner_id !== user.id) throw new ApiError(403, 'Only the owner can change visibility');

        // Going private replaces the invite code in the same statement, so codes that
        // circulated while the server was public stop working at that moment.
        const { data: server, error } = await admin
            .from('research_servers')
            .update({
                is_public,
                updated_at: new Date().toISOString(),
                ...(is_public ? {} : { invite_code: generateInviteCode() }),
            })
            .eq('id', id)
            .eq('owner_id', user.id)
            .select()
            .single();
        if (error) throw new Error(error.message);
        return NextResponse.json({ server });
    } catch (error) {
        return errorResponse(error, 'servers PATCH', 'Failed to update server');
    }
}
