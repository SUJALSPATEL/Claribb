/**
 * Fetches a user-supplied URL without letting it reach anything but the public internet.
 *
 * The hostname is resolved once, every resolved address must be public, and the
 * connection is pinned to the address that was checked. DNS cannot answer differently
 * between the check and the connection, and each redirect goes through the same steps.
 */
import { lookup } from 'node:dns/promises';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Readable } from 'node:stream';
import { ApiError } from '@/lib/api/errors';

const MAX_REDIRECTS = 3;
const MAX_BYTES = 1_000_000;
const MAX_URL_LENGTH = 2048;
const TOTAL_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 5_000;
const TEXT_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain'];

const nonPublicV4 = new BlockList();
for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublicV4.addSubnet(network, prefix, 'ipv4');

// IPv6 is an allowlist: global unicast, minus the ranges that embed or tunnel IPv4 and
// the special-purpose blocks. That also excludes ::1, fc00::/7, fe80::/10 and ::ffff:0:0/96.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const nonPublicV6 = new BlockList();
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
    nonPublicV6.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
    switch (isIP(address)) {
        case 4: return !nonPublicV4.check(address, 'ipv4');
        case 6: return globalV6.check(address, 'ipv6') && !nonPublicV6.check(address, 'ipv6');
        default: return false;
    }
}

export interface RawResponse {
    status: number;
    headers: IncomingHttpHeaders;
    body: Readable;
}

export interface FetchDeps {
    resolve(hostname: string): Promise<string[]>;
    send(url: URL, address: string, signal: AbortSignal): Promise<RawResponse>;
}

const blocked = () => new ApiError(400, 'That address cannot be fetched. Use a public http(s) URL.');
const failed = (reason: string) => new ApiError(422, `Could not read that page: ${reason}`);

function parseUrl(input: string, base?: URL): URL {
    if (input.length > MAX_URL_LENGTH) throw new ApiError(400, 'That URL is too long.');
    let url: URL;
    try {
        // WHATWG parsing also normalises forms such as 0x7f.1 and 2130706433 to 127.0.0.1.
        url = new URL(input, base);
    } catch {
        throw new ApiError(400, 'That is not a valid URL.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw blocked();
    if (url.username || url.password) throw blocked();
    // URL drops the scheme's default port, so anything left is non-standard.
    if (url.port) throw blocked();
    return url;
}

async function resolveAddresses(hostname: string): Promise<string[]> {
    return (await lookup(hostname, { all: true })).map(entry => entry.address);
}

/** Picks the address to connect to, refusing if any candidate is not public. */
async function checkedAddress(url: URL, resolve: FetchDeps['resolve']): Promise<string> {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(hostname)) {
        if (!isPublicAddress(hostname)) throw blocked();
        return hostname;
    }
    const addresses = await resolve(hostname).catch(() => {
        throw failed('the site could not be found');
    });
    if (addresses.length === 0) throw failed('the site could not be found');
    if (!addresses.every(isPublicAddress)) throw blocked();
    return addresses[0];
}

/** Sends one GET request for `url`, connecting only to `address`. */
export function sendPinned(url: URL, address: string, signal: AbortSignal): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
        const family = isIP(address);
        const request = (url.protocol === 'https:' ? https : http).get(url, {
            agent: false,
            signal,
            timeout: IDLE_TIMEOUT_MS,
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; CLARIBB-Research-Bot/1.0)',
                Accept: TEXT_TYPES.join(', '),
                'Accept-Encoding': 'identity',
            },
            lookup: (_hostname, options, callback) => {
                if (options.all) callback(null, [{ address, family }]);
                else callback(null, address, family);
            },
        }, response => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }));
        request.on('timeout', () => request.destroy(new Error('timed out')));
        request.on('error', reject);
    });
}

async function readText(body: Readable): Promise<string> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of body) {
        size += part.length;
        if (size > MAX_BYTES) {
            body.destroy();
            throw failed('it is too large');
        }
        parts.push(Buffer.from(part));
    }
    return Buffer.concat(parts).toString('utf8');
}

const defaultDeps: FetchDeps = { resolve: resolveAddresses, send: sendPinned };

export async function fetchPublicPage(input: string, deps: FetchDeps = defaultDeps): Promise<{ url: string; text: string }> {
    const signal = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    // DNS lookups cannot be aborted, so the deadline is raced against the whole job.
    const deadline = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(failed('it took too long to respond')), { once: true }));

    try {
        return await Promise.race([follow(parseUrl(input), deps, signal), deadline]);
    } catch (error) {
        if (error instanceof ApiError) throw error;
        console.warn('[safe-fetch]', error instanceof Error ? error.message : error);
        throw failed('the site did not respond correctly');
    }
}

async function follow(url: URL, deps: FetchDeps, signal: AbortSignal): Promise<{ url: string; text: string }> {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        const address = await checkedAddress(url, deps.resolve);
        const { status, headers, body } = await deps.send(url, address, signal);

        if (status >= 300 && status < 400 && headers.location) {
            body.destroy();
            url = parseUrl(headers.location, url);
            continue;
        }

        const type = headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';
        const encoding = headers['content-encoding'] ?? 'identity';
        const problem = status < 200 || status >= 300 ? `the site answered with status ${status}`
            : !TEXT_TYPES.includes(type) ? 'it is not a text page'
            : encoding !== 'identity' ? 'it uses an unsupported encoding'
            : Number(headers['content-length'] ?? 0) > MAX_BYTES ? 'it is too large'
            : null;
        if (problem) {
            body.destroy();
            throw failed(problem);
        }
        return { url: url.href, text: await readText(body) };
    }
    throw failed('it redirects too many times');
}
