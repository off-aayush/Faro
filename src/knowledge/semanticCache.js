import crypto from "crypto";
import fs from "fs-extra";
import path from "path";
import chalk from "chalk";
import { QdrantClient } from "@qdrant/js-client-rest";
import { VECTOR_DIMENSION } from "./embeddingGenerator.js";
import { fnv1a } from "../core/hash.js";
import { TOKENIZER_VERSION } from "./sparseEncoder.js";
import { getSearchMode } from "./searchConfig.js";

const DEFAULT_THRESHOLD = 0.92;
const DEFAULT_TTL_HOURS = 168;
const fingerprintMemo = new Map();

function debugWarning(message) {
    if (process.env.FARO_DEBUG) console.warn(chalk.dim(`[semantic-cache] ${message}`));
}

/** Normalize a question by trimming and collapsing whitespace. */
export function normalizeCacheQuestion(question) {
    return String(question ?? "").trim().replace(/\s+/g, " ");
}

/** Read and validate cache environment settings, warning only in debug mode. */
export function getSemanticCacheConfig(env = process.env) {
    const enabled = env.SEMANTIC_CACHE_ENABLED === undefined ? true : !["false", "0", "no"].includes(env.SEMANTIC_CACHE_ENABLED.trim().toLowerCase());
    const readNumber = (key, fallback, min, max) => {
        const raw = env[key];
        if (raw === undefined || raw.trim() === "") return fallback;
        const number = Number(raw);
        if (!Number.isFinite(number)) {
            if (env.FARO_DEBUG) console.warn(chalk.dim(`[semantic-cache] Invalid ${key}; using default ${fallback}`));
            return fallback;
        }
        return Math.min(max, Math.max(min, number));
    };
    return {
        enabled,
        threshold: readNumber("SEMANTIC_CACHE_THRESHOLD", DEFAULT_THRESHOLD, 0, 1),
        ttlHours: readNumber("SEMANTIC_CACHE_TTL_HOURS", DEFAULT_TTL_HOURS, 0, Number.MAX_SAFE_INTEGER),
    };
}

/** Resolve a per-project Qdrant semantic-cache collection name. */
export function getSemanticCacheCollectionName(projectName) {
    return `faro_cache_${String(projectName).toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
}

/** Build a cache instance using the project recorded in output metadata. */
export async function createSemanticCacheForOutput(outputDir = "output", fallbackProjectName = path.basename(path.resolve(process.cwd()))) {
    let projectName = fallbackProjectName;
    try {
        const metadata = await fs.readJson(path.join(outputDir, "qdrant_meta.json"));
        const match = /^faro_vectors_(.+)$/.exec(metadata.collectionName ?? "");
        if (match) projectName = match[1];
    } catch {}
    return new SemanticCache({ projectName, outputDir });
}

/** Manage semantic chat answers in a separate Qdrant collection. */
export class SemanticCache {
    /** Create a cache for one project's generated repository index. */
    constructor({ projectName, outputDir = "output", threshold, ttlHours, qdrantUrl } = {}) {
        const config = getSemanticCacheConfig();
        this.projectName = projectName || path.basename(path.resolve(process.cwd()));
        this.outputDir = outputDir;
        this.threshold = threshold ?? config.threshold;
        this.ttlHours = ttlHours ?? config.ttlHours;
        this.collectionName = getSemanticCacheCollectionName(this.projectName);
        this.client = new QdrantClient({ url: qdrantUrl || process.env.QDRANT_URL || "http://localhost:6333", checkCompatibility: false });
        this._ensurePromise = null;
        this.hits = 0;
        this.misses = 0;
    }

    /** Read and memoize the SHA-256 repository-index fingerprint. */
    async fingerprint(force = false) {
        const filePath = path.resolve(this.outputDir, "repository_index.json");
        const signature = `schema2|${getSearchMode()}|tok${TOKENIZER_VERSION}`;
        const memoKey = `${filePath}|${signature}`;
        if (!force && fingerprintMemo.has(memoKey)) return fingerprintMemo.get(memoKey);
        try {
            const digest = crypto.createHash("sha256").update(await fs.readFile(filePath)).update(signature).digest("hex");
            fingerprintMemo.set(memoKey, digest);
            return digest;
        } catch {
            fingerprintMemo.delete(memoKey);
            return null;
        }
    }

    /** Create the cache collection once, sharing an in-flight creation promise. */
    async ensureCollection() {
        try {
            if (!this._ensurePromise) {
                this._ensurePromise = (async () => {
                    try {
                        await this.client.getCollection(this.collectionName);
                    } catch {
                        await this.client.createCollection(this.collectionName, { vectors: { size: VECTOR_DIMENSION, distance: "Cosine" } });
                    }
                })();
            }
            await this._ensurePromise;
            return true;
        } catch (error) {
            this._ensurePromise = null;
            debugWarning(`collection unavailable: ${error.message}`);
            return false;
        }
    }

    /** Persist request counters while tolerating missing or corrupt JSON. */
    async persistStats() {
        try {
            await fs.ensureDir(this.outputDir);
            const statsPath = path.join(this.outputDir, "cache_stats.json");
            let current = {};
            try { current = await fs.readJson(statsPath); } catch {}
            current.hits = (Number(current.hits) || 0) + this.hits;
            current.misses = (Number(current.misses) || 0) + this.misses;
            this.hits = 0;
            this.misses = 0;
            await fs.writeJson(statsPath, current, { spaces: 2 });
        } catch (error) { debugWarning(`could not persist stats: ${error.message}`); }
    }

    /** Find a fresh answer whose vector meets the configured threshold. */
    async lookup(question, queryVector) {
        try {
            const fingerprint = await this.fingerprint();
            if (!fingerprint) { this.misses++; await this.persistStats(); return { hit: false }; }
            if (!(await this.ensureCollection())) { this.misses++; await this.persistStats(); return { hit: false }; }
            const response = await this.client.query(this.collectionName, {
                query: queryVector, limit: 1, score_threshold: this.threshold, with_payload: true,
                filter: { must: [
                    { key: "indexFingerprint", match: { value: fingerprint } },
                    { key: "createdAt", range: { gte: Date.now() - this.ttlHours * 3600000 } },
                ] },
            });
            const point = response.points?.[0];
            if (point?.payload?.answer) {
                this.hits++; await this.persistStats();
                return { hit: true, answer: point.payload.answer, matchedQuestion: point.payload.question, similarity: point.score };
            }
            this.misses++;
            const result = { hit: false };
            if (process.env.FARO_DEBUG) {
                try {
                    const raw = await this.client.query(this.collectionName, { query: queryVector, limit: 1, with_payload: true });
                    if (raw.points?.[0]) result.topScore = raw.points[0].score;
                    debugWarning(`miss; top score ${result.topScore ?? "none"}`);
                } catch (error) { debugWarning(`debug score unavailable: ${error.message}`); }
            }
            await this.persistStats();
            return result;
        } catch (error) { debugWarning(`lookup failed open: ${error.message}`); return { hit: false }; }
    }

    /** Store a non-empty answer under its normalized question and index fingerprint. */
    async store(question, queryVector, answer, meta = {}) {
        try {
            if (!String(answer ?? "").trim()) return;
            const fingerprint = await this.fingerprint();
            if (!fingerprint) return;
            if (!(await this.ensureCollection())) return;
            const normalized = normalizeCacheQuestion(question);
            const pointId = Number(fnv1a(`${fingerprint}:${normalized}`) % (2n ** 53n));
            await this.client.upsert(this.collectionName, { wait: true, points: [{
                id: pointId, vector: queryVector,
                payload: { question: normalized, answer, indexFingerprint: fingerprint, createdAt: Date.now(), chunkCount: meta.chunkCount ?? 0, sourceFiles: meta.sourceFiles ?? [] },
            }] });
        } catch (error) { debugWarning(`store skipped: ${error.message}`); }
    }

    /** Delete this project's semantic-cache collection. */
    async clear() {
        try {
            const exists = await this.client.collectionExists(this.collectionName);
            if (exists.exists) await this.client.deleteCollection(this.collectionName);
            await fs.ensureDir(this.outputDir);
            await fs.writeJson(path.join(this.outputDir, "cache_stats.json"), { hits: 0, misses: 0 }, { spaces: 2 });
        } catch (error) { debugWarning(`clear failed open: ${error.message}`); }
    }

    /** Delete cached points whose index fingerprint differs from the current index. */
    async purgeStale() {
        try {
            const fingerprint = await this.fingerprint(true);
            if (!fingerprint) return;
            const exists = await this.client.collectionExists(this.collectionName);
            if (!exists.exists) return;
            await this.client.delete(this.collectionName, { wait: true, filter: { must_not: [{ key: "indexFingerprint", match: { value: fingerprint } }] } });
        } catch (error) { debugWarning(`purge skipped: ${error.message}`); }
    }

    /** Return persisted cache counts and current hit-rate/configuration values. */
    async stats() {
        try {
            const statsPath = path.join(this.outputDir, "cache_stats.json");
            let persisted = {};
            try { persisted = await fs.readJson(statsPath); } catch {}
            const hits = Number(persisted.hits) || 0;
            const misses = Number(persisted.misses) || 0;
            let entries = 0;
            const exists = await this.client.collectionExists(this.collectionName);
            if (exists.exists) {
                const count = await this.client.count(this.collectionName, { exact: true });
                entries = count.count || 0;
            }
            const total = hits + misses;
            return { entries, hits, misses, hitRate: total ? hits / total : 0, threshold: this.threshold, ttlHours: this.ttlHours };
        } catch (error) { debugWarning(`stats unavailable: ${error.message}`); return { entries: 0, hits: 0, misses: 0, hitRate: 0, threshold: this.threshold, ttlHours: this.ttlHours }; }
    }
}
