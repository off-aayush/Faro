import fs from "fs-extra";
import path from "path";
import chalk from "chalk";
import { generateEmbedding } from "./embeddingGenerator.js";
import { VectorStore } from "./vectorStore.js";

const MODES = ["dense", "sparse", "hybrid"];
const TYPES = ["identifier", "conceptual", "mixed"];

function metrics(rows, mode, topK, type = null) {
    const selected = type ? rows.filter(row => row.type === type) : rows;
    if (!selected.length) return { recall: 0, mrr: 0 };
    let recalled = 0;
    let reciprocalRank = 0;
    for (const row of selected) {
        const hits = row.results[mode].map(result => result.chunk.filePath);
        if (row.expectedFiles.some(file => hits.slice(0, topK).includes(file))) recalled++;
        const rank = hits.findIndex(file => row.expectedFiles.includes(file));
        if (rank >= 0 && rank < topK) reciprocalRank += 1 / (rank + 1);
    }
    return { recall: recalled / selected.length, mrr: reciprocalRank / selected.length };
}

/** Run dense, sparse, and hybrid retrieval against the bundled golden queries. */
export async function runEvaluation(outputDir = "output", topK = 5) {
    const store = new VectorStore();
    if (!(await store.load(outputDir))) throw new Error("Hybrid schema unavailable. Run 'faro reindex <path>' first.");
    const goldPath = path.resolve("eval/golden.json");
    const golden = await fs.readJson(goldPath);
    const rows = [];
    for (let index = 0; index < golden.length; index++) {
        const item = golden[index];
        const vector = await generateEmbedding(item.query, 3, "RETRIEVAL_QUERY");
        const results = {};
        for (const mode of MODES) results[mode] = await store.search(vector, topK, { mode, queryText: item.query });
        rows.push({ ...item, results });
        if (index + 1 < golden.length && (index + 1) % 20 === 0) await new Promise(resolve => setTimeout(resolve, 1500));
    }

    const summary = Object.fromEntries(MODES.map(mode => [mode, {
        ...metrics(rows, mode, topK),
        byType: Object.fromEntries(TYPES.map(type => [type, metrics(rows, mode, topK, type).recall])),
    }]));
    const output = { topK, queryCount: rows.length, summary, results: rows.map(({ query, expectedFiles, type, results }) => ({ query, expectedFiles, type, results })) };
    await fs.ensureDir(outputDir);
    await fs.writeJson(path.join(outputDir, "eval_results.json"), output, { spaces: 2 });
    console.log(chalk.bold.cyan(`\nRetrieval evaluation (Recall@${topK}, MRR)`));
    console.log(chalk.cyan("Mode     Recall@K   MRR      Identifier  Conceptual  Mixed"));
    for (const mode of MODES) {
        const row = summary[mode];
        console.log(chalk.white(`${mode.padEnd(8)} ${(row.recall * 100).toFixed(1).padStart(6)}%   ${row.mrr.toFixed(3)}   ${(row.byType.identifier * 100).toFixed(0).padStart(6)}%      ${(row.byType.conceptual * 100).toFixed(0).padStart(6)}%      ${(row.byType.mixed * 100).toFixed(0).padStart(4)}%`));
    }
    console.log(chalk.dim(`Wrote ${path.join(outputDir, "eval_results.json")}`));
    return output;
}
