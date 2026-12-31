import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, readJson, requireText } from '@/lib/api/errors';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { searchByEmbedding } from '@/lib/memory/store';
import { SIMILARITY } from '@/lib/memory/thresholds';
import { embedQuery, openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const query = requireText(body.query, 'query', 2000);
        const project = await requireProject(user.id, body.projectId);
        const admin = createAdminSupabaseClient();

        // 1. Get all OTHER projects for this user
        const { data: otherProjects, error: projectsError } = await admin
            .from('projects')
            .select('id, name')
            .eq('user_id', user.id)
            .neq('id', project.id);
        if (projectsError) throw new Error(projectsError.message);

        if (!otherProjects || otherProjects.length === 0) {
            return NextResponse.json({ insights: [], message: 'No other projects to search across yet.' });
        }

        await limitAi(user.id);

        // 2. Search the other projects' memories with one embedded query
        const queryEmbedding = await embedQuery(query);
        const searched = otherProjects.slice(0, 5);
        const crossProjectMemories = (await Promise.all(searched.map(async other => {
            const matches = await searchByEmbedding(queryEmbedding, other.id, user.id, { threshold: SIMILARITY.relevant, limit: 3 });
            return matches.map(m => ({ project_name: other.name, content: m.content, similarity: m.similarity ?? 0 }));
        }))).flat();

        if (crossProjectMemories.length === 0) {
            return NextResponse.json({ insights: [], message: 'No cross-project connections found yet.' });
        }

        // 3. Use LLM to synthesize surprising connections
        const memorySummary = crossProjectMemories
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 6)
            .map(m => `[From "${m.project_name}"]: ${m.content.slice(0, 250)}`)
            .join('\n\n');

        const response = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are a serendipity engine. You identify non-obvious, intellectually surprising connections between research from DIFFERENT projects. 
                    
Your goal: surface insight that the researcher would NEVER have found by staying within their current project. Focus on connections that are surprising, useful, and potentially paradigm-shifting.

Return JSON ONLY:
{
  "insights": [
    {
      "from_project": "Project name",
      "connection": "The surprising connection (2-3 sentences)",
      "why_it_matters": "Why this changes the current research",
      "strength": 0.85,
      "type": "analogy|evidence|contradiction|method|framework"
    }
  ],
  "meta_insight": "The big-picture pattern across all these cross-project connections"
}`
                },
                {
                    role: 'user',
                    content: `Current research query: "${query}"\n\nRelated memories from OTHER projects:\n${memorySummary}\n\nFind the most surprising and useful connections.`
                }
            ],
            response_format: { type: 'json_object' },
            temperature: 0.7,
            max_tokens: 600,
        });

        const result = JSON.parse(response.choices[0].message.content || '{}');
        return NextResponse.json({
            insights: result.insights || [],
            metaInsight: result.meta_insight || '',
            projectsSearched: searched.length,
            memoriesFound: crossProjectMemories.length,
        });

    } catch (error) {
        return errorResponse(error, 'serendipity', 'Failed to find cross-project insights');
    }
}
