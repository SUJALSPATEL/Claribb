import { NextRequest } from 'next/server';
import { ApiError, errorResponse, isUuid, publicMessage, readJson, requireText } from '@/lib/api/errors';
import { orchestrate, buildSystemPrompt } from '@/lib/agents/orchestrator';
import { requireProject, requireUser } from '@/lib/auth/guard';
import { getProjectMetrics } from '@/lib/memory/metrics';
import { extractAndStoreConcepts, storeMemory } from '@/lib/memory/store';
import { openai } from '@/lib/openai';
import { limitAi } from '@/lib/security/rate-limit';
import { getPreviousSession, requireSession, saveMessages } from '@/lib/sessions/persistence';
import { getUserSettings } from '@/lib/settings/preferences';
import type { ChatPersistence } from '@/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_MESSAGE = 8000;
const HISTORY_TURNS = 8;

type Turn = { role: 'user' | 'assistant'; content: string };

/** Keeps only genuine conversation turns, so a request cannot smuggle in system prompts. */
function parseHistory(value: unknown): Turn[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((m): m is Turn => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
        .slice(-HISTORY_TURNS)
        .map(({ role, content }) => ({ role, content: content.slice(0, MAX_MESSAGE) }));
}

export async function POST(req: NextRequest) {
    try {
        const user = await requireUser(req);
        const body = await readJson(req);
        const message = requireText(body.message, 'message', MAX_MESSAGE);
        const project = await requireProject(user.id, body.projectId);
        const session = await requireSession({ userId: user.id, projectId: project.id, sessionId: body.sessionId });
        if (session.ended_at) throw new ApiError(409, 'This session has ended. Reload the page to start a new one.');
        const { userMessageId, assistantMessageId } = body;
        if (!isUuid(userMessageId) || !isUuid(assistantMessageId)) {
            throw new ApiError(400, 'userMessageId and assistantMessageId required');
        }

        await limitAi(user.id);
        const [{ preferences, researchDomain }, previous] = await Promise.all([
            getUserSettings(user.id),
            getPreviousSession(project.id, user.id),
        ]);

        const scope = { userId: user.id, projectId: project.id, sessionId: session.id };
        // Saved before any AI work: a failed or abandoned answer never loses the question.
        await saveMessages(scope, [{ id: userMessageId, role: 'user', content: message }]);

        const history = parseHistory(body.sessionHistory);
        const encoder = new TextEncoder();
        let connected = true;

        const readable = new ReadableStream({
            async start(controller) {
                // If the reader has gone away the work still runs, so the answer is saved.
                const send = (data: object) => {
                    if (connected) controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
                };

                try {
                    send({ type: 'thinking', step: 'start', message: '🧠 CLARIBB is waking up...', ts: Date.now() });

                    const { agentOutputs, contextBundle, memoriesUsed, memoryConfidence } = await orchestrate({
                        query: message,
                        projectId: project.id,
                        userId: user.id,
                        sessionSummary: previous.summary,
                        openQuestions: previous.openQuestions,
                        critiqueMode: body.critiqueMode === true,
                        onStatus: event => send({ type: 'thinking', ...event, ts: Date.now() }),
                    });
                    send({ type: 'metadata', agentOutputs, memoriesUsed, memoryConfidence });

                    const stream = await openai.chat.completions.create({
                        messages: [
                            { role: 'system', content: buildSystemPrompt(contextBundle, researchDomain) },
                            ...history,
                            { role: 'user', content: message },
                        ],
                        stream: true,
                        temperature: 0.7,
                        max_tokens: 1500,
                    });

                    let answer = '';
                    for await (const chunk of stream) {
                        const delta = chunk.choices[0]?.delta?.content || '';
                        if (delta) {
                            answer += delta;
                            send({ type: 'token', content: delta });
                        }
                    }
                    if (!answer.trim()) throw new ApiError(502, 'The model returned an empty answer. Please try again.');

                    // The host may stop this function as soon as the stream closes, so
                    // everything that must be stored is awaited before `done`.
                    const persistence = await persistAnswer(answer);
                    send({
                        type: 'done',
                        persistence,
                        metrics: await getProjectMetrics(project.id, user.id).catch(error => {
                            console.error('[chat] metrics', error);
                            return null;
                        }),
                    });
                } catch (error) {
                    console.error('[chat] stream', error);
                    send({ type: 'error', message: publicMessage(error, 'An error occurred while generating a response') });
                } finally {
                    if (connected) controller.close();
                }
            },
            cancel() {
                connected = false;
            },
        });

        return new Response(readable, {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
        });

        async function persistAnswer(answer: string): Promise<ChatPersistence> {
            const label = `Session ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
            const worthRemembering = answer.length > 50;
            const [conversation, memory, concepts] = await Promise.allSettled([
                saveMessages(scope, [{ id: assistantMessageId as string, role: 'assistant', content: answer }]),
                preferences.autoSaveMemory && worthRemembering ? storeMemory({
                    userId: user.id,
                    projectId: project.id,
                    content: `Q: ${message}\n\nA: ${answer}`,
                    sourceType: 'chat',
                    sourceLabel: label,
                    importanceScore: 0.6,
                    dedupeKey: `answer:${assistantMessageId}`,
                }) : 'off' as const,
                preferences.autoExtractConcepts && worthRemembering
                    ? extractAndStoreConcepts(answer, project.id, user.id) : 'off' as const,
            ]);
            for (const result of [conversation, memory, concepts]) {
                if (result.status === 'rejected') console.error('[chat] persistence', result.reason);
            }
            return {
                conversationSaved: conversation.status === 'fulfilled',
                chunksStored: memory.status === 'rejected' ? 'failed' : memory.value,
                conceptsAdded: concepts.status === 'rejected' ? 'failed' : concepts.value,
            };
        }
    } catch (error) {
        return errorResponse(error, 'chat');
    }
}
