import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse, readJson } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { deleteSession } from '@/lib/deletion';
import { storeMemory } from '@/lib/memory/store';
import { openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { loadMessages, parseMessages, requireSession, saveMessages } from '@/lib/sessions/persistence';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

// GET: list a project's sessions, or fetch one session with its messages
export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const { searchParams } = new URL(req.url);
        const sessionId = searchParams.get('sessionId');
        const project = await requireProject(user.id, searchParams.get('projectId'));

        if (sessionId) {
            const session = await requireSession({ userId: user.id, projectId: project.id, sessionId });
            return NextResponse.json({ session, messages: await loadMessages(session.id, user.id) });
        }

        const { data, error } = await createAdminSupabaseClient()
            .from('sessions')
            .select('*')
            .eq('project_id', project.id)
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(30);
        if (error) throw new Error(error.message);
        return NextResponse.json({ sessions: data ?? [] });
    } catch (error) {
        return errorResponse(error, 'sessions GET', 'Failed to load sessions');
    }
}

// POST: resume the project's open session with its messages, or start one
export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, (await readJson(req)).projectId);
        const supabase = createAdminSupabaseClient();

        const { data: open, error: openError } = await supabase
            .from('sessions')
            .select('*')
            .eq('project_id', project.id)
            .eq('user_id', user.id)
            .is('ended_at', null)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (openError) throw new Error(openError.message);
        if (open) return NextResponse.json({ session: open, messages: await loadMessages(open.id, user.id) });

        const { data: session, error } = await supabase
            .from('sessions')
            .insert({
                project_id: project.id,
                user_id: user.id,
                title: `Session — ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
            })
            .select()
            .single();
        if (error) throw new Error(error.message);
        return NextResponse.json({ session, messages: [] });
    } catch (error) {
        return errorResponse(error, 'sessions POST', 'Failed to open a session');
    }
}

// PUT: save messages that the chat request could not store itself
export async function PUT(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const project = await requireProject(user.id, body.projectId);
        const session = await requireSession({ userId: user.id, projectId: project.id, sessionId: body.sessionId });
        await saveMessages({ userId: user.id, projectId: project.id, sessionId: session.id }, parseMessages(body.messages));
        return NextResponse.json({ success: true });
    } catch (error) {
        return errorResponse(error, 'sessions PUT', 'Failed to save the conversation');
    }
}

interface Summary {
    title: string;
    summary: string;
    resolved: string[];
    openQuestions: string[];
    keyInsights: string[];
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

async function summarise(conversation: string): Promise<Summary> {
    const response = await openai.chat.completions.create({
        messages: [
            { role: 'system', content: 'Analyze this research conversation and generate a structured summary. Return JSON only.' },
            {
                role: 'user',
                content: `Research conversation:\n\n${conversation.slice(0, 6000)}\n\nReturn JSON: {
  "title": "brief session title (max 60 chars)",
  "summary": "2-3 sentence research summary",
  "resolved": ["what was answered/resolved"],
  "open_questions": ["what questions remain unanswered"],
  "key_insights": ["most important insights from this session"]
}`,
            },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.4,
    });

    let parsed: Record<string, unknown> | null = null;
    try {
        parsed = JSON.parse(response.choices[0].message.content || '');
    } catch { /* reported below */ }
    if (typeof parsed?.summary !== 'string' || !parsed.summary.trim()) {
        throw new ApiError(502, 'The session could not be summarised. Your conversation is saved, so please try again.');
    }
    return {
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 120) : 'Research Session',
        summary: parsed.summary,
        resolved: strings(parsed.resolved),
        openQuestions: strings(parsed.open_questions),
        keyInsights: strings(parsed.key_insights),
    };
}

/**
 * PATCH: end a session. Works from the messages already stored and never deletes any.
 * The session is marked as ended last, so a failure at any step leaves it open and the
 * request can simply be repeated.
 */
export async function PATCH(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const project = await requireProject(user.id, body.projectId);
        const session = await requireSession({ userId: user.id, projectId: project.id, sessionId: body.sessionId });

        if (session.ended_at) {
            return NextResponse.json({
                success: true, title: session.title, summary: session.summary,
                openQuestions: session.open_questions ?? [], resolved: session.resolved_questions ?? [],
            });
        }

        const messages = await loadMessages(session.id, user.id);
        if (messages.length === 0) throw new ApiError(400, 'There is nothing to summarise yet');

        await limitAi(user.id);
        const result = await summarise(messages.map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n'));

        await storeMemory({
            userId: user.id,
            projectId: project.id,
            content: `Session Summary: ${result.summary}\n\nKey Insights:\n${result.keyInsights.join('\n')}`,
            sourceType: 'session',
            sourceLabel: result.title,
            importanceScore: 0.8,
            dedupeKey: `session:${session.id}`,
        });

        const { error } = await createAdminSupabaseClient()
            .from('sessions')
            .update({
                title: result.title,
                summary: result.summary,
                open_questions: result.openQuestions,
                resolved_questions: result.resolved,
                message_count: messages.length,
                ended_at: new Date().toISOString(),
            })
            .eq('id', session.id)
            .eq('user_id', user.id);
        if (error) throw new Error(`Session update failed: ${error.message}`);

        return NextResponse.json({
            success: true, title: result.title, summary: result.summary,
            openQuestions: result.openQuestions, resolved: result.resolved,
        });
    } catch (error) {
        return errorResponse(error, 'sessions PATCH', 'Failed to end the session. Your conversation is still saved.');
    }
}

// DELETE: remove a session, its messages and the memories made from them
export async function DELETE(req: NextRequest) {
    try {
        // The demo account is shared: one visitor must not remove what others are using
        const user = await requireUser(req, { allowDemo: false });
        const { searchParams } = new URL(req.url);
        const project = await requireProject(user.id, searchParams.get('projectId'));
        const session = await requireSession({ userId: user.id, projectId: project.id, sessionId: searchParams.get('sessionId') });
        await deleteSession({ userId: user.id, projectId: project.id, sessionId: session.id });
        return NextResponse.json({ success: true });
    } catch (error) {
        return errorResponse(error, 'sessions DELETE', 'Failed to delete the session. Please try again.');
    }
}
