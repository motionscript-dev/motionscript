/** Two directed edges a pair, `2k` and `2k + 1`, each the other's way back. */
export interface CutEdges {
    count: number;
    from: Int32Array;
    to: Int32Array;
    /** The same both ways. */
    cost: Float32Array;
}

/**
 * Which side of the cheapest cut each node is on: 1 with the source, 0 with the sink. `pull` above 0 is what it costs to put
 * a node on the sink's side, below 0 on the source's. Boykov and Kolmogorov's max-flow, "An experimental comparison of
 * min-cut/max-flow algorithms for energy minimization in vision" (2004).
 */
export function minCut(pull: Float64Array, { count, from, to, cost }: CutEdges): Uint8Array {
    const n = pull.length, first = new Int32Array(n).fill(-1), next = new Int32Array(2 * count), head = new Int32Array(2 * count), left = new Float64Array(2 * count);
    for (let k = 0; k < count; k++) {
        const there = 2 * k, back = there + 1;
        head[there] = to[k]; next[there] = first[from[k]]; first[from[k]] = there;
        head[back] = from[k]; next[back] = first[to[k]]; first[to[k]] = back;
        left[there] = left[back] = cost[k];
    }
    const rest = Float64Array.from(pull), tree = new Int8Array(n), parent = new Int32Array(n).fill(NONE), stamp = new Int32Array(n), depth = new Int32Array(n), queued = new Uint8Array(n);
    let queue: number[] = [], at = 0, time = 0;
    const orphans: number[] = [];
    const push = (i: number) => { if (!queued[i]) { queued[i] = 1; queue.push(i); } };
    const cutOff = (i: number) => { parent[i] = NONE; orphans.push(i); };
    for (let i = 0; i < n; i++) if (rest[i] !== 0) { tree[i] = rest[i] > 0 ? 1 : -1; parent[i] = ROOT; depth[i] = 1; push(i); }

    /** An edge from the source's tree into the sink's, or −1. */
    const grow = (): number => {
        while (at < queue.length) {
            const i = queue[at];
            if (tree[i] !== 0) for (let e = first[i]; e >= 0; e = next[e]) {
                if (left[tree[i] > 0 ? e : e ^ 1] <= LEAST) continue;
                const j = head[e];
                if (tree[j] === 0) {
                    tree[j] = tree[i]; parent[j] = e ^ 1; stamp[j] = stamp[i]; depth[j] = depth[i] + 1;
                    push(j);
                } else if (tree[j] !== tree[i]) return tree[i] > 0 ? e : e ^ 1;
                else if (stamp[j] <= stamp[i] && depth[j] > depth[i] + 1) { parent[j] = e ^ 1; stamp[j] = stamp[i]; depth[j] = depth[i] + 1; }
            }
            queued[i] = 0;
            if (++at > 1e6) { queue = queue.slice(at); at = 0; }
        }
        return -1;
    };
    /** From `i` to its root: the least that is left on the way, or that much taken from it. */
    const along = (i: number, side: 1 | -1, take: number | null): number => {
        let least = Infinity;
        for (;;) {
            const e = parent[i];
            if (e === ROOT) {
                if (take === null) return Math.min(least, side * rest[i]);
                rest[i] -= side * take;
                if (side * rest[i] <= LEAST) { rest[i] = 0; cutOff(i); }
                return 0;
            }
            const down = side > 0 ? e ^ 1 : e, up = head[e];
            if (take === null) least = Math.min(least, left[down]);
            else {
                left[down] -= take; left[down ^ 1] += take;
                if (left[down] <= LEAST) { left[down] = 0; cutOff(i); }
            }
            i = up;
        }
    };
    /** How deep `j` is if it still hangs from a root. */
    const depthOf = (j: number): number => {
        let deep = 0;
        for (let k = j; ; k = head[parent[k]]) {
            if (stamp[k] === time) return deep + depth[k];
            deep++;
            if (parent[k] === ROOT) { stamp[k] = time; depth[k] = 1; return deep; }
            if (parent[k] === NONE) return Infinity;
        }
    };
    const adopt = (i: number) => {
        let best = NONE, least = Infinity;
        for (let e = first[i]; e >= 0; e = next[e]) {
            const j = head[e];
            if (tree[j] !== tree[i] || left[tree[i] > 0 ? e ^ 1 : e] <= LEAST) continue;
            let deep = depthOf(j);
            if (deep === Infinity) continue;
            if (deep < least) { least = deep; best = e; }
            for (let k = j; stamp[k] !== time; k = head[parent[k]]) { stamp[k] = time; depth[k] = deep--; }
        }
        if (best !== NONE) { parent[i] = best; stamp[i] = time; depth[i] = least + 1; return; }
        for (let e = first[i]; e >= 0; e = next[e]) {
            const j = head[e];
            if (tree[j] !== tree[i]) continue;
            if (left[tree[i] > 0 ? e ^ 1 : e] > LEAST) push(j);
            if (parent[j] >= 0 && head[parent[j]] === i) cutOff(j);
        }
        tree[i] = 0;
    };

    for (let e = grow(); e >= 0; e = grow()) {
        time++;
        const source = head[e ^ 1], sink = head[e], flow = Math.min(left[e], along(source, 1, null), along(sink, -1, null));
        left[e] -= flow; left[e ^ 1] += flow;
        along(source, 1, flow);
        along(sink, -1, flow);
        while (orphans.length > 0) adopt(orphans.pop()!);
    }
    return Uint8Array.from(tree, (side) => Number(side > 0));
}

const ROOT = -2, NONE = -1, LEAST = 1e-9;
