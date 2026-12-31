/**
 * Chunks text into overlapping segments for embedding.
 * Target: ~400 tokens per chunk, 80 token overlap
 * Roughly: 1 token ≈ 4 characters
 */
export function chunkText(
    text: string,
    chunkSize: number = 1600,   // ~400 tokens
    overlap: number = 320        // ~80 tokens
): string[] {
    const chunks: string[] = [];
    // A "sentence" can exceed a whole chunk when text has no usable punctuation. The
    // embedding model would silently ignore the excess, so split it.
    const sentences = splitIntoSentences(text).flatMap(sentence => splitLong(sentence, chunkSize));

    let currentChunk = '';

    for (const sentence of sentences) {
        if ((currentChunk + ' ' + sentence).length > chunkSize && currentChunk.length > 0) {
            chunks.push(currentChunk.trim());
            // overlap: keep last N chars
            const overlapText = currentChunk.slice(-overlap);
            currentChunk = overlapText + ' ' + sentence;
        } else {
            currentChunk = currentChunk ? currentChunk + ' ' + sentence : sentence;
        }
    }

    // Drop a short leftover only when there is other content to stand for the text.
    if (currentChunk.trim().length > 50 || (chunks.length === 0 && currentChunk.trim())) {
        chunks.push(currentChunk.trim());
    }

    return chunks;
}

function splitLong(sentence: string, maxLength: number): string[] {
    const parts: string[] = [];
    while (sentence.length > maxLength) {
        const space = sentence.lastIndexOf(' ', maxLength);
        const end = space > 0 ? space : maxLength;
        parts.push(sentence.slice(0, end));
        sentence = sentence.slice(end).trim();
    }
    return sentence ? [...parts, sentence] : parts;
}

function splitIntoSentences(text: string): string[] {
    // Split on sentence boundaries (including the Devanagari danda) while preserving them
    return text
        .replace(/\n\n+/g, ' [PARA] ')
        .split(/(?<=[.!?।॥])\s+|(?<=\[PARA\])\s*/)
        .map(s => s.replace('[PARA]', '').trim())
        .filter(s => s.length > 0);
}

// Clean and normalize text before chunking
export function cleanText(text: string): string {
    return text
        .replace(/\s+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[^\S\n]+/g, ' ')
        .trim();
}
