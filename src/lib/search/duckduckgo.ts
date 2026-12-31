import type { WebSource } from '@/types';

const decodeEntities = (text: string) => text
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&').trim();

/** Result links point at a DuckDuckGo redirect that carries the real address in `uddg`. */
function targetUrl(href: string): string | null {
    try {
        const url = new URL(href.replace(/&amp;/g, '&'), 'https://duckduckgo.com');
        if (!url.hostname.endsWith('duckduckgo.com')) return url.href;
        const target = url.searchParams.get('uddg');
        return target && /^https?:\/\//.test(target) ? target : null;
    } catch {
        return null;
    }
}

export function parseResults(html: string, limit: number): WebSource[] {
    const snippets = [...html.matchAll(/<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)].map(m => decodeEntities(m[1]));
    return [...html.matchAll(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((match, i) => ({ url: targetUrl(match[1]), title: decodeEntities(match[2]), snippet: snippets[i] ?? '' }))
        .filter((result): result is WebSource => Boolean(result.url && result.title))
        .slice(0, limit);
}

export async function searchDuckDuckGo(query: string, limit: number): Promise<WebSource[]> {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=us-en`, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`DuckDuckGo answered with status ${res.status}`);
    return parseResults(await res.text(), limit);
}
