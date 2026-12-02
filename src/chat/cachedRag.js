import chalk from "chalk";
import { streamRAGAnswer } from "./ragChain.js";
import { generateEmbedding, EmbeddingError } from "../knowledge/embeddingGenerator.js";
import { createSemanticCacheForOutput, getSemanticCacheConfig } from "../knowledge/semanticCache.js";
import { VectorStore } from "../knowledge/vectorStore.js";

/** Stream standalone RAG answers through the fail-open semantic answer cache. */
export async function* streamCachedRAGAnswer(question, outputDir = "output", history = [], options = {}) {
    const runRag = options.streamRAG ?? streamRAGAnswer;
    const config = getSemanticCacheConfig();
    const hasPriorTurns = history.some(turn => turn.role === "user" || turn.role === "assistant");
    const bypass = !config.enabled || options.noCache || hasPriorTurns || !String(question ?? "").trim();
    if (bypass) {
        yield* await runRag(question, outputDir, history);
        return;
    }

    const cache = options.cache ?? await createSemanticCacheForOutput(outputDir, options.projectName);
    let queryVector;
    try {
        queryVector = options.embed ? await options.embed(question, "RETRIEVAL_QUERY") : await generateEmbedding(question, 3, "RETRIEVAL_QUERY");
    } catch (error) {
        if (!(error instanceof EmbeddingError)) throw error;
        yield* await runRag(question, outputDir, history);
        return;
    }

    const lookup = await cache.lookup(question, queryVector);
    if (lookup.hit) {
        options.onMeta?.({ cached: true, similarity: lookup.similarity, matchedQuestion: lookup.matchedQuestion });
        const answer = lookup.answer;
        for (let index = 0; index < answer.length; index += 48) yield answer.slice(index, index + 48);
        return;
    }

    let chunkCount = 0;
    try {
        if (options.retrievalCount !== undefined) chunkCount = options.retrievalCount;
        else {
            const store = new VectorStore();
            if (await store.load(outputDir)) chunkCount = (await store.search(queryVector, 5)).length;
        }
    } catch (error) {
        if (process.env.FARO_DEBUG) console.warn(chalk.dim(`[semantic-cache] retrieval count unavailable: ${error.message}`));
    }
    const stream = await runRag(question, outputDir, history);
    let answer = "";
    try {
        for await (const token of stream) {
            answer += token;
            yield token;
        }
    } catch (error) {
        throw error;
    }
    if (chunkCount > 0 && answer.trim() && !/no direct vector matches/i.test(answer)) {
        await cache.store(question, queryVector, answer, { chunkCount });
    }
}
