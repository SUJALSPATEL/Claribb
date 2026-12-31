import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, readJson } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient } from '@/lib/supabase/server';
import type { ResearchDigest } from '@/types';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, (await readJson(req)).projectId);
        const projectId = project.id;
        const supabase = createAdminSupabaseClient();

        // Get recent sessions (if available)
        const { data: sessions } = await supabase
            .from('sessions')
            .select('summary, open_questions, title, created_at')
            .eq('project_id', projectId)
            .eq('user_id', user.id)
            .not('ended_at', 'is', null)
            .order('created_at', { ascending: false })
            .limit(5);

        // Get memory chunks as fallback / supplement
        const { data: memories } = await supabase
            .from('memory_chunks')
            .select('content, source_type, source_label, created_at')
            .eq('project_id', projectId)
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(20);

        // Get concept clusters for gap analysis
        const { data: concepts } = await supabase
            .from('concepts')
            .select('label, weight, cluster')
            .eq('project_id', projectId)
            .eq('user_id', user.id)
            .order('weight', { ascending: false })
            .limit(30);

        // Build context from whatever is available
        const sessionSummaries = (sessions || []).map(s => s.summary).filter(Boolean).join('\n');
        const memorySnippets = (memories || []).slice(0, 8).map(m => m.content.slice(0, 300)).join('\n---\n');
        const conceptList = (concepts || []).map(c => `${c.label} (weight: ${c.weight})`).join(', ');
        const allOpenQuestions = (sessions || []).flatMap(s => s.open_questions || []);

        // Build rich context
        const contextParts: string[] = [];
        contextParts.push(`Project: ${project.name}${project.description ? ` - ${project.description}` : ''}`);
        if (sessionSummaries) contextParts.push(`Session summaries:\n${sessionSummaries}`);
        if (memorySnippets) contextParts.push(`Recent research notes:\n${memorySnippets}`);
        if (conceptList) contextParts.push(`Known concepts: ${conceptList}`);
        if (allOpenQuestions.length > 0) contextParts.push(`Open questions: ${allOpenQuestions.slice(0, 10).join(', ')}`);

        // If absolutely nothing is available, generate a starter digest
        if (contextParts.length <= 1) {
            return NextResponse.json({
                digest: {
                    id: null,
                    connections_found: [],
                    gaps_detected: ['Start a research conversation to generate more insights'],
                    suggested_questions: [
                        'What is the main research question for this project?',
                        'What sources or data would be most valuable to explore?',
                        'What is already known about this topic?',
                    ],
                    open_questions: [],
                    is_read: false,
                    created_at: new Date().toISOString(),
                },
            });
        }

        await limitAi(user.id);
        const response = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are a proactive research intelligence system. Analyze the user's research data and generate actionable insights. Return JSON only.`,
                },
                {
                    role: 'user',
                    content: `${contextParts.join('\n\n')}\n\nGenerate a research digest. Return JSON: {
  "connections_found": [{"concept_a": "...", "concept_b": "...", "description": "...", "similarity": 0.85}],
  "gaps_detected": ["underexplored area 1", "underexplored area 2"],
  "suggested_questions": ["...", "..."]
}`,
                },
            ],
            response_format: { type: 'json_object' },
            temperature: 0.6,
        });

        let parsed: {
            connections_found?: ResearchDigest['connections_found'];
            gaps_detected?: string[];
            suggested_questions?: string[];
        };
        try {
            parsed = JSON.parse(response.choices[0].message.content || '{}');
        } catch (parseError) {
            console.error('Digest JSON parse error:', parseError);
            return NextResponse.json({ error: 'Digest provider returned invalid JSON' }, { status: 502 });
        }

        // The digest is still worth showing if it could not be stored
        const { data: stored, error: storeError } = await supabase
            .from('research_digests')
            .insert({
                project_id: projectId,
                user_id: user.id,
                connections_found: parsed.connections_found || [],
                gaps_detected: parsed.gaps_detected || [],
                open_questions: allOpenQuestions.slice(0, 5),
            })
            .select('id')
            .single();
        if (storeError) console.error('[digest] not stored:', storeError.message);

        return NextResponse.json({
            digest: {
                id: stored?.id ?? null,
                connections_found: parsed.connections_found || [],
                gaps_detected: parsed.gaps_detected || [],
                suggested_questions: parsed.suggested_questions || [],
                open_questions: allOpenQuestions.slice(0, 5),
                is_read: false,
                created_at: new Date().toISOString(),
            },
        });

    } catch (error) {
        return errorResponse(error, 'digest POST', 'Failed to generate digest');
    }
}

export async function GET(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const project = await requireProject(user.id, new URL(req.url).searchParams.get('projectId'));
        const { data: digest, error } = await createAdminSupabaseClient()
            .from('research_digests')
            .select('*')
            .eq('project_id', project.id)
            .eq('user_id', user.id)
            .eq('is_read', false)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (error) throw new Error(error.message);
        return NextResponse.json({ digest });
    } catch (error) {
        return errorResponse(error, 'digest GET', 'Failed to load the digest');
    }
}
