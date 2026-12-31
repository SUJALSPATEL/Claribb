const HIDDEN_ELEMENTS = ['script', 'style', 'noscript', 'nav', 'header', 'footer'];

/**
 * Extracts the title and readable text of an HTML page. Works in a single forward pass
 * per element, because the usual `<tag>[\s\S]*?</tag>` patterns take quadratic time on
 * pages that repeat an opening tag without closing it.
 */
export function extractPage(html: string): { title: string; content: string } {
    const title = html.match(/<title[^>]{0,500}>([^<]{1,500})/i)?.[1].trim() ?? '';
    let body = html;
    for (const tag of HIDDEN_ELEMENTS) body = removeElement(body, tag);
    return { title: collapse(title), content: collapse(stripTags(body)) };
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

function removeElement(html: string, tag: string): string {
    // ASCII only: toLowerCase can change the length of other letters, shifting positions
    const lower = html.replace(/[A-Z]+/g, letters => letters.toLowerCase());
    const open = `<${tag}`;
    const close = `</${tag}`;
    let result = '';
    let position = 0;
    for (;;) {
        let start = lower.indexOf(open, position);
        // Skip longer names that share the prefix, e.g. <navigation> when removing <nav>.
        while (start !== -1 && /[a-z0-9-]/.test(lower[start + open.length] ?? '')) {
            start = lower.indexOf(open, start + 1);
        }
        if (start === -1) return result + html.slice(position);
        result += `${html.slice(position, start)} `;
        const end = lower.indexOf(close, start);
        const after = end === -1 ? -1 : lower.indexOf('>', end);
        if (after === -1) return result;
        position = after + 1;
    }
}

function stripTags(html: string): string {
    let result = '';
    let position = 0;
    for (;;) {
        const start = html.indexOf('<', position);
        if (start === -1) return result + html.slice(position);
        result += `${html.slice(position, start)} `;
        const end = html.indexOf('>', start);
        if (end === -1) return result;
        position = end + 1;
    }
}
