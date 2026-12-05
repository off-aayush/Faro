import test from "node:test";
import assert from "node:assert/strict";
import { QdrantClient } from "@qdrant/js-client-rest";
import { VectorStore } from "../src/knowledge/vectorStore.js";
import { encodeDocument, buildSparseText } from "../src/knowledge/sparseEncoder.js";

test("Qdrant sparse and hybrid retrieval returns an exact identifier", async t => {
    const client = new QdrantClient({ url: process.env.QDRANT_URL || "http://localhost:6333", checkCompatibility: false });
    try { await client.getCollections(); }
    catch { t.skip("Qdrant is unreachable; hybrid retrieval integration test skipped."); return; }
    const name = `faro_test_${Date.now()}`;
    try {
        await client.createCollection(name, {
            vectors: { dense: { size: 3, distance: "Cosine" } },
            sparse_vectors: { bm25: { modifier: "idf" } },
        });
        const store = new VectorStore();
        store.collectionName = name;
        await client.upsert(name, { wait: true, points: [{
            id: 1,
            vector: { dense: [1, 0, 0], bm25: encodeDocument(buildSparseText({ name: "buildAndSaveVectorStore", filePath: "src/knowledge/searchEngine.js", content: "buildAndSaveVectorStore" }), { avgDocLen: 5 }) },
            payload: { chunk: { id: "fixture", type: "function", filePath: "src/knowledge/searchEngine.js", content: "buildAndSaveVectorStore" } },
        }] });
        const sparse = await store.search([1, 0, 0], 1, { mode: "sparse", queryText: "buildAndSaveVectorStore" });
        assert.equal(sparse[0]?.chunk.filePath, "src/knowledge/searchEngine.js");
        const hybrid = await store.search([1, 0, 0], 1, { mode: "hybrid", queryText: "buildAndSaveVectorStore" });
        assert.equal(hybrid[0]?.chunk.filePath, "src/knowledge/searchEngine.js");
    } finally {
        try { await client.deleteCollection(name); } catch {}
    }
});
