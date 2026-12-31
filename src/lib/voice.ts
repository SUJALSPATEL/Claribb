/** The part of the browser's SpeechRecognitionResultList that is used here. */
export type SpeechResults = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;

interface VoiceCaptureOptions {
    /** Called with everything heard so far, including words that may still change. */
    onTranscript(text: string): void;
    /** Called at most once, with the finalised words only. */
    onSubmit(text: string): void;
}

/**
 * Collects one spoken question. It is submitted when recognition ends, not on the first
 * final result, and the text is handed over directly instead of being read back from
 * component state, which may not have updated yet.
 */
export function createVoiceCapture({ onTranscript, onSubmit }: VoiceCaptureOptions) {
    let finalText = '';
    let finished = false;

    return {
        onResults(results: SpeechResults) {
            if (finished) return;
            const parts = Array.from(results);
            finalText = parts.filter(part => part.isFinal).map(part => part[0].transcript).join('').trim();
            onTranscript(parts.map(part => part[0].transcript).join(''));
        },
        onEnd() {
            if (finished) return;
            finished = true;
            if (finalText) onSubmit(finalText);
        },
        /** Drops the capture, e.g. because the user sent the text by hand. */
        cancel() {
            finished = true;
        },
    };
}
