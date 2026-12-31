import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, readJson } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { cleanDisplayName } from '@/lib/servers/access';
import { parsePreferences } from '@/lib/settings/preferences';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

async function loadProfile(userId: string) {
    const { data, error } = await createAdminSupabaseClient()
        .from('user_profiles')
        .select('full_name, research_domain, preferences')
        .eq('id', userId)
        .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
}

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const profile = await loadProfile(user.id);
        return NextResponse.json({
            email: user.email ?? '',
            fullName: profile?.full_name || user.user_metadata?.full_name || '',
            researchDomain: profile?.research_domain || user.user_metadata?.research_domain || '',
            preferences: parsePreferences(profile?.preferences),
        });
    } catch (error) {
        return errorResponse(error, 'settings GET', 'Failed to load settings');
    }
}

export async function PATCH(req: NextRequest) {
    try {
        const user = await requireUser(req, { allowDemo: false });
        const body = await readJson(req);
        if (typeof body.fullName !== 'string' || typeof body.researchDomain !== 'string') {
            throw new ApiError(400, 'fullName and researchDomain required');
        }
        const fullName = cleanDisplayName(body.fullName);
        if (body.fullName.trim() && !fullName) throw new ApiError(400, 'That name is not available');

        const stored = (await loadProfile(user.id))?.preferences ?? {};
        const preferences = parsePreferences(body.preferences);
        const researchDomain = body.researchDomain.trim().slice(0, 200);
        const admin = createAdminSupabaseClient();
        const { error } = await admin.from('user_profiles').upsert({
            id: user.id,
            full_name: fullName,
            research_domain: researchDomain,
            // Keep preferences this version does not know about
            preferences: { ...stored, ...preferences },
            updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
        if (error) throw new Error(error.message);

        // The sidebar reads the name from the auth user
        const { error: metadataError } = await admin.auth.admin.updateUserById(user.id, {
            user_metadata: { ...user.user_metadata, full_name: fullName, research_domain: researchDomain },
        });
        if (metadataError) throw metadataError;
        return NextResponse.json({ success: true, preferences });
    } catch (error) {
        return errorResponse(error, 'settings PATCH', 'Failed to save settings');
    }
}
