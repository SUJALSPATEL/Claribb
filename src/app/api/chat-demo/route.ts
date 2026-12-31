import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, readJson, requireText } from '@/lib/api/errors';
import { openai } from '@/lib/openai';
import { limitDemoChat } from '@/lib/security/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 20;

/** Public on purpose: powers the landing page demo. One short, stateless answer per call. */
export async function POST(req: NextRequest) {
    try {
        const message = requireText((await readJson(req)).message, 'Message', 500);
        await limitDemoChat(req);

        const completion = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are CLARIBB, a multi-agent research intelligence system. You help researchers by answering questions concisely and insightfully. In the full product you have a persistent memory graph that remembers context across sessions; this landing page demo has no memory, so never claim to remember the visitor. Keep responses to 2-3 sentences max — sharp, useful, and research-focused.

CRITICAL LANGUAGE RULE: Detect and perfectly mirror the user's language style:
- If the user writes in Hinglish (Hindi words written in Roman/English script, mixed with English), respond in Hinglish the same way — casual, natural, Roman-script Hindi mixed with English. Example: "Haan bilkul, CLARIBB tumhara research yaad rakhta hai across sessions."
- If the user writes in pure Hindi (Devanagari script), respond in pure Hindi.
- If the user writes in English, respond in English.
- Never switch styles unless the user does. Match their exact vibe and mix ratio.`,
                },
                { role: 'user', content: message },
            ],
            max_tokens: 400,
            temperature: 0.7,
        });

        const response = completion.choices[0]?.message?.content?.trim();
        if (!response) throw new ApiError(502, 'No response generated. Please try again.');
        return NextResponse.json({ response });
    } catch (error) {
        return errorResponse(error, 'chat-demo', 'Failed to get response');
    }
}
