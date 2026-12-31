import { randomInt } from 'node:crypto';
import type { User } from '@supabase/supabase-js';
import { ApiError, isUuid } from '@/lib/api/errors';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

/** Everything about a server except its invite code. */
export const PUBLIC_SERVER_FIELDS = 'id, name, description, icon, owner_id, is_public, members_count, created_at, updated_at';

// Without 0/O and 1/I/L, which are easily misread when a code is typed in.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const generateInviteCode = () =>
    `CLR-${Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')}`;

export async function requireMembership(serverId: string, userId: string): Promise<{ role: string }> {
    const denied = new ApiError(403, 'Not a member of this server');
    if (!isUuid(serverId)) throw denied;
    const { data, error } = await createAdminSupabaseClient()
        .from('server_members')
        .select('role')
        .eq('server_id', serverId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) throw new Error(`Membership lookup failed: ${error.message}`);
    if (!data) throw denied;
    return data;
}

/** Name shown next to a user's messages: their profile name, never one sent with a request. */
export async function getDisplayName(user: User): Promise<string> {
    const { data, error } = await createAdminSupabaseClient()
        .from('user_profiles')
        .select('full_name')
        .eq('id', user.id)
        .maybeSingle();
    if (error) throw new Error(`Profile lookup failed: ${error.message}`);
    return cleanDisplayName(data?.full_name)
        || cleanDisplayName(user.user_metadata?.full_name)
        || cleanDisplayName(user.email?.split('@')[0])
        || 'Researcher';
}

/** Strips control and invisible characters (keeping the joiners Hindi needs), and refuses names that pose as the assistant. */
export function cleanDisplayName(value: unknown): string {
    if (typeof value !== 'string') return '';
    const name = value.replace(/(?![\u200c\u200d])[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return /claribb/i.test(name) ? '' : name;
}
