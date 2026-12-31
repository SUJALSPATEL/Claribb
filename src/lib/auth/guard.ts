import type { User } from '@supabase/supabase-js';
import { ApiError, isUuid } from '@/lib/api/errors';
import { createAdminSupabaseClient, createServerSupabaseClient } from '@/lib/supabase/server';

/** The shared demo account is marked in app_metadata, which users cannot edit. */
export const isDemoUser = (user: User) => user.app_metadata?.is_demo === true;

/** Resolves the caller from the session cookie, or from a Bearer token when there is none. */
export async function requireUser(req: Request, { allowDemo = true } = {}): Promise<User> {
    const supabase = await createServerSupabaseClient();
    let { data: { user } } = await supabase.auth.getUser();

    const header = req.headers.get('authorization');
    if (!user && header?.startsWith('Bearer ')) {
        ({ data: { user } } = await createAdminSupabaseClient().auth.getUser(header.slice(7)));
    }

    if (!user) throw new ApiError(401, 'Unauthorized');
    if (!allowDemo && isDemoUser(user)) {
        throw new ApiError(403, 'This is not available in the demo. Create a free account to use it.');
    }
    return user;
}

export interface OwnedProject {
    id: string;
    name: string;
    description: string | null;
}

/**
 * Loads a project only if `userId` owns it. A project that belongs to someone else is
 * reported exactly like one that does not exist, so ids cannot be probed.
 */
export async function requireProject(userId: string, projectId: unknown): Promise<OwnedProject> {
    if (!projectId) throw new ApiError(400, 'projectId required');
    if (!isUuid(projectId)) throw new ApiError(404, 'Project not found');

    const { data, error } = await createAdminSupabaseClient()
        .from('projects')
        .select('id, name, description')
        .eq('id', projectId)
        .eq('user_id', userId)
        .maybeSingle();

    if (error) throw new Error(`Project lookup failed: ${error.message}`);
    if (!data) throw new ApiError(404, 'Project not found');
    return data as OwnedProject;
}
