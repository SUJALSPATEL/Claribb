import type { SessionMessage } from './persistence';

export type SaveState = 'saved' | 'pending' | 'failed';

/**
 * Saves messages in the background, batching those added close together and retrying with
 * growing delays. Messages stay queued until a save succeeds, and ids make repeats harmless.
 */
export function createAutosave(
    save: (messages: SessionMessage[]) => Promise<void>,
    onState: (state: SaveState) => void,
    { delayMs = 1500, maxAttempts = 4 } = {}
) {
    const queue = new Map<string, SessionMessage>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running: Promise<boolean> | null = null;
    let attempts = 0;

    const schedule = (delay: number) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void flush(), delay);
    };

    async function run(): Promise<boolean> {
        while (queue.size > 0) {
            const batch = [...queue.values()];
            try {
                await save(batch);
            } catch {
                attempts++;
                onState('failed');
                if (attempts < maxAttempts) schedule(delayMs * 2 ** attempts);
                return false;
            }
            attempts = 0;
            for (const message of batch) queue.delete(message.id);
        }
        onState('saved');
        return true;
    }

    /** Saves everything queued now. Resolves to whether it all got stored. */
    function flush(): Promise<boolean> {
        if (timer) clearTimeout(timer);
        timer = null;
        if (queue.size === 0 && !running) return Promise.resolve(true);
        return (running ??= run().finally(() => { running = null; }));
    }

    return {
        add(message: SessionMessage) {
            queue.set(message.id, message);
            attempts = 0;
            onState('pending');
            schedule(delayMs);
        },
        flush,
        /** Forgets everything queued, because the session it belongs to was deleted. */
        discard() {
            queue.clear();
            if (timer) clearTimeout(timer);
            timer = null;
            onState('saved');
        },
        dispose() {
            if (timer) clearTimeout(timer);
        },
    };
}
