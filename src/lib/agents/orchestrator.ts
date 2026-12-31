import { openai } from '@/lib/openai';
import { retrieveMemories } from '@/lib/memory/store';
import { SIMILARITY } from '@/lib/memory/thresholds';
import { searchDuckDuckGo } from '@/lib/search/duckduckgo';
import type {
    RecallOutput,
    ExplorerOutput,
    CritiqueOutput,
    ConnectorOutput,
    ConflictOutput,
    AgentOutputs,
    MemoryChunk,
} from '@/types';

interface OrchestratorInput {
    query: string;
    projectId: string;
    userId: string;
    sessionSummary?: string;
    openQuestions?: string[];
    critiqueMode?: boolean;
    onStatus?: (event: { step: string; message: string; detail?: string }) => void;
}

interface OrchestratorResult {
    agentOutputs: AgentOutputs;
    contextBundle: string;
    memoriesUsed: MemoryChunk[];
    memoryConfidence: number;
}

// ============================================================
// RECALL AGENT — searches user's memory graph
// ============================================================
async function runRecallAgent(
    query: string,
    projectId: string,
    userId: string
): Promise<RecallOutput> {
    const memories = await retrieveMemories(query, projectId, userId);
    const confidence =
        memories.length > 0
            ? memories.reduce((sum, m) => sum + (m.similarity ?? 0), 0) / memories.length
            : 0;

    return {
        memories,
        confidence,
        used_count: memories.length,
    };
}

// ============================================================
// EXPLORER AGENT — real web search (DuckDuckGo, no key needed)
// Falls back to Tavily if TAVILY_API_KEY is set
// ============================================================
async function exploreWithDuckDuckGo(query: string): Promise<ExplorerOutput> {
    const sources = await searchDuckDuckGo(query, 4);
    if (sources.length === 0) return { triggered: false, sources: [], summary: '' };

    const summaryText = sources.map(s => `${s.title}: ${s.snippet}`).join('\n');
    let summary = summaryText.slice(0, 400);
    try {
        const summaryRes = await openai.chat.completions.create({
            messages: [{
                role: 'user',
                content: `Based on these web search results for "${query}", write a 2-sentence synthesis:\n${summaryText.slice(0, 800)}`,
            }],
            max_tokens: 400,
            temperature: 0.5,
        });
        summary = summaryRes.choices[0]?.message?.content || summary;
    } catch (error) {
        console.warn('[explorer] summary failed, using raw snippets:', error);
    }
    return { triggered: true, sources, summary };
}

async function runExplorerAgent(
    query: string,
    confidence: number
): Promise<ExplorerOutput> {
    // Only trigger if memory confidence is insufficient
    if (confidence > SIMILARITY.strong) {
        return { triggered: false, sources: [], summary: '' };
    }

    // Prefer Tavily if key is set (more structured results)
    if (process.env.TAVILY_API_KEY) {
        try {
            const res = await fetch('https://api.tavily.com/search', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    api_key: process.env.TAVILY_API_KEY,
                    query,
                    search_depth: 'basic',
                    max_results: 4,
                    include_answer: true,
                }),
                signal: AbortSignal.timeout(8000),
            });

            if (res.ok) {
                const data = await res.json();
                const sources = (data.results || []).slice(0, 4).map((r: { title: string; url: string; content: string }) => ({
                    title: r.title,
                    url: r.url,
                    snippet: r.content?.slice(0, 250) || '',
                }));
                return {
                    triggered: true,
                    sources,
                    summary: data.answer || '',
                };
            }
            console.warn(`[explorer] Tavily answered with status ${res.status}, using DuckDuckGo`);
        } catch (error) {
            console.warn('[explorer] Tavily failed, using DuckDuckGo:', error);
        }
    }

    // Fall back to DuckDuckGo (no API key required)
    return exploreWithDuckDuckGo(query);
}

// ============================================================
// CRITIQUE AGENT — finds weaknesses and counterarguments
// ============================================================
async function runCritiqueAgent(
    query: string,
    memories: MemoryChunk[]
): Promise<CritiqueOutput> {
    const memoryContext = memories
        .slice(0, 4)
        .map(m => m.content)
        .join('\n\n');

    const response = await openai.chat.completions.create({
        messages: [
            {
                role: 'system',
                content: `You are a critical research analyst. Based on the query and available research context, identify intellectual weaknesses, missing perspectives, and important counterarguments. Be concise and specific. Return JSON only.`,
            },
            {
                role: 'user',
                content: `Research query: "${query}"\n\nAvailable context:\n${memoryContext || 'No prior research available.'}\n\nReturn JSON: {"counterarguments": ["...", "..."], "assumptions": ["...", "..."], "gaps": ["...", "..."]}`,
            },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.7,
        max_tokens: 500,
    });

    try {
        const parsed = JSON.parse(response.choices[0].message.content || '{}');
        return {
            counterarguments: parsed.counterarguments || [],
            assumptions: parsed.assumptions || [],
            gaps: parsed.gaps || [],
        };
    } catch {
        return { counterarguments: [], assumptions: [], gaps: [] };
    }
}

// ============================================================
// CONNECTOR AGENT — finds non-obvious cross-topic connections
// ============================================================
async function runConnectorAgent(
    query: string,
    memories: MemoryChunk[],
    sessionSummary?: string
): Promise<ConnectorOutput> {
    if (memories.length < 2) {
        return { connections: [] };
    }

    const memoryLabels = memories
        .map(m => `[${m.source_label}]: ${m.content.slice(0, 150)}`)
        .join('\n');

    const response = await openai.chat.completions.create({
        messages: [
            {
                role: 'system',
                content: `You are a research synthesis expert. Identify non-obvious intellectual connections between research memory fragments. Focus on surprising, insight-generating links — not obvious ones. Return JSON only.`,
            },
            {
                role: 'user',
                content: `Query: "${query}"\n\nMemory fragments:\n${memoryLabels}\n\n${sessionSummary ? `Prior session context: ${sessionSummary}` : ''}\n\nReturn JSON: {"connections": [{"from": "source1", "to": "source2", "description": "...", "strength": 0.8}]}`,
            },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.6,
        max_tokens: 400,
    });

    try {
        const parsed = JSON.parse(response.choices[0].message.content || '{}');
        return { connections: parsed.connections || [] };
    } catch {
        return { connections: [] };
    }
}

// ============================================================
// CONFLICT DETECTOR — finds contradictory memories
// Only fires when ≥3 high-confidence memories are retrieved
// ============================================================
async function runConflictDetector(
    query: string,
    memories: MemoryChunk[]
): Promise<ConflictOutput> {
    const relevant = memories.filter(m => (m.similarity ?? 0) > SIMILARITY.sameTopic);
    if (relevant.length < 3) return { detected: false, conflicts: [] };

    const memoryList = relevant.slice(0, 6).map((m, i) =>
        `[Memory ${i + 1}] Source: "${m.source_label}"\n${m.content.slice(0, 200)}`
    ).join('\n\n');

    try {
        const res = await openai.chat.completions.create({
            messages: [
                {
                    role: 'system',
                    content: `You are a research integrity analyst. Detect genuine contradictions between research memory fragments. Only flag real factual or logical contradictions — not different perspectives. Return JSON only.`,
                },
                {
                    role: 'user',
                    content: `Research query: "${query}"\n\nMemory fragments:\n${memoryList}\n\nIdentify any genuine contradictions. Be strict — only flag real conflicts.\n\nReturn JSON: {"conflicts": [{"memory_a": "[Memory 1]", "memory_b": "[Memory 3]", "source_a": "source label", "source_b": "source label", "conflict_description": "Memory 1 claims X while Memory 3 states Y", "severity": "high|medium|low"}]}\n\nIf no real conflicts, return {"conflicts": []}`,
                },
            ],
            response_format: { type: 'json_object' },
            max_tokens: 400,
            temperature: 0.3,
        });

        const parsed = JSON.parse(res.choices[0].message.content || '{}');
        const conflicts = (parsed.conflicts || []).slice(0, 3);
        return { detected: conflicts.length > 0, conflicts };
    } catch {
        return { detected: false, conflicts: [] };
    }
}

// ============================================================
// MAIN ORCHESTRATOR — runs all agents and synthesizes
// ============================================================
export async function orchestrate(input: OrchestratorInput): Promise<OrchestratorResult> {
    const {
        query,
        projectId,
        userId,
        sessionSummary,
        openQuestions,
        critiqueMode = false,
        onStatus,
    } = input;

    const emit = (step: string, message: string, detail?: string) => {
        onStatus?.({ step, message, detail });
    };

    // Recall enriches the response, but it must not prevent a general-knowledge answer.
    emit('embedding', '🧠 Embedding query into semantic space...');
    let recallResult: RecallOutput;
    let recallFailed = false;
    try {
        recallResult = await runRecallAgent(query, projectId, userId);
    } catch (error) {
        console.error('Recall agent error:', error);
        recallResult = { memories: [], confidence: 0, used_count: 0 };
        recallFailed = true;
    }

    if (recallFailed) {
        emit('recall', '⚠️ Memory search is unavailable — answering without it');
    } else if (recallResult.memories.length > 0) {
        emit('recall', `🔍 Retrieved ${recallResult.memories.length} memories`, `Avg confidence: ${Math.round(recallResult.confidence * 100)}%`);
    } else {
        emit('recall', '🔍 No relevant memories — building fresh context');
    }

    // Run Explorer, Critique, Connector, and Conflict Detector in parallel
    emit('parallel', '⚡ Running agents in parallel...');

    const [explorerResult, critiqueResult, connectorResult, conflictResult] = await Promise.all([
        runExplorerAgent(query, recallResult.confidence).catch(error => {
            console.error('Explorer agent error:', error);
            return { triggered: false, sources: [], summary: '' };
        }).then(r => {
            if (r.triggered) emit('explorer', `🌐 Web search triggered`, `Found ${r.sources.length} sources`);
            else if (recallResult.confidence > SIMILARITY.strong) emit('explorer', `✅ Memory confidence high — skipping web search`);
            else emit('explorer', `🌐 Web search found nothing useful`);
            return r;
        }),
        critiqueMode ? runCritiqueAgent(query, recallResult.memories).catch(error => {
            console.error('Critique agent error:', error);
            return { counterarguments: [], assumptions: [], gaps: [] };
        }).then(r => {
            emit('critique', `🛡️ Critique agent found ${r.counterarguments.length} counterarguments`);
            return r;
        }) : Promise.resolve({ counterarguments: [], assumptions: [], gaps: [] }),
        runConnectorAgent(query, recallResult.memories, sessionSummary).catch(error => {
            console.error('Connector agent error:', error);
            return { connections: [] };
        }).then(r => {
            if (r.connections.length > 0) emit('connector', `🔗 Found ${r.connections.length} cross-topic connections`);
            return r;
        }),
        runConflictDetector(query, recallResult.memories).catch(error => {
            console.error('Conflict detector error:', error);
            return { detected: false, conflicts: [] };
        }).then(r => {
            if (r.detected) emit('conflict', `⚠️ Conflict detected in your research memory!`, `${r.conflicts.length} contradiction(s) found`);
            return r;
        }),
    ]);

    emit('synthesize', '✍️ Synthesizing final response...');

    const agentOutputs: AgentOutputs = {
        recall: recallResult,
        explorer: explorerResult,
        critique: critiqueResult,
        connector: connectorResult,
        conflicts: conflictResult,
    };

    // Build context bundle for final synthesis
    const contextParts: string[] = [];

    // Add memory context
    if (recallResult.memories.length > 0) {
        contextParts.push('=== RESEARCH MEMORY (from your knowledge graph) ===');
        recallResult.memories.forEach((m, i) => {
            contextParts.push(
                `[Memory ${i + 1}] Source: ${m.source_label} | Relevance: ${((m.similarity ?? 0) * 100).toFixed(0)}%\n${m.content}`
            );
        });
    }

    // Add web search if triggered — label as [Web N] not Memory
    if (explorerResult.triggered && explorerResult.summary) {
        contextParts.push('\n=== WEB SEARCH RESULTS (fetched because memory gap was detected) ===');
        contextParts.push(explorerResult.summary);
        explorerResult.sources.forEach((s: { title: string; snippet: string; url: string }, i: number) => {
            contextParts.push(`[Web ${i + 1}] ${s.title} — ${s.snippet}`);
        });
    }

    // Add session continuity
    if (sessionSummary) {
        contextParts.push('\n=== LAST SESSION SUMMARY ===');
        contextParts.push(sessionSummary);
    }

    if (openQuestions && openQuestions.length > 0) {
        contextParts.push('\n=== OPEN RESEARCH QUESTIONS ===');
        contextParts.push(openQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n'));
    }

    // Add connector insights
    if (connectorResult.connections.length > 0) {
        contextParts.push('\n=== CROSS-TOPIC CONNECTIONS DETECTED ===');
        connectorResult.connections.forEach((c: { from: string; to: string; description: string }) => {
            contextParts.push(`• "${c.from}" ↔ "${c.to}": ${c.description}`);
        });
    }

    return {
        agentOutputs,
        contextBundle: contextParts.join('\n\n'),
        memoriesUsed: recallResult.memories,
        memoryConfidence: recallResult.confidence,
    };
}

// Build the final synthesis prompt
export function buildSystemPrompt(contextBundle: string, researchDomain = ''): string {
    return `You are CLARIBB, a multi-agent AI research intelligence system. You have access to the user's personal research memory, retrieved based on their query.${researchDomain ? `\n\nThe user's research field is: ${researchDomain.slice(0, 200)}. Pitch terminology and examples accordingly.` : ''}

CORE RULES:
- Ground your responses in the retrieved memory first when relevant
- When citing from research memory, use [Memory N] references
- When citing from web search results, use [Web N] references — these are NOT memories, they are live web results fetched to fill gaps
- If neither memory nor web results are relevant, answer from general knowledge and be honest about it
- Be intellectually rigorous — deep, analytical responses, not surface summaries
- When you notice connections between ideas, highlight them

CRITICAL — LANGUAGE RULES (read carefully, no exceptions):
- If the user's message is written in ENGLISH only → reply in ENGLISH only. No Hindi, no Hinglish.
- If the user's message contains clear Hindi/Hinglish words in Roman script (e.g. "bhai", "kya", "hai", "nahi", "karo", "batao", "chahiye", "kyun", "kaise") → reply in Hinglish (casual Roman-script Hindi mixed with English)
- Do NOT guess language from the user's name or project name — only from the actual words in their message
- English question = English answer. Always. No exceptions.

${contextBundle ? `RETRIEVED CONTEXT:\n${contextBundle}` : 'No memory context yet — answer from general knowledge and encourage the user to add research sources.'}

Respond in a structured, intelligent manner. Use markdown for formatting when helpful.`;
}
