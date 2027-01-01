// Paths by their content.

import type { PathData } from "./doc";

/** Where `hashPath` leaves its two hashes. */
export let pathHashA = 0, pathHashB = 0;

/** FNV-1a over a path's verbs and point bits, twice with different seeds. */
export function hashPath(d: PathData): void {
    const bits = new Uint32Array(d.points.buffer, d.points.byteOffset, d.points.length);
    let a = 0x811c9dc5, b = 0x01000193 ^ d.points.length;
    for (let i = 0; i < d.verbs.length; i++) {
        a = Math.imul(a ^ d.verbs[i], 0x01000193);
        b = Math.imul(b ^ d.verbs[i], 0x5bd1e995);
    }
    for (let i = 0; i < bits.length; i++) {
        a = Math.imul(a ^ bits[i], 0x01000193);
        a ^= a >>> 15;
        b = Math.imul(b ^ bits[i], 0x5bd1e995);
        b ^= b >>> 13;
    }
    pathHashA = a >>> 0;
    pathHashB = b >>> 0;
}

/** A path by its content. */
export function pathKey(d: PathData): string {
    hashPath(d);
    return `${d.verbs.length}:${d.points.length}:${pathHashA}:${pathHashB}`;
}
