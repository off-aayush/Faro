import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, encodeDocument, encodeQuery, computeAvgDocLen } from "../src/knowledge/sparseEncoder.js";

test("tokenizer splits code identifiers and retains full identifiers", () => {
    const tokens = tokenize("parseHTTPResponse PascalCase snake_case useEffect const x 1");
    for (const token of ["parse", "http", "response", "parsehttpresponse", "pascal", "case", "snake", "case", "snake_case", "use", "effect"]) assert(tokens.includes(token));
    assert(!tokens.includes("const"));
    assert(!tokens.includes("x"));
    assert(!tokens.includes("1"));
});

test("sparse encoders are deterministic, unique, sorted, and apply BM25 TF saturation", () => {
    const encoded = encodeDocument("alpha alpha beta", { avgDocLen: 3 });
    const sorted = [...encoded.indices].sort((a, b) => a - b);
    assert.deepEqual(encoded.indices, sorted);
    assert.equal(new Set(encoded.indices).size, encoded.indices.length);
    assert.deepEqual(encoded, encodeDocument("alpha alpha beta", { avgDocLen: 3 }));
    const alpha = encodeQuery("alpha").indices[0];
    const alphaValue = encoded.values[encoded.indices.indexOf(alpha)];
    const expected = (2 * 2.2) / (2 + 1.2);
    assert(Math.abs(alphaValue - expected) < 1e-9);
    assert.deepEqual(encodeQuery("beta beta"), { indices: encodeQuery("beta").indices, values: [1] });
});

test("longer documents normalize term scores downward", () => {
    const short = encodeDocument("alpha", { avgDocLen: 1 });
    const long = encodeDocument(`alpha ${"filler ".repeat(9)}`, { avgDocLen: 1 });
    assert(short.values[short.indices.indexOf(encodeQuery("alpha").indices[0])] > long.values[long.indices.indexOf(encodeQuery("alpha").indices[0])]);
    assert.equal(computeAvgDocLen([{ name: "one", filePath: "a.js", content: "alpha" }]), 4);
});
