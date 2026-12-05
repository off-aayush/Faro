import fs from "fs-extra";
import path from "path";
import { QdrantClient } from "@qdrant/js-client-rest";
import { VECTOR_DIMENSION } from "./embeddingGenerator.js";
import chalk from "chalk";
import { fnv1a } from "../core/hash.js";
import { encodeDocument, encodeQuery, computeAvgDocLen, TOKENIZER_VERSION } from "./sparseEncoder.js";

/** Error raised when a collection must be rebuilt for named hybrid vectors. */
export class LegacyCollectionError extends Error {
    constructor(collectionName) {
        super(`Collection ${collectionName} uses the legacy schema. Run 'faro reindex <path>' to rebuild it for hybrid search.`);
        this.name = "LegacyCollectionError";
    }
}

/**
 * Vector Store for storing and querying code chunk embeddings using Qdrant.
 */
export class VectorStore {
    /** Create a project-scoped vector store. */
    constructor(projectName = null) {
        const url = process.env.QDRANT_URL || "http://localhost:6333";
        this.client = new QdrantClient({ url, checkCompatibility: false });
        if (projectName) {
            this.collectionName = `faro_vectors_${projectName.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
        } else this.collectionName = null;
        this.vectorSize = VECTOR_DIMENSION;
        this._collectionEnsured = false;
    }

    /**
     * Ensure the Qdrant collection exists.
     */
    async ensureCollection() {
        // If already ensured this instance, skip immediately
        if (this._collectionEnsured) return;

        // If another call is already in progress, wait for it
        if (!this._ensurePromise) {
            this._ensurePromise = (async () => {
                let exists = false;
                try {
                    const collection = await this.client.getCollection(this.collectionName);
                    const vectors = collection.config?.params?.vectors;
                    if (!vectors || typeof vectors !== "object" || !vectors.dense || !collection.config?.params?.sparse_vectors?.bm25) {
                        throw new LegacyCollectionError(this.collectionName);
                    }
                    exists = true;
                } catch (_) {
                    if (_ instanceof LegacyCollectionError) throw _;
                    exists = false;
                }

                if (!exists) {
                    await this.client.createCollection(this.collectionName, {
                        vectors: { dense: { size: VECTOR_DIMENSION, distance: "Cosine" } },
                        sparse_vectors: { bm25: { modifier: "idf" } },
                    });
                    console.log(chalk.green(`\nCreated Qdrant collection: ${this.collectionName} (dim: ${VECTOR_DIMENSION})`));
                }

                this._collectionEnsured = true;
            })();
        }

        await this._ensurePromise;
    }

    /** Upsert dense and sparse vectors under Faro's stable chunk ID. */
    async add(chunk, vector, sparseVector = encodeDocument(`${chunk.name ?? ""} ${chunk.filePath ?? ""} ${chunk.content ?? ""}`)) {
        await this.ensureCollection();
        const pointId = Number(fnv1a(chunk.id) % (2n ** 53n));
        await this.client.upsert(this.collectionName, {
            wait: true,
            points: [
                {
                    id: pointId,
                    vector: { dense: vector, bm25: sparseVector },
                    payload: { chunk }
                }
            ]
        });
    }

    /** Search dense, sparse, or fused named vectors with the Qdrant Query API. */
    async search(queryVector, topK = 5, options = {}) {
        if (typeof options === "number") options = { mode: "dense", minScore: options };
        const mode = options.mode || "hybrid";
        const minScore = options.minScore ?? 0.01;
        try {
            const queryText = options.queryText ?? "";
            const sparseQuery = encodeQuery(queryText);
            const filter = options.filter;
            let params;
            if (mode === "dense") {
                params = { query: queryVector, using: "dense", limit: topK, score_threshold: minScore, with_payload: true };
            } else if (mode === "sparse") {
                params = { query: sparseQuery, using: "bm25", limit: topK, with_payload: true };
            } else {
                const prefetchLimit = Math.max(topK * 4, 20);
                params = { prefetch: [
                    { query: queryVector, using: "dense", limit: prefetchLimit },
                    { query: sparseQuery, using: "bm25", limit: prefetchLimit },
                ], query: { fusion: "rrf" }, limit: topK, with_payload: true };
            }
            if (filter) params.filter = filter;
            const response = await this.client.query(this.collectionName, params);

            // query() returns { points: [...] }, not a bare array
            return response.points.map(res => ({
                score: Math.round(res.score * 10000) / 10000,
                chunk: res.payload.chunk,
                mode,
            }));
        } catch (error) {
            console.error(chalk.red(`Search failed: ${error.message}`));
            return [];
        }
    }

    /**
     * Serialize and save vector store metadata to outputDir.
     *
     * @param {string} outputDir
     * @returns {Promise<void>}
     */
    async save(outputDir) {
        const storePath = path.join(outputDir, "qdrant_meta.json");
        await fs.ensureDir(outputDir);

        let totalPoints = 0;
        try {
            const info = await this.client.getCollection(this.collectionName);
            totalPoints = info.points_count || 0;
        } catch (error) {
            // Collection might not exist yet
        }

        await fs.writeJson(storePath, {
            collectionName: this.collectionName,
            totalPoints,
            timestamp: new Date().toISOString(),
            schemaVersion: 2,
            bm25: { avgDocLen: this.avgDocLen ?? 1, k1: 1.2, b: 0.75, tokenizerVersion: TOKENIZER_VERSION },
        }, { spaces: 2 });
    }

    /**
     * Load vector store metadata and verify collection exists.
     *
     * @param {string} outputDir
     * @returns {Promise<boolean>} - True if loaded successfully and exists
     */
    async load(outputDir) {
        const storePath = path.join(outputDir, "qdrant_meta.json");
        if (!(await fs.pathExists(storePath))) {
            return false;
        }

        let data;
        try {
            data = await fs.readJson(storePath);
        } catch {
            return false;
        }
        if (!/^faro_vectors_[a-z0-9_]+$/.test(data.collectionName ?? "")) return false;
        this.collectionName = data.collectionName;

        try {
            const result = await this.client.collectionExists(this.collectionName);
            if (!result.exists) return false;
            const info = await this.client.getCollection(this.collectionName);
            const vectors = info.config?.params?.vectors;
            const metadataValid = data.schemaVersion === 2 && data.bm25?.tokenizerVersion === TOKENIZER_VERSION;
            if (!metadataValid || !vectors?.dense || !info.config?.params?.sparse_vectors?.bm25) {
                console.warn(chalk.yellow(`Collection metadata is outdated. Run 'faro reindex <path>' to rebuild for hybrid search.`));
                return false;
            }
            this.avgDocLen = data.bm25.avgDocLen;
            return true;
        } catch (error) {
            return false;
        }
    }
}
