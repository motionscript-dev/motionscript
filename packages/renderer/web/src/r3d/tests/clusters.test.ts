import { afterEach, describe, expect, it, vi } from "vitest";
import { ClusterCache, type ClusterMesh, type ClusterRenderer, Clusters3D, ClusterWorkers } from "../clusters";

const list = (words: number) => new Uint32Array(words);
const mesh = (key: string): ClusterMesh => ({ key, part: false, lists: () => [new Float32Array(9), new Float32Array(9), new Float32Array(6), new Float32Array(), new Uint32Array(3)] });

describe("ClusterCache", () => {
    it("builds a mesh once however often it is asked for, and lets go of the oldest", async () => {
        const built: string[] = [];
        const cache = new ClusterCache(async ({ key }) => { built.push(key); return list(100); }, 1000);
        const [a, again] = [cache.get(mesh("a")), cache.get(mesh("a"))];
        expect(await a).toBe(await again);
        expect(cache.get(mesh("a"))).toBe(await a);
        await cache.get(mesh("b"));
        cache.get(mesh("a"));
        await cache.get(mesh("c"));
        expect(cache.bytes).toBe(800);
        expect(cache.get(mesh("a"))).toBe(await a);
        expect(cache.get(mesh("b"))).toBeInstanceOf(Promise);
        expect(built).toEqual(["a", "b", "c", "b"]);
    });

    it("keeps one that is larger than all it may hold, until the next", async () => {
        const cache = new ClusterCache(async () => list(1000), 1000);
        const a = await cache.get(mesh("a"));
        expect(cache.get(mesh("a"))).toBe(a);
        await cache.get(mesh("b"));
        expect(cache.bytes).toBe(4000);
    });

    it("tries again what could not be had", async () => {
        let there = false;
        const cache = new ClusterCache(async () => (there ? list(1) : null), 1000);
        expect(await cache.get(mesh("a"))).toBeNull();
        there = true;
        expect(await cache.get(mesh("a"))).toHaveLength(1);
    });
});

describe("Clusters3D", () => {
    /** A renderer that draws `keys`. */
    function renderer(...keys: string[]) {
        const wanted = [...keys], had = new Map<string, Uint32Array | null | undefined>();
        let exact = false, freed = 0;
        const r: ClusterRenderer = {
            set_exact3d: (e) => { exact = e; },
            wanted_clusters3d: () => {
                const key = wanted.pop();
                if (key === undefined) return undefined;
                const [p, n, u, c, i] = mesh(key).lists();
                return { key: () => key, part: () => false, positions: () => p, normals: () => n, uvs: () => u, colors: () => c, indices: () => i, free: () => { freed++; } };
            },
            awaits_clusters3d: () => exact && had.size < keys.length,
            put_clusters3d: (key, l) => { had.set(key, l); },
        };
        return { r, had, freed: () => freed };
    }

    it("has an exact frame wait until all are there, and a preview go on", async () => {
        const arrive = new Map<string, (l: Uint32Array | null) => void>();
        const get = ({ key }: ClusterMesh) => new Promise<Uint32Array | null>((done) => arrive.set(key, done));
        const { r, had, freed } = renderer("a", "b"), c = new Clusters3D(r, { get });
        c.begin(false);
        expect(c.end()).toBeNull();
        expect(freed()).toBe(2);
        c.begin(true);
        const first = c.end();
        arrive.get("b")!(list(1));
        await first;
        expect([...had.keys()]).toEqual(["b"]);
        c.begin(true);
        const second = c.end();
        // It can't be had: the mesh is drawn whole, and nothing waits any more.
        arrive.get("a")!(null);
        await second;
        expect(had.get("a")).toBeNull();
        expect(c.end()).toBeNull();
    });

    it("is prepared again at once with what the page has already", async () => {
        const { r, had } = renderer("a"), c = new Clusters3D(r, { get: () => list(1) });
        c.begin(true);
        expect(c.end()).toBeNull();
        expect(had.size).toBe(1);
    });

    it("gives nothing to a renderer that is gone, nor asks one that only records", async () => {
        const { r, had } = renderer("a");
        let arrive = (_: Uint32Array) => {};
        const c = new Clusters3D(r, { get: () => new Promise((done) => (arrive = done)) });
        c.begin(false);
        c.end();
        c.stop();
        arrive(list(1));
        await new Promise((done) => setTimeout(done, 0));
        expect(had.size).toBe(0);
        const none = new Clusters3D({});
        none.begin(true);
        expect(none.end()).toBeNull();
    });
});

describe("ClusterWorkers", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("goes on after a mesh that kills the worker, and where a page allows none", async () => {
        let started = 0, dies = true;
        class FakeWorker {
            onmessage: ((e: { data: unknown }) => void) | null = null;
            onerror: ((e: { message: string; preventDefault(): void }) => void) | null = null;
            constructor() { started++; }
            postMessage(m: { mesh?: unknown }) {
                if (m.mesh) setTimeout(() => (dies ? this.onerror?.({ message: "", preventDefault() {} }) : this.onmessage?.({ data: { list: list(2) } })), 0);
            }
            terminate() {}
        }
        vi.stubGlobal("Worker", FakeWorker);
        const w = new ClusterWorkers(async () => ({}) as WebAssembly.Module);
        expect(await w.build(mesh("a"))).toBeNull();
        dies = false;
        expect(await Promise.all([w.build(mesh("b")), w.build(mesh("c"))])).toEqual([list(2), list(2)]);
        expect(started).toBe(2);
        w.stop();
        vi.stubGlobal("Worker", class { constructor() { throw new Error("refused by the page"); } });
        expect(await w.build(mesh("d"))).toBeNull();
        vi.stubGlobal("Worker", undefined);
        expect(await w.build(mesh("e"))).toBeNull();
    });
});
