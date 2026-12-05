# Get started with Faro

Faro scans JavaScript and TypeScript repositories to produce Markdown documentation, Mermaid diagrams, an architecture report, and an optional semantic knowledge layer.

## Setup

1. Install Node.js 20 or newer and Docker.
2. Clone Faro, enter its directory, and install dependencies:

   ```bash
   npm install
   ```

3. Copy `.env.example` to `.env` and fill in `GOOGLE_API_KEY` and `GROQ_API_KEY`:

   ```bash
   cp .env.example .env
   ```

   `GOOGLE_API_KEY` enables Gemini embeddings for search and chat. `GROQ_API_KEY` enables chat, agent tasks, and optional `--ai` summaries. Set `QDRANT_URL` only if Qdrant is not at `http://localhost:6333`.

   Semantic chat caching is enabled by default. Set `SEMANTIC_CACHE_THRESHOLD` (default `0.92`) or `SEMANTIC_CACHE_TTL_HOURS` (default `168`) as needed. Use `SEMANTIC_CACHE_ENABLED=false` to disable it and `FARO_DEBUG=1` to log cache decisions.

   Search and chat use hybrid retrieval by default. Set `SEARCH_MODE=dense` or `SEARCH_MODE=sparse` to select one retrieval method.

4. Start Qdrant:

   ```bash
   docker compose up -d
   ```

5. Generate documentation and the knowledge layer:

   ```bash
   node src/index.js generate <projectPath>
   ```

   For Faro itself, use `node src/index.js generate ./`.

If `GOOGLE_API_KEY` or Qdrant is unavailable, Markdown, Mermaid graphs, and `ARCHITECTURE.md` still generate. Faro prints a yellow warning and skips the knowledge layer. Semantic search and chat need the knowledge layer; chat also needs `GROQ_API_KEY`. `--ai` summaries need `GROQ_API_KEY` but do not block the static docs when it is missing.

## Commands

```bash
node src/index.js generate <projectPath> [--ai]
node src/index.js reindex <projectPath> [--ai]
node src/index.js status
node src/index.js search "dependency graph" [-o outputDir] [-k topK]
node src/index.js search "buildAndSaveVectorStore" --mode sparse
node src/index.js eval [-o outputDir] [-k topK]
node src/index.js chat "How is the dependency graph built?" [-o outputDir]
node src/index.js chat [-o outputDir]
node src/index.js chat "<question>" --no-cache
node src/index.js cache stats [-o outputDir]
node src/index.js cache clear [-o outputDir]
node src/index.js agent <taskType> [targetFile] [-o outputDir]
```

`reindex` removes the project's existing Qdrant collection and rebuilds it. `status` shows the collection name, point count, and vector dimension. Interactive `chat` keeps recent user and assistant turns for the session.

Hybrid search needs Qdrant 1.10 or newer for its Query API. Pull a current image with `docker compose pull`, check the running server version at `http://localhost:6333/`, then run `node src/index.js reindex <projectPath>` to rebuild the named dense and BM25 vectors. The old collection schema is not compatible with hybrid search.

Standalone chat answers use a separate per-project Qdrant cache collection. Turns with conversation history bypass the cache. Use `chat --no-cache` for a one-off bypass, `cache stats` to inspect entries and hit rate, and `cache clear` to remove cached answers. Cache operations fail open when Qdrant is unavailable.

`eval` runs Faro's golden query set against dense, sparse, and hybrid modes, prints Recall@K and MRR metrics, and writes `output/eval_results.json`.

## Generated artifacts

`output/` contains per-file and per-folder Markdown, `ARCHITECTURE.md`, the interactive `dependencies.html`, and `classes.mermaid`. Open `dependencies.html` directly in a browser to search, navigate, and inspect the dependency graph. When the knowledge layer runs, the directory also contains `repository_index.json` and `qdrant_meta.json`; vectors and chunk payloads reside in Qdrant under `faro_vectors_<projectname>`.

## Stack

Faro uses Babel for `.js`, `.jsx`, `.ts`, and `.tsx` analysis, Gemini `gemini-embedding-001` via REST for 768-dimensional embeddings, Qdrant for vector storage, and Groq `openai/gpt-oss-20b` for language generation. Chat uses LangChain LCEL and a custom BaseRetriever for Faro's Qdrant payload.
