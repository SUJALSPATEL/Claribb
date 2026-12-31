import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, readJson, requireText } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { requireMembership } from '@/lib/servers/access';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(req: NextRequest, { params }: { params: Promise<{ serverId: string }> }) {
    try {
        const { serverId } = await params;
        const user = await requireUser(req, { allowDemo: false });
        await requireMembership(serverId, user.id);
        const question = requireText((await readJson(req)).question, 'question', 8000);
        await limitAi(user.id);

        // Names and history come from the database: a caller could put words in others' mouths
        const admin = createAdminSupabaseClient();
        const [server, recent] = await Promise.all([
            admin.from('research_servers').select('name').eq('id', serverId).single(),
            admin.from('server_messages').select('user_id, user_name, role, content').eq('server_id', serverId)
                .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(11),
        ]);
        const loadError = server.error ?? recent.error;
        if (loadError) throw new Error(loadError.message);

        // The question itself was usually just posted as a message
        const latest = recent.data?.[0];
        const alreadyPosted = latest?.role === 'user' && latest.user_id === user.id && latest.content === question;
        const recentHistory = (recent.data ?? []).slice(alreadyPosted ? 1 : 0).slice(0, 10).reverse().map(m => ({
            role: m.role === 'ai' ? 'assistant' as const : 'user' as const,
            content: m.role === 'ai' ? m.content : `${m.user_name}: ${m.content}`,
        }));

        const response = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are Claribb.AI, an AI research assistant inside a collaborative research server called "${server.data?.name}".

LANGUAGE RULE (most important): Always reply in the SAME language/style as the user's message.
- If the user writes in English → reply in English.
- If the user writes in Hinglish (Hindi + English mix) → reply in Hinglish.
- If the user writes in Hindi → reply in Hindi.
- Mirror their tone and formality level exactly.

BEHAVIOR:
- Be concise and insightful. Keep responses under 250 words unless deep analysis is needed.
- You are talking to a group of researchers collaborating together — be engaging and inclusive.
- No need to say "Great question" every time. Be natural.`,
                },
                ...recentHistory,
                { role: 'user', content: question },
            ],
            temperature: 0.7,
            max_tokens: 1000,
        });

        const content = response.choices[0].message.content?.trim();
        if (!content) throw new ApiError(502, 'The assistant returned an empty answer. Please try again.');

        // Attributed to the user who asked; the role marks it as the assistant's
        const { error } = await admin.from('server_messages').insert({
            server_id: serverId,
            user_id: user.id,
            user_name: 'Claribb.AI',
            role: 'ai',
            content,
        });
        if (error) throw new Error(error.message);

        return NextResponse.json({ content });
    } catch (error) {
        return errorResponse(error, 'server chat', 'The assistant could not answer');
    }
}
