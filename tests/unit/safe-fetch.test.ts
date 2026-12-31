import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPublicPage, isPublicAddress, type RawResponse, sendPinned } from '@/lib/security/safe-fetch';

const PUBLIC = '93.184.215.14';
const page = (text = 'hello', init: Partial<RawResponse> = {}): RawResponse =>
    ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Readable.from([Buffer.from(text)]), ...init });
const redirect = (location: string) => page('', { status: 302, headers: { location } });

const resolve = vi.fn(async (_host: string) => [PUBLIC]);
const send = vi.fn(async (_url: URL, _address: string, _signal: AbortSignal) => page());
const load = (url: string) => fetchPublicPage(url, { resolve, send });

beforeEach(() => {
    resolve.mockReset().mockResolvedValue([PUBLIC]);
    send.mockReset().mockImplementation(async () => page());
});

describe('isPublicAddress', () => {
    it.each(['8.8.8.8', '93.184.215.14', '172.32.0.1', '2606:4700:4700::1111'])('allows %s', a => expect(isPublicAddress(a)).toBe(true));
    it.each([
        '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
        '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1',
        '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'localhost', '',
    ])('refuses %j', a => expect(isPublicAddress(a)).toBe(false));
});

describe('fetchPublicPage', () => {
    it('reads a public page, connecting to the address that was checked', async () => {
        expect(await load('https://example.com/a')).toEqual({ url: 'https://example.com/a', text: 'hello' });
        expect(send.mock.calls[0][1]).toBe(PUBLIC);
        expect(resolve).toHaveBeenCalledTimes(1);
    });

    it.each([
        'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://[::1]/',
        'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/meta-data/', 'http://[fd00::1]/', 'http://10.1.2.3/',
        'https://example.com:8443/', 'http://example.com:22/', 'https://user:pass@example.com/',
        'file:///etc/passwd', 'ftp://example.com/', 'gopher://example.com/', 'data:text/html,x', 'javascript:alert(1)',
    ])('refuses %s without connecting', async url => {
        await expect(load(url)).rejects.toMatchObject({ status: 400 });
        expect(send).not.toHaveBeenCalled();
    });

    it.each([[['127.0.0.1']], [['::1']], [[PUBLIC, '10.0.0.5']], [['::ffff:10.0.0.5']]])('refuses a host that resolves to %j', async addresses => {
        resolve.mockResolvedValue(addresses);
        await expect(load('https://innocent.example/')).rejects.toMatchObject({ status: 400 });
        expect(send).not.toHaveBeenCalled();
    });

    it('treats a host without addresses as unreadable', async () => {
        resolve.mockResolvedValue([]);
        await expect(load('https://nowhere.example/')).rejects.toMatchObject({ status: 422 });
        resolve.mockRejectedValue(new Error('ENOTFOUND internal-dns'));
        await expect(load('https://nowhere.example/')).rejects.toThrow(/could not be found/);
    });

    it.each(['http://169.254.169.254/', 'http://localhost:3000/', 'file:///etc/passwd', '//127.0.0.1/'])('checks redirects: %s', async location => {
        send.mockImplementationOnce(async () => redirect(location));
        await expect(load('https://example.com/')).rejects.toMatchObject({ status: 400 });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('checks the address again when a redirect returns to the same host (DNS rebinding)', async () => {
        resolve.mockResolvedValueOnce([PUBLIC]).mockResolvedValueOnce(['127.0.0.1']);
        send.mockImplementationOnce(async () => redirect('/next'));
        await expect(load('https://example.com/')).rejects.toMatchObject({ status: 400 });
    });

    it('follows a few public redirects, but not endlessly', async () => {
        send.mockImplementationOnce(async () => redirect('/b'));
        expect((await load('https://example.com/a')).url).toBe('https://example.com/b');
        send.mockImplementation(async () => redirect('/again'));
        await expect(load('https://example.com/')).rejects.toThrow(/redirects too many times/);
    });

    it('refuses binary, oversized, compressed and failed responses', async () => {
        const tooBig = Readable.from((function* () { for (let i = 0; i < 40; i++) yield Buffer.alloc(50_000, 'a'); })());
        for (const response of [
            page('x', { headers: { 'content-type': 'image/png' } }),
            page('x', { headers: {} }),
            page('x', { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } }),
            page('x', { headers: { 'content-type': 'text/html', 'content-length': '99999999' } }),
            page('x', { status: 500 }),
            page('', { body: tooBig }),
        ]) {
            send.mockImplementationOnce(async () => response);
            await expect(load('https://example.com/')).rejects.toMatchObject({ status: 422 });
        }
    });

    it('does not reveal internal connection errors', async () => {
        send.mockRejectedValue(new Error('connect ECONNREFUSED 10.9.8.7:443'));
        await expect(load('https://example.com/')).rejects.toThrow(/^(?!.*10\.9\.8\.7)/);
    });
});

describe('sendPinned', () => {
    let server: http.Server;
    afterEach(() => new Promise(done => server.close(done)));

    it('connects to the given address and still names the original host', async () => {
        let host = '';
        server = http.createServer((req, res) => { host = req.headers.host ?? ''; res.end('pinned'); });
        await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
        const { port } = server.address() as AddressInfo;
        const { status, body } = await sendPinned(new URL(`http://does-not-resolve.invalid:${port}/`), '127.0.0.1', AbortSignal.timeout(3000));
        let text = '';
        for await (const part of body) text += part;
        expect({ status, text, host }).toEqual({ status: 200, text: 'pinned', host: `does-not-resolve.invalid:${port}` });
    });
});
