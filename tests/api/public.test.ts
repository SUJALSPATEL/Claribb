import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Backend, request, startBackend } from '../helpers/backend';

const mail = vi.hoisted(() => ({ sent: [] as Array<Record<string, string>> }));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: async (message: Record<string, string>) => { mail.sent.push(message); } }) } }));

import * as contact from '@/app/api/contact/route';
import * as demoChat from '@/app/api/chat-demo/route';
import * as demoLogin from '@/app/api/demo-login/route';
import * as createOrder from '@/app/api/payments/create-order/route';
import * as verify from '@/app/api/payments/verify/route';
import * as projects from '@/app/api/projects/route';
import * as servers from '@/app/api/servers/route';

let backend: Backend;
beforeAll(async () => { backend = await startBackend(); });
beforeEach(async () => {
    await backend.reset();
    mail.sent.length = 0;
    vi.stubEnv('SMTP_HOST', 'smtp.test');
    vi.stubEnv('SMTP_USER', 'sender@example.com');
    vi.stubEnv('SMTP_PASSWORD', 'x');
});

const from = (ip: string) => ({ 'x-forwarded-for': ip });

describe('demo chat', () => {
    const ask = (ip: string, message: unknown = 'hi') => demoChat.POST(request(null, '/api/chat-demo', { body: { message }, headers: from(ip) }));
    beforeEach(() => backend.setReply(() => 'Hello.'));

    it('limits each address in the database, so every server instance shares the count', async () => {
        for (let i = 0; i < 5; i++) expect((await ask('198.51.100.1')).status).toBe(200);
        expect((await ask('198.51.100.1')).status).toBe(429);
        // An invented first hop does not help
        expect((await ask('1.2.3.4, 198.51.100.1')).status).toBe(429);
        expect((await ask('198.51.100.2')).status).toBe(200);
        const keys = (await backend.sql<{ key: string }>('SELECT key FROM rate_limits')).map(r => r.key).join();
        expect(keys).toContain('demo-chat');
        expect(keys).not.toContain('198.51.100');
    });

    it('stops for everyone at the daily total', async () => {
        await ask('198.51.100.1');
        await backend.sql(`UPDATE rate_limits SET count = 500 WHERE key = 'demo-chat:day:everyone'`);
        expect((await ask('198.51.100.9')).status).toBe(429);
    });

    it('refuses to run without a working counter', async () => {
        backend.failOn(/^POST \/rpc\/consume_rate_limit/);
        expect((await ask('198.51.100.1')).status).toBe(503);
    });

    it('validates its input', async () => {
        expect((await ask('198.51.100.1', '')).status).toBe(400);
        expect((await ask('198.51.100.1', 'x'.repeat(501))).status).toBe(400);
        expect((await ask('198.51.100.1', { evil: true })).status).toBe(400);
    });
});

describe('contact form', () => {
    const form = { name: 'Robin', email: 'robin@example.com', subject: 'Hello', message: 'A question' };
    const submit = (extra = {}, ip = '198.51.100.1') => contact.POST(request(null, '/api/contact', { body: { ...form, ...extra }, headers: from(ip) }));

    it('delivers a message without letting it add email headers', async () => {
        expect((await submit({ name: 'Robin\r\nBcc: victim@example.com' })).status).toBe(200);
        expect(mail.sent).toHaveLength(1);
        expect(mail.sent[0].subject).not.toMatch(/[\r\n]/);
        expect(mail.sent[0].replyTo).toBe('robin@example.com');
    });

    it.each([{ email: 'nope' }, { email: 'a@b.com, victim@example.com' }, { message: 'x'.repeat(5001) }, { name: '' }])('rejects %j', async extra => {
        expect((await submit(extra)).status).toBe(400);
        expect(mail.sent).toHaveLength(0);
    });

    it('drops submissions that fill in the hidden field, without telling', async () => {
        expect((await submit({ website: 'https://spam.example' })).status).toBe(200);
        expect(mail.sent).toHaveLength(0);
    });

    it('limits bursts', async () => {
        const statuses = [];
        for (let i = 0; i < 4; i++) statuses.push((await submit()).status);
        expect(statuses).toEqual([200, 200, 200, 429]);
        expect(mail.sent).toHaveLength(3);
    });
});

describe('demo login', () => {
    const login = () => demoLogin.POST(request(null, '/api/demo-login', { method: 'POST', headers: from('198.51.100.1') }));

    it('is off by default', async () => {
        expect((await login()).status).toBe(404);
    });

    it('never signs in to an account that is not marked as demo', async () => {
        const regular = await backend.addUser();
        vi.stubEnv('DEMO_LOGIN_ENABLED', 'true');
        vi.stubEnv('DEMO_USER_ID', regular.id);
        const res = await login();
        expect(res.status).toBe(500);
        expect(backend.requests.join()).not.toContain('generate_link');
        vi.unstubAllEnvs();
    });

    it('gives the demo account no destructive or social powers', async () => {
        const demo = await backend.addUser({ app_metadata: { is_demo: true } });
        expect((await projects.GET(request(demo, '/api/projects'))).status).toBe(200);
        expect((await projects.DELETE(request(demo, '/api/projects?id=x', { method: 'DELETE' }))).status).toBe(403);
        expect((await servers.POST(request(demo, '/api/servers', { body: { name: 'x' } }))).status).toBe(403);
    });
});

describe('payments', () => {
    it('are switched off, without contacting a provider', async () => {
        for (const route of [createOrder, verify]) {
            const res = await (route.POST as unknown as (req: Request) => Promise<Response>)(request(null, '/api/payments', { body: { planId: 'pro' } }));
            expect(res.status).toBe(503);
        }
        expect(backend.requests).toEqual([]);
    });
});
