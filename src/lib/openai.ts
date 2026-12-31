/**
 * AI client — Groq for chat completions, Cohere for embeddings.
 *
 * Exports an OpenAI-shaped interface so callers (orchestrator, chat route, sessions,
 * digest) do not depend on the provider.
 */
import Groq from 'groq-sdk';
import { ApiError } from '@/lib/api/errors';

// Created on first use so that builds and tests do not need a key.
let groqClient: Groq | null = null;
const groq = () => (groqClient ??= new Groq({ apiKey: process.env.GROQ_API_KEY }));

// ─── Embeddings via Cohere REST API ──────────────────────────────────────────
/**
 * Multilingual: covers English, Hindi and Hinglish. Vectors from different models are not
 * comparable, so the model name is stored with every memory and search only considers
 * matching rows. After changing it, run `npm run memories:reembed`.
 */
export const EMBEDDING_MODEL = 'embed-multilingual-v3.0';
const MODEL_DIMENSIONS = 1024;
/** Size of the pgvector column. Zero padding does not change cosine similarity. */
export const EMBEDDING_DIMENSIONS = 1536;
const MAX_BATCH = 96;
const MAX_ATTEMPTS = 3;

/** Embeddings could not be produced. Nothing was stored, so the caller can retry. */
export class EmbeddingError extends ApiError {
    constructor(readonly detail: string) {
        super(503, 'Memory is temporarily unavailable. Please try again in a moment.');
        this.name = 'EmbeddingError';
    }
}

/** Stored text and search queries are embedded differently by Cohere's v3 models. */
type EmbeddingInput = 'search_document' | 'search_query';

function toColumnVector(raw: unknown): number[] {
    if (!Array.isArray(raw) || raw.length !== MODEL_DIMENSIONS) {
        throw new EmbeddingError(`expected ${MODEL_DIMENSIONS} dimensions, got ${Array.isArray(raw) ? raw.length : typeof raw}`);
    }
    if (!raw.every(Number.isFinite)) throw new EmbeddingError('vector contains non-numeric values');
    if (raw.every(value => value === 0)) throw new EmbeddingError('vector is all zeros');
    return [...raw, ...new Array<number>(EMBEDDING_DIMENSIONS - MODEL_DIMENSIONS).fill(0)];
}

async function requestEmbeddings(texts: string[], inputType: EmbeddingInput): Promise<number[][]> {
    const apiKey = process.env.COHERE_API_KEY;
    if (!apiKey) throw new EmbeddingError('COHERE_API_KEY is not set');

    for (let attempt = 1; ; attempt++) {
        let res: Response;
        try {
            res = await fetch('https://api.cohere.com/v1/embed', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    texts: texts.map(text => text.slice(0, 8000)),
                    model: EMBEDDING_MODEL,
                    input_type: inputType,
                    truncate: 'END',
                }),
                signal: AbortSignal.timeout(15_000),
            });
        } catch (error) {
            throw new EmbeddingError(error instanceof Error ? error.message : 'request failed');
        }

        if ((res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS) {
            await new Promise(resolve => setTimeout(resolve, attempt * 1000));
            continue;
        }
        if (!res.ok) throw new EmbeddingError(`Cohere answered with status ${res.status}`);

        const data = await res.json().catch(() => null) as { embeddings?: unknown } | null;
        if (!Array.isArray(data?.embeddings) || data.embeddings.length !== texts.length) {
            throw new EmbeddingError('Cohere returned an unexpected response');
        }
        return data.embeddings.map(toColumnVector);
    }
}

/** Embeds a search query. Throws EmbeddingError rather than returning an unusable vector. */
export async function embedQuery(text: string): Promise<number[]> {
    return (await requestEmbeddings([text], 'search_query'))[0];
}

/** Embeds text that will be stored. All or nothing: throws EmbeddingError if any part fails. */
export async function embedDocuments(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (let i = 0; i < texts.length; i += MAX_BATCH) {
        results.push(...await requestEmbeddings(texts.slice(i, i + MAX_BATCH), 'search_document'));
    }
    return results;
}

export function formatEmbedding(embedding: number[]): string {
    return `[${embedding.join(',')}]`;
}

// ─── Types ────────────────────────────────────────────────────────────────────
interface ChatMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

interface CompletionResult {
    choices: Array<{ message: { content: string | null } }>;
}

interface StreamChunk {
    choices: Array<{ delta: { content?: string } }>;
}

interface ChatParams {
    messages: ChatMessage[];
    temperature?: number;
    max_tokens?: number;
    response_format?: { type: string };
}

interface ChatParamsStream extends ChatParams { stream: true; }
interface ChatParamsNoStream extends ChatParams { stream?: false; }

// ─── Groq chat completions ────────────────────────────────────────────────────
/** The one model behind every chat, agent and summary. */
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';

// gpt-oss models reason before answering, and that counts towards max_tokens. At the
// default effort it can use up the whole budget: JSON requests then fail validation.
const reasoning = GROQ_MODEL.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' as const } : {};

async function createCompletion(params: ChatParamsStream): Promise<AsyncIterable<StreamChunk>>;
async function createCompletion(params: ChatParamsNoStream): Promise<CompletionResult>;
async function createCompletion(params: ChatParams & { stream?: boolean }): Promise<CompletionResult | AsyncIterable<StreamChunk>> {
    const isJsonMode = params.response_format?.type === 'json_object';

    const groqMessages = params.messages.map(m => ({
        role: m.role,
        content: isJsonMode && m.role === 'system'
            ? `${m.content}\n\nIMPORTANT: Respond with valid JSON only. No markdown, no explanation.`
            : m.content,
    }));

    if (params.stream) {
        const stream = await groq().chat.completions.create({
            model: GROQ_MODEL,
            ...reasoning,
            messages: groqMessages,
            temperature: params.temperature ?? 0.7,
            max_tokens: params.max_tokens ?? 1500,
            stream: true,
        });

        async function* openAIStyleStream(): AsyncIterable<StreamChunk> {
            for await (const chunk of stream) {
                const content = chunk.choices[0]?.delta?.content || '';
                if (content) yield { choices: [{ delta: { content } }] };
            }
        }

        return openAIStyleStream();
    } else {
        const result = await groq().chat.completions.create({
            model: GROQ_MODEL,
            ...reasoning,
            messages: groqMessages,
            temperature: params.temperature ?? 0.7,
            max_tokens: params.max_tokens ?? 1500,
            stream: false,
            ...(isJsonMode ? { response_format: { type: 'json_object' } } : {}),
        });
        return {
            choices: [{ message: { content: result.choices[0]?.message?.content ?? null } }],
        };
    }
}

// ─── Main export — mimics `openai` object used across the codebase ────────────
export const openai = {
    chat: {
        completions: {
            create: createCompletion,
        },
    },
};
