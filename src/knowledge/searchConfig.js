import chalk from "chalk";

const MODES = new Set(["hybrid", "dense", "sparse"]);

/** Validate SEARCH_MODE and return its configured retrieval mode. */
export function getSearchMode(env = process.env) {
    const mode = (env.SEARCH_MODE || "hybrid").toLowerCase();
    if (MODES.has(mode)) return mode;
    if (env.FARO_DEBUG) console.warn(chalk.dim(`[search] Invalid SEARCH_MODE '${env.SEARCH_MODE}'; using hybrid`));
    return "hybrid";
}
