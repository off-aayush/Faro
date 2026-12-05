# Faro

Faro is a Repository Intelligence Platform for JavaScript and TypeScript projects. It turns source code into a `ProjectModel`, then generates Markdown documentation, Mermaid diagrams, architecture metrics, and an optional semantic knowledge layer for search and chat.

## Quickstart

Requires Node.js 20 or newer and Docker.

```bash
npm install
cp .env.example .env
# Fill in GOOGLE_API_KEY and GROQ_API_KEY in .env
docker compose up -d
node src/index.js generate ./
node src/index.js search "dependency graph"
node src/index.js search "buildAndSaveVectorStore" --mode sparse
node src/index.js eval
node src/index.js chat
node src/index.js chat "How are embeddings generated?" --no-cache
node src/index.js cache stats
```

Documentation and graphs still generate if the Google key or Qdrant is unavailable. Search and chat require the knowledge layer; chat also requires the Groq key. See [GetStarted.md](GetStarted.md) for setup and command details.

## Architecture

```mermaid
flowchart LR
  CLI --> Loader[ProjectLoader]
  Loader --> Scanner[JS / JSX / TS / TSX scanner]
  Loader --> Babel[Babel parser and analyzers]
  Babel --> Model[ProjectModel]
  Model --> Docs[Markdown / Mermaid / architecture report]
  Model --> Index[Semantic chunks]
  Index --> Gemini[Gemini embeddings]
  Gemini --> Qdrant[Qdrant project collection]
  Qdrant --> Search[Semantic search]
  Qdrant --> Retriever[Custom BaseRetriever]
  Retriever --> LCEL[LangChain LCEL chat]
  LCEL --> Groq[Groq model]
```

The documentation stage runs for every generate command. The knowledge stage runs when `GOOGLE_API_KEY` is set and Qdrant is reachable. `reindex <projectPath>` rebuilds that project's collection; repeated `generate` runs use deterministic chunk point IDs.

Search and chat default to `SEARCH_MODE=hybrid`; choose `dense` or `sparse` with `faro search --mode`. Hybrid retrieval requires Qdrant 1.10+ Query API support. Run `docker compose pull`, check the server version at `http://localhost:6333/`, and run `faro reindex <projectPath>` after upgrading to the schema-v2 named dense/BM25 vectors. `faro eval` compares Recall@K and MRR across retrieval modes and writes `output/eval_results.json`.

## Tech stack

| Area | Technology |
|---|---|
| Static analysis | Babel parser and traverse, glob, graphlib |
| Embeddings | Google Gemini `gemini-embedding-001` via REST (v1beta), 768 dimensions |
| Vector database | Qdrant with project-specific collections and deterministic upsert IDs |
| LLM | Groq SDK, `openai/gpt-oss-20b` (`GROQ_MODEL` in `groqClient.js`) |
| Chat | LangChain LCEL, `@langchain/groq`, custom `BaseRetriever` |
| CLI | Commander and chalk |
| Runtime | Node.js >=20, ES Modules |

## CLI

```text
generate <projectPath> [--ai]
reindex <projectPath> [--ai]
status
search <query> [-o outputDir] [-k topK]
search <query> [-m, --mode <hybrid|dense|sparse>]
eval [-o outputDir] [-k topK]
chat [query] [-o outputDir]
chat [query] --no-cache [-o outputDir]
cache stats [-o outputDir]
cache clear [-o outputDir]
agent <taskType> [targetFile] [-o outputDir]
```

Standalone chat answers are cached semantically in a separate per-project Qdrant collection. Follow-up turns with history bypass caching. Configure `SEMANTIC_CACHE_ENABLED=true`, `SEMANTIC_CACHE_THRESHOLD=0.92`, and `SEMANTIC_CACHE_TTL_HOURS=168` in `.env`; `FARO_DEBUG=1` logs hit/miss decisions. Use `--no-cache` to bypass a chat request, `faro cache stats` to see counts and hit rate, and `faro cache clear` to empty the answer cache. Cache failures do not interrupt chat.

Set `SEARCH_MODE=hybrid` (default), `dense`, or `sparse` in `.env`. Hybrid uses dense Gemini embeddings plus client-side code-aware BM25 vectors and server-side RRF; fused RRF scores are not cosine percentages.

Agent task types are `refactor`, `test`, `readme`, `review`, `impact`, and `quality`. Generated files go to `output/` by default. The local `qdrant_meta.json` records which Qdrant collection contains the knowledge layer.
