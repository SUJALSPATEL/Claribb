import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANNUAL_DISCOUNT_PERCENT, annualPrice, formatINR, MONTHLY_PRICE_INR } from '@/lib/plans';
import { createAutosave } from '@/lib/sessions/autosave';
import type { SessionMessage } from '@/lib/sessions/persistence';
import { parsePreferences } from '@/lib/settings/preferences';
import { createVoiceCapture } from '@/lib/voice';

describe('prices', () => {
    it('charge ten months for a year', () => {
        expect(formatINR(annualPrice(MONTHLY_PRICE_INR.pro))).toBe('₹7,990');
        expect(formatINR(annualPrice(MONTHLY_PRICE_INR.team))).toBe('₹21,000');
        expect(ANNUAL_DISCOUNT_PERCENT).toBe(17);
    });
});

describe('preferences', () => {
    it('default to on, and ignore malformed values', () => {
        const on = { autoSaveMemory: true, autoExtractConcepts: true };
        for (const stored of [null, undefined, 'x', {}, { autoSaveMemory: 'false' }]) expect(parsePreferences(stored)).toEqual(on);
        expect(parsePreferences({ autoSaveMemory: false })).toEqual({ ...on, autoSaveMemory: false });
    });
});

describe('voice capture', () => {
    const part = (transcript: string, isFinal: boolean) => ({ isFinal, 0: { transcript } });
    const setup = () => {
        const onTranscript = vi.fn();
        const onSubmit = vi.fn();
        return { onTranscript, onSubmit, capture: createVoiceCapture({ onTranscript, onSubmit }) };
    };

    it('submits the whole finalised question once, when recognition ends', () => {
        const { capture, onSubmit, onTranscript } = setup();
        capture.onResults([part('how does', false)]);
        capture.onResults([part('how does sleep', true), part(' affect', false)]);
        expect(onTranscript).toHaveBeenLastCalledWith('how does sleep affect');
        capture.onResults([part('how does sleep', true), part(' affect memory', true)]);
        expect(onSubmit).not.toHaveBeenCalled();
        capture.onEnd();
        capture.onEnd();
        expect(onSubmit.mock.calls).toEqual([['how does sleep affect memory']]);
    });

    it('submits nothing for silence, unfinished words or a cancelled capture', () => {
        for (const results of [[], [part('  ', true)], [part('maybe', false)]]) {
            const { capture, onSubmit } = setup();
            capture.onResults(results);
            capture.onEnd();
            expect(onSubmit).not.toHaveBeenCalled();
        }
        const { capture, onSubmit } = setup();
        capture.onResults([part('typed instead', true)]);
        capture.cancel();
        capture.onEnd();
        expect(onSubmit).not.toHaveBeenCalled();
    });
});

describe('autosave', () => {
    const message = (id: string): SessionMessage => ({ id, role: 'assistant', content: id });
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('batches messages added close together', async () => {
        const save = vi.fn(async (_batch: SessionMessage[]) => {});
        const onState = vi.fn();
        const autosave = createAutosave(save, onState);
        autosave.add(message('a'));
        autosave.add(message('b'));
        await vi.runAllTimersAsync();
        expect(save.mock.calls.map(([batch]) => batch.map(m => m.id))).toEqual([['a', 'b']]);
        expect(onState).toHaveBeenLastCalledWith('saved');
    });

    it('keeps messages after a failure and retries until they are stored', async () => {
        const save = vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
        const states: string[] = [];
        const autosave = createAutosave(save, s => states.push(s));
        autosave.add(message('a'));
        await vi.runAllTimersAsync();
        expect(save).toHaveBeenCalledTimes(3);
        expect(states).toEqual(['pending', 'failed', 'failed', 'saved']);
    });

    it('gives up automatic retries eventually, but still saves on request', async () => {
        const save = vi.fn(async (): Promise<void> => { throw new Error('offline'); });
        const autosave = createAutosave(save, () => {}, { maxAttempts: 3 });
        autosave.add(message('a'));
        await vi.runAllTimersAsync();
        expect(save).toHaveBeenCalledTimes(3);
        expect(await autosave.flush()).toBe(false);
        save.mockImplementation(async () => {});
        expect(await autosave.flush()).toBe(true);
    });

    it('includes a message added while a save is running', async () => {
        const batches: string[][] = [];
        let release = () => {};
        const autosave = createAutosave(async batch => {
            batches.push(batch.map(m => m.id));
            if (batches.length === 1) await new Promise<void>(done => { release = done; });
        }, () => {});
        autosave.add(message('a'));
        const first = autosave.flush();
        autosave.add(message('b'));
        const second = autosave.flush();
        release();
        expect(await Promise.all([first, second])).toEqual([true, true]);
        expect(batches).toEqual([['a'], ['b']]);
    });
});
