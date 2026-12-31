import { NextResponse } from 'next/server';

/** An error whose message is safe to show to the caller. */
export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
        readonly headers: Record<string, string> = {}
    ) {
        super(message);
        this.name = 'ApiError';
    }
}

const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

/** Message to show a client: details of unexpected errors stay in the server log. */
export function publicMessage(error: unknown, fallback = GENERIC_MESSAGE): string {
    return error instanceof ApiError ? error.message : fallback;
}

export function errorResponse(error: unknown, label: string, fallback = GENERIC_MESSAGE) {
    if (error instanceof ApiError) {
        if (error.status >= 500) console.error(`[${label}]`, error.message);
        return NextResponse.json({ error: error.message }, { status: error.status, headers: error.headers });
    }
    console.error(`[${label}]`, error);
    return NextResponse.json({ error: fallback }, { status: 500 });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'A JSON object is required');
    }
    return body as Record<string, unknown>;
}

/** Reads a required, trimmed string of at most `maxLength` characters. */
export function requireText(value: unknown, name: string, maxLength: number): string {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) throw new ApiError(400, `${name} required`);
    if (text.length > maxLength) throw new ApiError(400, `${name} must be ${maxLength} characters or fewer`);
    return text;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
