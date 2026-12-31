/**
 * Cosine similarity cut-offs for embed-multilingual-v3.0 (query vs. stored text).
 *
 * Measured on short English, Hindi and Hinglish questions: matching text scored
 * 0.42–0.72 and unrelated text 0.26–0.41. Re-measure if EMBEDDING_MODEL changes.
 */
export const SIMILARITY = {
    /** Loose context, where a weak match still helps. */
    broad: 0.35,
    /** Worth recalling into an answer. */
    relevant: 0.4,
    /** Similar enough that two memories may be about the same claim. */
    sameTopic: 0.45,
    /** Memory covers the question well enough to skip a web search. */
    strong: 0.55,
} as const;
