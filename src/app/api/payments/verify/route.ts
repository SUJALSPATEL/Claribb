import { NextResponse } from 'next/server';

/**
 * Checkout is not live, so nothing can be verified and no plan can be granted. The earlier
 * implementation trusted the plan named by the browser; docs/PAYMENTS.md lists what a real
 * one has to check.
 */
export async function POST() {
    return NextResponse.json({ error: 'Checkout is not available yet' }, { status: 503 });
}
