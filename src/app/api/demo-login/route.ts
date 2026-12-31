import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse } from '@/lib/api/errors';
import { limitDemoLogin } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient, createServerSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';

/**
 * Signs the visitor in to the shared demo account. Off unless DEMO_LOGIN_ENABLED=true and
 * DEMO_USER_ID names an account prepared by `npm run demo:rotate`, which marks it as a demo
 * account (limiting what it may do, see requireUser) and gives it an unknown password.
 *
 * The session is set as a cookie; no token or credential appears in the response.
 */
export async function POST(req: NextRequest) {
    try {
        const demoUserId = process.env.DEMO_USER_ID;
        if (process.env.DEMO_LOGIN_ENABLED !== 'true' || !demoUserId) throw new ApiError(404, 'Not found');
        await limitDemoLogin(req);

        const admin = createAdminSupabaseClient();
        const { data: { user }, error } = await admin.auth.admin.getUserById(demoUserId);
        if (error || !user?.email) throw new Error(`Demo user lookup failed: ${error?.message ?? 'not found'}`);
        // Never mint a session for a regular account, whatever the configuration says.
        if (user.app_metadata?.is_demo !== true) throw new Error('DEMO_USER_ID is not marked as a demo account');

        const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email: user.email });
        if (linkError) throw linkError;

        const supabase = await createServerSupabaseClient();
        const { error: verifyError } = await supabase.auth.verifyOtp({
            type: link.properties.verification_type as 'magiclink',
            token_hash: link.properties.hashed_token,
        });
        if (verifyError) throw verifyError;

        return NextResponse.json({ success: true, redirectTo: '/dashboard' });
    } catch (error) {
        return errorResponse(error, 'demo-login', 'The demo is unavailable right now');
    }
}
