/** Compute a stable 64-bit FNV-1a hash for a string. */
export function fnv1a(value) {
    let hash = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(value, "utf8")) {
        hash ^= BigInt(byte);
        hash = BigInt.asUintN(64, hash * 0x100000001b3n);
    }
    return hash;
}

/** Compute a stable unsigned 32-bit FNV-1a hash for sparse term indices. */
export function fnv1a32(value) {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(value, "utf8")) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}
