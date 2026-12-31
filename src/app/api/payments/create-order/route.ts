import { NextResponse } from 'next/server';

/** Checkout is not live. See docs/PAYMENTS.md for what must exist before it can be. */
export async function POST() {
    return NextResponse.json({ error: 'Checkout is not available yet' }, { status: 503 });
}
