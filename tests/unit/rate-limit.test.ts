import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientAddress, limitServerJoin } from '@/lib/security/rate-limit';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('clientAddress', () => {
    const headers = new Headers({ 'x-forwarded-for': '1.1.1.1, 198.51.100.7', 'x-vercel-forwarded-for': '203.0.113.9' });
    it('trusts the platform header on Vercel only, and otherwise the hop our proxy added', () => {
        expect(clientAddress(headers)).toBe('198.51.100.7');
        vi.stubEnv('VERCEL', '1');
        expect(clientAddress(headers)).toBe('203.0.113.9');
        expect(clientAddress(new Headers())).toBe('unknown');
    });
});

describe('a database that has not been migrated yet', () => {
    beforeEach(() => vi.stubGlobal('fetch', async () => Response.json({ code: 'PGRST202', message: 'function not found' }, { status: 404 })));

    it('is still limited, per instance, until the window has passed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        for (let i = 0; i < 20; i++) await limitServerJoin('someone');
        await expect(limitServerJoin('someone')).rejects.toMatchObject({ status: 429 });
        await expect(limitServerJoin('someone else')).resolves.toBeUndefined();
        vi.advanceTimersByTime(3_600_001);
        await expect(limitServerJoin('someone')).resolves.toBeUndefined();
    });
});
