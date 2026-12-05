import { BaseRetriever } from "@langchain/core/retrievers";
import { Document } from "@langchain/core/documents";
import { generateEmbedding } from "./embeddingGenerator.js";
import { VectorStore } from "./vectorStore.js";
import { getSearchMode } from "./searchConfig.js";

/**
 * Custom LangChain retriever that queries Qdrant directly and correctly maps
 * Faro's payload schema ({ chunk: {...} }) to LangChain Documents.
 *
 * @langchain/qdrant's built-in retriever expects { pageContent, metadata } in
 * the point payload, but Faro stores { chunk } — so we bypass it entirely.
 */
class FaroQdrantRetriever extends BaseRetriever {
    lc_namespace = ["faro", "retrievers"];

    constructor(options = {}) {
        super();
        if (!options.collectionName) throw new Error("A project collection name is required for retrieval.");
        this.collectionName = options.collectionName;
        this.store = new VectorStore();
        this.store.collectionName = this.collectionName;
        this.topK = options.topK ?? 5;
        this.filter = options.filter ?? null;
        this.minScore = options.minScore ?? 0.01;
        this.mode = options.mode || getSearchMode();
    }

    async _getRelevantDocuments(query) {
        const queryVector = await generateEmbedding(query, 3, "RETRIEVAL_QUERY");

        const results = await this.store.search(queryVector, this.topK, {
            mode: this.mode, queryText: query, minScore: this.minScore, filter: this.filter,
        });

        return results.map((hit) => {
            const chunk = hit.chunk ?? {};
            return new Document({
                pageContent: chunk.content ?? "",
                metadata: {
                    chunk,
                    score: hit.score,
                    id: chunk.id,
                },
            });
        });
    }
}

/** Build Faro's Qdrant-backed LangChain retriever. */
export function buildFaroRetriever(options = {}) {
    return new FaroQdrantRetriever(options);
}

/** Build Faro's retriever with a Qdrant payload filter. */
export function buildFaroRetrieverWithFilter(filter, options = {}) {
    return new FaroQdrantRetriever({ ...options, filter });
}
