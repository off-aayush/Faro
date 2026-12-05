import test from "node:test";
import assert from "node:assert/strict";
import { streamCachedRAGAnswer } from "../src/chat/cachedRag.js";

test("history and no-cache bypass embedding and cache operations", async () => {
    let ragCalls = 0;
    const runRag = async function* () { ragCalls++; yield "answer"; };
    const history = await Array.fromAsync(streamCachedRAGAnswer("follow up", "output", [{ role: "user", content: "first" }], { streamRAG: runRag }));
    const bypass = await Array.fromAsync(streamCachedRAGAnswer("question", "output", [], { noCache: true, streamRAG: runRag }));
    assert.deepEqual(history, ["answer"]);
    assert.deepEqual(bypass, ["answer"]);
    assert.equal(ragCalls, 2);
});

test("miss caches only after a completed non-empty stream with retrieved chunks", async () => {
    let stored = 0;
    const cache = { lookup: async () => ({ hit: false }), store: async () => { stored++; } };
    const runRag = async function* () { yield "completed "; yield "answer"; };
    const answer = await Array.fromAsync(streamCachedRAGAnswer("question", "output", [], {
        cache, embed: async () => [1, 0], streamRAG: runRag, retrievalCount: 2,
    }));
    assert.deepEqual(answer, ["completed ", "answer"]);
    assert.equal(stored, 1);
    await Array.fromAsync(streamCachedRAGAnswer("empty", "output", [], {
        cache, embed: async () => [1, 0], streamRAG: async function* () { yield "  "; }, retrievalCount: 2,
    }));
    assert.equal(stored, 1);
});
