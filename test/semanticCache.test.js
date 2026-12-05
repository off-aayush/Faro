import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { fnv1a } from "../src/core/hash.js";
import { getSemanticCacheConfig, normalizeCacheQuestion, SemanticCache } from "../src/knowledge/semanticCache.js";

test("question normalization preserves identifier case and collapses whitespace", () => {
    assert.equal(normalizeCacheQuestion("  getUser  ById\n ( id ) "), "getUser ById ( id )");
});

test("fingerprint-based deterministic IDs are stable and distinct", () => {
    const id = value => Number(fnv1a(value) % (2n ** 53n));
    assert.equal(id("fingerprint:question"), id("fingerprint:question"));
    assert.notEqual(id("fingerprint:question"), id("new-fingerprint:question"));
});

test("environment settings clamp values and use defaults for invalid numbers", () => {
    const config = getSemanticCacheConfig({ SEMANTIC_CACHE_THRESHOLD: "2", SEMANTIC_CACHE_TTL_HOURS: "bad" });
    assert.equal(config.threshold, 1);
    assert.equal(config.ttlHours, 168);
});

test("lookup filters fingerprint and TTL and records hit/miss stats", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "faro-cache-"));
    try {
        await fs.writeFile(path.join(outputDir, "repository_index.json"), "[]");
        const cache = new SemanticCache({ projectName: "fixture", outputDir, threshold: 0.92 });
        cache.ensureCollection = async () => true;
        const queries = [];
        cache.client.query = async (_collection, params) => {
            queries.push(params);
            return { points: params.score_threshold ? [{ score: 0.95, payload: { answer: "cached", question: "original" } }] : [] };
        };
        const hit = await cache.lookup("similar", [1, 0]);
        assert.equal(hit.hit, true);
        assert.equal(hit.answer, "cached");
        assert(queries[0].filter.must.some(condition => condition.key === "indexFingerprint"));
        assert(queries[0].filter.must.some(condition => condition.key === "createdAt"));
        cache.client.query = async () => ({ points: [] });
        assert.equal((await cache.lookup("miss", [0, 1])).hit, false);
        const stats = await cache.stats();
        assert.equal(stats.hits, 1);
        assert.equal(stats.misses, 1);
        assert.equal(stats.hitRate, 0.5);
    } finally { await fs.remove(outputDir); }
});

test("cache methods fail open when Qdrant throws and empty answers are skipped", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "faro-cache-"));
    try {
        await fs.writeFile(path.join(outputDir, "repository_index.json"), "[]");
        const cache = new SemanticCache({ projectName: "fixture", outputDir });
        cache.client.getCollection = async () => { throw new Error("offline"); };
        cache.client.createCollection = async () => { throw new Error("offline"); };
        assert.deepEqual(await cache.lookup("q", [1]), { hit: false });
        await cache.store("q", [1], "   ");
        await cache.clear();
        await cache.purgeStale();
        assert.equal((await cache.stats()).entries, 0);
    } finally { await fs.remove(outputDir); }
});
