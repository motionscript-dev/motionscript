import type { PathData } from "../../doc";

/** One path of them all. */
export function merge(paths: PathData[]): PathData {
    if (paths.length === 1) return paths[0];
    const verbs = new Uint8Array(paths.reduce((n, p) => n + p.verbs.length, 0));
    const points = new Float32Array(paths.reduce((n, p) => n + p.points.length, 0));
    let v = 0, q = 0;
    for (const p of paths) {
        verbs.set(p.verbs, v); v += p.verbs.length;
        points.set(p.points, q); q += p.points.length;
    }
    return { verbs, points };
}
