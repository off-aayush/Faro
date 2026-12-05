#!/usr/bin/env node

import { Command } from "commander";
import { loadProject } from "../core/ProjectLoader.js";
import { generateDocumentation, canGenerateKnowledge } from "../core/DocumentationEngine.js";
import { searchRepository, displaySearchResults } from "../knowledge/searchEngine.js";
import { askRepository, startInteractiveChat } from "../chat/chatEngine.js";
import { executeAgentTask } from "../agent/agentEngine.js";
import chalk from "chalk";
import { createSemanticCacheForOutput } from "../knowledge/semanticCache.js";
import { getSearchMode } from "../knowledge/searchConfig.js";
import fs from "fs-extra";
import { runEvaluation } from "../knowledge/evaluate.js";
import { LegacyCollectionError } from "../knowledge/vectorStore.js";

export async function startCLI() {
    const program = new Command();

    program
        .name("faro")
        .description("Repository Intelligence Platform & Technical Documentation Generator")
        .version("1.0.0");

    program
        .command("generate <projectPath>", { isDefault: true })
        .description("Generate technical documentation & repository knowledge store")
        .option("--ai", "Generate AI narrative summaries using Groq (requires GROQ_API_KEY)")
        .action(async (projectPath, options) => {
            const project = await loadProject(projectPath);
            try { await generateDocumentation(project, "output", options); }
            catch (error) {
                if (!(error instanceof LegacyCollectionError)) throw error;
                console.error(chalk.yellow(error.message));
            }
        });
        
    program
        .command("reindex <projectPath>")
        .description("Force a full re-embedding and re-upsert into Qdrant")
        .option("--ai", "Generate AI narrative summaries using Groq (requires GROQ_API_KEY)")
        .action(async (projectPath, options) => {
            const project = await loadProject(projectPath);
            if (await canGenerateKnowledge(project.projectName)) {
                const { VectorStore } = await import("../knowledge/vectorStore.js");
                const store = new VectorStore(project.projectName);
                const exists = await store.client.collectionExists(store.collectionName);
                if (exists.exists) await store.client.deleteCollection(store.collectionName);
            }
            try { await generateDocumentation(project, "output", options); }
            catch (error) {
                if (!(error instanceof LegacyCollectionError)) throw error;
                console.error(chalk.yellow(error.message));
            }
        });
        
    program
        .command("status")
        .description("Check Qdrant vector database status")
        .action(async () => {
            const { VectorStore } = await import("../knowledge/vectorStore.js");
            const store = new VectorStore();
            const loaded = await store.load("output");
            if (loaded) {
                try {
                    const info = await store.client.getCollection(store.collectionName);
                    console.log(chalk.green(`Qdrant Status: Connected`));
                    console.log(chalk.cyan(`Collection Name: ${store.collectionName}`));
                    console.log(chalk.cyan(`Points Count: ${info.points_count}`));
                    console.log(chalk.cyan(`Vector Dimension: ${info.config.params.vectors.dense.size}`));
                    const metadata = await fs.readJson("output/qdrant_meta.json");
                    const vectorNames = Object.keys(info.config.params.vectors ?? {});
                    const sparseNames = Object.keys(info.config.params.sparse_vectors ?? {});
                    console.log(chalk.cyan(`Schema Version: ${metadata.schemaVersion ?? "legacy"}`));
                    console.log(chalk.cyan(`Vector Names: ${[...vectorNames, ...sparseNames].join(", ")}`));
                    console.log(chalk.cyan(`Indexed Vectors: ${info.points_count * (vectorNames.length + sparseNames.length)}`));
                    console.log(chalk.cyan(`BM25 Average Document Length: ${metadata.bm25?.avgDocLen ?? "unknown"}`));
                } catch(err) {
                    console.log(chalk.red(`Failed to fetch Qdrant collection info: ${err.message}`));
                }
            } else {
                console.log(chalk.red(`Qdrant vector store not initialized or missing.`));
            }
        });

    program
        .command("search <query>")
        .description("Perform semantic vector search over the repository knowledge store")
        .option("-o, --output <outputDir>", "Path to output directory containing qdrant_meta.json", "output")
        .option("-k, --top <topK>", "Number of top search results to return", "5")
        .option("-m, --mode <mode>", "Retrieval mode: hybrid, dense, or sparse", getSearchMode())
        .action(async (query, options) => {
            const results = await searchRepository(query, options.output, parseInt(options.top, 10), { mode: options.mode });
            displaySearchResults(query, results);
        });

    program.command("eval").description("Evaluate dense, sparse, and hybrid retrieval")
        .option("-o, --output <outputDir>", "Output directory containing the Qdrant index", "output")
        .option("-k, --top <topK>", "Recall and MRR cutoff", "5")
        .action(async options => {
            try { await runEvaluation(options.output, parseInt(options.top, 10)); }
            catch (error) { console.error(chalk.red(error.message)); }
        });

    program
        .command("chat [query]")
        .description("Ask the Faro AI assistant about your codebase. Omit query for interactive REPL mode.")
        .option("-o, --output <outputDir>", "Path to output directory containing qdrant_meta.json", "output")
        .option("--no-cache", "Bypass semantic answer caching")
        .action(async (query, options) => {
            if (query) {
                // Single-shot mode
                await askRepository(query, options.output, { noCache: options.cache === false });
            } else {
                // Interactive REPL mode
                await startInteractiveChat(options.output, { noCache: options.cache === false });
            }
        });

    const cache = program.command("cache").description("Manage semantic chat answer cache");
    cache.command("stats").description("Show semantic cache statistics")
        .option("-o, --output <outputDir>", "Output directory containing cache metadata", "output")
        .action(async options => {
            const stats = await (await createSemanticCacheForOutput(options.output)).stats();
            const store = await createSemanticCacheForOutput(options.output);
            console.log(chalk.cyan(`Collection: ${store.collectionName}`));
            console.log(chalk.cyan(`Entries: ${stats.entries}`));
            console.log(chalk.cyan(`Hits: ${stats.hits}`));
            console.log(chalk.cyan(`Misses: ${stats.misses}`));
            console.log(chalk.cyan(`Hit rate: ${(stats.hitRate * 100).toFixed(1)}%`));
            console.log(chalk.cyan(`Threshold: ${stats.threshold}`));
            console.log(chalk.cyan(`TTL: ${stats.ttlHours} hours`));
        });
    cache.command("clear").description("Clear semantic chat answer cache")
        .option("-o, --output <outputDir>", "Output directory containing cache metadata", "output")
        .action(async options => {
            await (await createSemanticCacheForOutput(options.output)).clear();
            console.log(chalk.green("Semantic cache cleared."));
        });

    program
        .command("agent <taskType> [targetFile]")
        .description("Run a repository engineering agent task (refactor, test, readme, review, impact, quality)")
        .option("-o, --output <outputDir>", "Path to output directory containing knowledge store", "output")
        .action(async (taskType, targetFile, options) => {
            try {
                await executeAgentTask(taskType, targetFile, options.output);
            } catch (err) {
                console.error(chalk.red(`\n  Error: ${err.message}\n`));
                process.exit(1);
            }
        });

    await program.parseAsync();
}

