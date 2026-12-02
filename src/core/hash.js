/** Compute a stable 64-bit FNV-1a hash for a string. */
export function fnv1a(value) {
    let hash = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(value, "utf8")) {
        hash ^= BigInt(byte);
        hash = BigInt.asUintN(64, hash * 0x100000001b3n);
    }
    return hash;
}
