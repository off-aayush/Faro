import { fnv1a32 } from "../core/hash.js";

/** Current tokenizer schema version, persisted with the Qdrant index metadata. */
export const TOKENIZER_VERSION = 1;
/** Repetitions applied to a chunk name in sparse document text. */
export const NAME_BOOST = 2;
const STOPLIST = new Set(["const", "let", "var", "function", "return", "import", "export", "from", "default", "new", "this", "await", "async", "true", "false", "null", "undefined"]);

/** Split identifiers and prose into normalized code-aware tokens. */
export function tokenize(text) {
    const tokens = [];
    for (const raw of String(text ?? "").match(/[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*/g) ?? []) {
        const parts = raw.split(/[_-]/).flatMap(segment => segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/\s+/));
        const split = parts.length > 1;
        const normalized = parts.map(part => part.toLowerCase()).filter(token => token.length >= 2 && !STOPLIST.has(token));
        tokens.push(...normalized);
        const full = raw.toLowerCase();
        if (split && full.length >= 2 && !STOPLIST.has(full)) tokens.push(full);
    }
    return tokens;
}

/** Combine chunk name, path, and content with a light name-field boost. */
export function buildSparseText(chunk) {
    return `${Array(NAME_BOOST).fill(chunk.name ?? "").join(" ")} ${chunk.filePath ?? ""} ${chunk.content ?? ""}`;
}

/** Encode document terms with BM25 TF saturation and sorted uint32 indices. */
export function encodeDocument(text, { avgDocLen = 1, k1 = 1.2, b = 0.75 } = {}) {
    const tokens = tokenize(text);
    const termFrequencies = new Map();
    for (const token of tokens) termFrequencies.set(token, (termFrequencies.get(token) ?? 0) + 1);
    const denominatorLength = Math.max(1, avgDocLen);
    const weights = new Map();
    for (const [token, tf] of termFrequencies) {
        const index = fnv1a32(token);
        const saturation = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * tokens.length / denominatorLength));
        weights.set(index, (weights.get(index) ?? 0) + saturation);
    }
    const indices = [...weights.keys()].sort((a, bIndex) => a - bIndex);
    const values = indices.map(index => weights.get(index));
    return { indices, values };
}

/** Encode unique query terms with unit weights. */
export function encodeQuery(text) {
    const indices = [...new Set(tokenize(text).map(fnv1a32))].sort((a, b) => a - b);
    return { indices, values: indices.map(() => 1) };
}

/** Compute mean encoded document length for BM25 normalization. */
export function computeAvgDocLen(chunks) {
    if (!chunks.length) return 1;
    return chunks.reduce((sum, chunk) => sum + tokenize(buildSparseText(chunk)).length, 0) / chunks.length || 1;
}
