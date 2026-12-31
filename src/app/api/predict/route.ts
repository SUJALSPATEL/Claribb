import { NextRequest, NextResponse } from 'next/server';
import { errorResponse } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { storeMemory } from '@/lib/memory/store';
import { openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, req.nextUrl.searchParams.get('projectId'));
        const supabase = createAdminSupabaseClient();

        // Get sessions + recent memories to understand research pattern
        const [sessionsRes, memoriesRes] = await Promise.all([
            supabase
                .from('sessions')
                .select('id, title, summary, open_questions, resolved_questions, created_at')
                .eq('project_id', project.id)
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(5),
            supabase
                .from('memory_chunks')
                .select('content, source_label, created_at')
                .eq('project_id', project.id)
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(10),
        ]);

        const loadError = sessionsRes.error ?? memoriesRes.error;
        if (loadError) throw new Error(loadError.message);
        const sessions = sessionsRes.data || [];
        const memories = memoriesRes.data || [];

        if (sessions.length === 0) {
            return NextResponse.json({ predictions: [], message: 'Need at least 1 session to predict trajectory.' });
        }

        await limitAi(user.id);
        const context = [
            sessions.length > 0 ? `Recent sessions:\n${sessions.map(s => `- ${s.title || 'Session'}: ${s.summary?.slice(0, 150) || 'No summary'}`).join('\n')}` : '',
            memories.length > 0 ? `Recent research:\n${memories.slice(0, 5).map(m => `- ${m.content.slice(0, 120)}`).join('\n')}` : '',
        ].filter(Boolean).join('\n\n');

        const response = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are a research trajectory predictor. Based on a researcher's history, predict where their research is going.

You must predict:
1. Their NEXT 3-4 questions (very specific, not generic)
2. What CONCLUSIONS they'll likely reach
3. What ROADBLOCKS they'll hit
4. Their likely FINAL POSITION on this topic

Predictions should be specific enough to be VERIFIABLE later.

Return JSON ONLY:
{
  "next_questions": [
    { "question": "Specific question they'll ask", "confidence": 0.85, "reason": "Why I predict this" }
  ],
  "likely_conclusions": [
    { "conclusion": "A conclusion they'll reach", "confidence": 0.75, "timeline": "2-3 sessions" }
  ],
  "predicted_roadblocks": [
    { "roadblock": "Challenge they'll hit", "severity": "high|medium|low" }
  ],
  "final_position_prediction": "Where their research will land",
  "research_maturity": "early|developing|maturing|near-complete",
  "estimated_sessions_to_completion": 4,
  "trajectory_type": "converging|diverging|stuck|accelerating"
}`
                },
                {
                    role: 'user',
                    content: `Predict the research trajectory based on:\n\n${context}`
                }
            ],
            response_format: { type: 'json_object' },
            temperature: 0.5,
            max_tokens: 700,
        });

        const result = JSON.parse(response.choices[0].message.content || '{}');

        // Remember the prediction so later sessions can recall it. The prediction itself is
        // still useful if that fails, so say so instead of failing the request.
        const questions = Array.isArray(result.next_questions) ? result.next_questions.map((q: { question: string }) => q.question) : [];
        const saved = await storeMemory({
            userId: user.id,
            projectId: project.id,
            content: `[CLARIBB PREDICTION] ${result.final_position_prediction || ''} Next questions: ${questions.join('; ')}`,
            sourceType: 'note',
            sourceLabel: `CLARIBB Prediction — ${new Date().toLocaleDateString()}`,
            importanceScore: 0.9,
            metadata: { type: 'prediction', predictions: result },
        }).then(() => true, error => {
            console.error('[predict] not saved', error);
            return false;
        });

        return NextResponse.json({ ...result, sessionCount: sessions.length, saved });
    } catch (error) {
        return errorResponse(error, 'predict', 'Failed to predict trajectory');
    }
}
