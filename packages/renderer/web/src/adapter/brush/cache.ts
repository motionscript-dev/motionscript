// What brushes build, kept by the source path and the stroke's values, so a
// static stroke is the same `PathData` every frame and nothing downstream
// measures, hashes or unions it again.

import { pathKey } from "../../backend-wgpu";
import type { PathData } from "../../doc";

const ENTRIES = 1024;
const FLOATS = 4_000_000;

/** Least recently used go first, past a number of entries or a total size. */
class Kept<V> {
    private readonly entries = new Map<string, { value: V; floats: number }>();
    private floats = 0;

    get(key: string, make: () => V, size: (value: V) => number): V {
        let entry = this.entries.get(key);
        if (entry) this.entries.delete(key);
        else {
            const value = make();
            entry = { value, floats: size(value) };
            this.floats += entry.floats;
        }
        this.entries.set(key, entry);
        for (const [old, e] of this.entries) {
            if (this.entries.size <= 1 || (this.entries.size <= ENTRIES && this.floats <= FLOATS)) break;
            this.entries.delete(old);
            this.floats -= e.floats;
        }
        return entry.value;
    }
}

const builds = new Kept<unknown>();

/** What `make` builds for `path` (one `canonical` returned) and `key`, built once while it is in use. */
export function kept<V>(path: PathData, key: string, make: () => V, size: (value: V) => number): V {
    return builds.get(`${idOf(path)}|${key}`, make, size as (value: unknown) => number) as V;
}

let nextId = 1;
const ids = new WeakMap<PathData, number>();

function idOf(path: PathData): number {
    let id = ids.get(path);
    if (id === undefined) ids.set(path, (id = nextId++));
    return id;
}

const same = new WeakMap<PathData, PathData>();
const byContent = new Kept<PathData>();

/** One `PathData` for every path of the same content: a rect or ellipse emits a new one each frame. */
export function canonical(path: PathData): PathData {
    let known = same.get(path);
    if (!known) {
        known = byContent.get(pathKey(path), () => path, (p) => p.points.length);
        same.set(path, known);
    }
    return known;
}
