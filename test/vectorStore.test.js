import test from "node:test";
import assert from "node:assert/strict";
import { VectorStore, LegacyCollectionError } from "../src/knowledge/vectorStore.js";
import { TOKENIZER_VERSION } from "../src/knowledge/sparseEncoder.js";

test("query modes build named dense, sparse, and RRF requests", async () => {
    const store = new VectorStore("test");
    const calls = [];
    store.client.query = async (_collection, params) => { calls.push(params); return { points: [] }; };
    await store.search([0.1], 3, { mode: "dense", queryText: "identifier", minScore: 0.4 });
    assert.equal(calls[0].using, "dense");
    assert.equal(calls[0].score_threshold, 0.4);
    await store.search([0.1], 3, { mode: "sparse", queryText: "identifier" });
    assert.equal(calls[1].using, "bm25");
    assert.equal("score_threshold" in calls[1], false);
    await store.search([0.1], 3, { mode: "hybrid", queryText: "identifier" });
    assert.deepEqual(calls[2].query, { fusion: "rrf" });
    assert.deepEqual(calls[2].prefetch.map(item => item.limit), [20, 20]);
    assert.equal("score_threshold" in calls[2], false);
});

test("legacy schema is rejected with a reindex instruction", async () => {
    const store = new VectorStore("legacy");
    store.client.getCollection = async () => ({ config: { params: { vectors: { size: 768, distance: "Cosine" } } } });
    await assert.rejects(store.ensureCollection(), error => error instanceof LegacyCollectionError && /faro reindex/.test(error.message));
});

test("load rejects a tokenizer version mismatch", async () => {
    const store = new VectorStore();
    store.client.collectionExists = async () => ({ exists: true });
    store.client.getCollection = async () => ({ config: { params: { vectors: { dense: { size: 768 } }, sparse_vectors: { bm25: {} } } } });
    const fs = await import("fs-extra");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.default.mkdtemp(path.default.join(os.default.tmpdir(), "faro-schema-"));
    try {
        await fs.default.writeJson(path.default.join(dir, "qdrant_meta.json"), {
            collectionName: "faro_vectors_fixture", schemaVersion: 2,
            bm25: { avgDocLen: 5, tokenizerVersion: TOKENIZER_VERSION + 1 },
        });
        assert.equal(await store.load(dir), false);
    } finally { await fs.default.remove(dir); }
});
