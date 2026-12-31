/**
 * Makes an existing account safe to use as the shared demo account:
 *
 *     npm run demo:rotate -- <email>
 *
 * - replaces its password with a random one that is not shown or stored anywhere
 * - marks it with app_metadata.is_demo, which the API uses to restrict it
 *
 * Then set DEMO_USER_ID to the printed id. Visitors sign in through /api/demo-login, which
 * needs no password. Access tokens issued earlier stay valid until they expire (an hour by
 * default); to end existing sessions as well, delete the user's sessions in Supabase.
 */
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const email = process.argv[2]?.toLowerCase();
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;

async function main() {
    if (!email) throw new Error('Usage: npm run demo:rotate -- <email>');
    if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    const { auth } = createClient(url, key, { auth: { persistSession: false } });

    let user;
    for (let page = 1; !user; page++) {
        const { data, error } = await auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw error;
        user = data.users.find(candidate => candidate.email?.toLowerCase() === email);
        if (data.users.length < 200) break;
    }
    if (!user) throw new Error('No account with that email exists. Nothing was changed.');

    const { error } = await auth.admin.updateUserById(user.id, {
        password: randomBytes(32).toString('base64url'),
        app_metadata: { ...user.app_metadata, is_demo: true },
    });
    if (error) throw error;
    console.log(`Password replaced and account marked as demo.\nDEMO_USER_ID=${user.id}`);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
