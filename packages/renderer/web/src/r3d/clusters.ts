// The clusters of large meshes (docs-3d-clusters.md), built in workers from the modeler's file, once for each mesh and
// kept for the page.

import { loadModeler } from "./modeler";

/** A mesh as the renderer hands it out, and what its clusters are kept by. */
export interface ClusterMesh {
    key: string;
    /** It is one part of another, which goes on at its open edges. */
    part: boolean;
    lists(): [positions: Float32Array, normals: Float32Array, uvs: Float32Array, colors: Float32Array, indices: Uint32Array];
}

/** What the renderer says of the clusters it lacks (crates/renderer/src/lib.rs). */
export interface ClusterRenderer {
    set_exact3d(exact: boolean): void;
    wanted_clusters3d(): { key(): string; part(): boolean; positions(): Float32Array; normals(): Float32Array; uvs(): Float32Array; colors(): Float32Array; indices(): Uint32Array; free(): void } | undefined;
    awaits_clusters3d(): boolean;
    put_clusters3d(key: string, list?: Uint32Array | null): void;
}

/** One that makes clusters itself, where it draws, and takes those there are. */
interface OwnClusters {
    keep_clusters3d(key: string, list?: Uint32Array): void;
}

/** The clusters of one mesh, as a model file has them (`model-file.ts`). */
export interface KeptClusters {
    key: string;
    list: Uint32Array;
}

/** The workers are let go when they had nothing to do for this long. */
const IDLE_MS = 20_000;
/** An instance whose memory grew past this is replaced, since WASM never gives any back. */
const MOST_MEMORY = 256 << 20;
/** Bytes of clusters kept for the page, the last one asked for whatever its size. */
const KEPT = 256 << 20;
/** Workers at most; the page and the browser keep two cores. */
const HANDS = 6;

/** The file's exports for clusters (crates/clusters/src/wasm.rs): `b` a blob, `s` a session, `t` a tile. */
interface Exports {
    memory: WebAssembly.Memory;
    cluster_blob(words: number): number;
    cluster_blob_at(b: number): number;
    cluster_blob_words(b: number): number;
    cluster_blob_free(b: number): void;
    cluster_start(positions: number, normals: number, uvs: number, colors: number, indices: number, part: number): number;
    cluster_tiles(s: number): number;
    cluster_raw(s: number, i: number): number;
    cluster_put_edge(s: number, i: number, edge: number): void;
    cluster_shared(s: number, i: number): number;
    cluster_put_part(s: number, i: number, part: number): void;
    cluster_next(s: number): number;
    cluster_result(s: number): number;
    cluster_finish(s: number): void;
    cluster_open(raw: number): number;
    cluster_edge(t: number): number;
    cluster_build(t: number, told: number): number;
}

type Words = Uint32Array<ArrayBuffer>;
type Asked = { module?: WebAssembly.Module; script?: string; hands?: number; mesh?: Words[]; part?: boolean; i?: number; raw?: Words; told?: Words };
type Told = { i: number; edge?: Words; part?: Words };

/**
 * Runs in each worker and closes over nothing. The one that is given a mesh holds it, and has the others make its tiles, or
 * makes them itself where there is one or no worker can be had. No memory is shared, so a page needs no headers for it.
 */
function work(mostMemory: number): void {
    let module: WebAssembly.Module, script = "", hands = 0, x: Exports | null = null;
    const open = new Map<number, number>();
    const others: Worker[] = [];
    const post = (m: unknown, t: Transferable[] = []) => (postMessage as (m: unknown, t: Transferable[]) => void)(m, t);
    const on = () => (x ??= new WebAssembly.Instance(module, {}).exports as unknown as Exports);
    const put = (words: Words) => {
        const m = on(), b = m.cluster_blob(words.length), at = m.cluster_blob_at(b);
        new Uint32Array(m.memory.buffer, at, words.length).set(words);
        return b;
    };
    const take = (b: number) => {
        const m = on(), words = new Uint32Array(m.memory.buffer, m.cluster_blob_at(b), m.cluster_blob_words(b)).slice();
        m.cluster_blob_free(b);
        return words;
    };
    const tile = ({ i, raw, told }: Asked): Told => {
        const m = on();
        if (raw) {
            const t = m.cluster_open(put(raw));
            open.set(i!, t);
            return { i: i!, edge: take(m.cluster_edge(t)) };
        }
        const part = take(m.cluster_build(open.get(i!)!, put(told!)));
        open.delete(i!);
        if (open.size === 0 && others.length === 0 && !script && m.memory.buffer.byteLength > mostMemory) x = null;
        return { i: i!, part };
    };
    const help = (most: number) => {
        try {
            while (script && others.length < most) {
                const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
                const w = new Worker(url);
                w.postMessage({ module });
                others.push(w);
                setTimeout(() => URL.revokeObjectURL(url), 10_000);
            }
        } catch {
            script = "";
        }
    };

    /** One round: every tile is opened, told what of its edge others have, and built. A tile stays where it was opened. */
    const round = (s: number, n: number) => {
        const m = on();
        const raw = (i: number) => take(m.cluster_raw(s, i)), told = (i: number) => take(m.cluster_shared(s, i));
        if (n > 1) help(Math.min(hands, n));
        if (n === 1 || others.length === 0) {
            for (let i = 0; i < n; i++) m.cluster_put_edge(s, i, put(tile({ i, raw: raw(i) }).edge!));
            for (let i = 0; i < n; i++) m.cluster_put_part(s, i, put(tile({ i, told: told(i) }).part!));
            return;
        }
        return new Promise<void>((done, fail) => {
            const owner: Worker[] = [];
            let next = 0, opened = 0, built = 0;
            const give = (w: Worker) => {
                if (next === n) return;
                const i = next++, r = raw(i);
                owner[i] = w;
                w.postMessage({ i, raw: r }, [r.buffer]);
            };
            for (const w of others) {
                w.onerror = (e) => fail(new Error(e.message));
                w.onmessage = ({ data: { i, edge, part } }: MessageEvent<Told>) => {
                    if (edge) {
                        m.cluster_put_edge(s, i, put(edge));
                        give(w);
                        if (++opened < n) return;
                        for (let k = 0; k < n; k++) {
                            const t = told(k);
                            owner[k].postMessage({ i: k, told: t }, [t.buffer]);
                        }
                    } else {
                        m.cluster_put_part(s, i, put(part!));
                        if (++built === n) done();
                    }
                };
                give(w);
            }
        });
    };

    onmessage = async ({ data }: MessageEvent<Asked>) => {
        if (data.module) [module, script, hands] = [data.module, data.script ?? "", data.hands ?? 0];
        if (data.raw || data.told) {
            const t = tile(data);
            post(t, [(t.edge ?? t.part!).buffer]);
        }
        if (!data.mesh) return;
        try {
            const m = on(), blobs = data.mesh.map(put), s = m.cluster_start(blobs[0], blobs[1], blobs[2], blobs[3], blobs[4], +!!data.part);
            do await round(s, m.cluster_tiles(s)); while (m.cluster_next(s));
            // Its memory may grow, so it is looked at after.
            const made = m.cluster_result(s), [at, words] = new Uint32Array(m.memory.buffer, made, 2);
            const list = new Uint32Array(m.memory.buffer, at, words).slice();
            m.cluster_finish(s);
            blobs.forEach((b) => m.cluster_blob_free(b));
            if (m.memory.buffer.byteLength > mostMemory) x = null;
            post({ list }, [list.buffer]);
        } catch (e) {
            // Thrown where the page hears of it, which it doesn't of a promise.
            setTimeout(() => { throw e; });
        }
    };
}

/** What builds clusters. Null where that can't be. */
export type BuildClusters = (mesh: ClusterMesh) => Promise<Uint32Array | null>;

/** Builds one mesh after the other, away from the page. */
export class ClusterWorkers {
    private worker: Worker | null = null;
    private last: Promise<unknown> = Promise.resolve();
    private waiting = 0;
    private idle: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly module: () => Promise<WebAssembly.Module>) {}

    readonly build: BuildClusters = (mesh) => {
        if (typeof Worker === "undefined" || typeof Blob === "undefined") return Promise.resolve(null);
        clearTimeout(this.idle);
        this.waiting++;
        // The renderer lets go of the mesh, so it is copied out now.
        const { part } = mesh, lists = mesh.lists().map((l) => new Uint32Array(l.buffer as ArrayBuffer, l.byteOffset, l.length));
        const made = this.last.then(async () => {
            const module = await this.module();
            return await new Promise<Uint32Array>((done, fail) => {
                const worker = (this.worker ??= start(module));
                worker.onmessage = ({ data }: MessageEvent<{ list: Uint32Array }>) => done(data.list);
                worker.onerror = (e) => {
                    e.preventDefault();
                    fail(new Error(e.message));
                };
                worker.postMessage({ mesh: lists, part }, lists.map((l) => l.buffer));
            });
        }).catch((e: unknown) => {
            this.stop();
            console.warn("[Scene3D] A large mesh is drawn whole, as its clusters can't be built:", e);
            return null;
        }).finally(() => {
            if (--this.waiting === 0) this.idle = setTimeout(() => this.stop(), IDLE_MS);
        });
        this.last = made;
        return made;
    };

    /** Those a worker started go with it. */
    stop(): void {
        clearTimeout(this.idle);
        this.worker?.terminate();
        this.worker = null;
    }
}

function start(module: WebAssembly.Module): Worker {
    // `__name` is what esbuild's `keepNames` wraps functions in, out of the worker's sight.
    const script = `const __name = (f) => f; (${work.toString()})(${MOST_MEMORY});`;
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    try {
        const worker = new Worker(url);
        worker.postMessage({ module, script, hands: Math.max(1, Math.min(HANDS, (navigator.hardwareConcurrency || 4) - 2)) });
        return worker;
    } finally {
        // Its script is fetched before the URL is gone.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}

/** Clusters by mesh, the least recently asked for let go first. */
export class ClusterCache {
    private readonly kept = new Map<string, Uint32Array>();
    private readonly coming = new Map<string, Promise<Uint32Array | null>>();
    private held = 0;
    /** Those of files that are loaded, and by how many. */
    private readonly filed = new Map<string, { list: Uint32Array; files: number }>();
    /** Goes up when `files` has others. */
    changes = 0;

    constructor(private readonly build: BuildClusters, private readonly most: number) {}

    get bytes(): number {
        return this.held;
    }

    /** Those of `mesh`, or a promise of them: of null where they can't be had, which is tried again when they are next asked for. */
    get(mesh: ClusterMesh): Uint32Array | Promise<Uint32Array | null> {
        const { key } = mesh, filed = this.filed.get(key), known = this.kept.get(key);
        if (filed) return filed.list;
        if (known) {
            this.kept.delete(key);
            this.kept.set(key, known);
            return known;
        }
        let coming = this.coming.get(key);
        if (!coming) {
            coming = this.build(mesh).then((list) => {
                this.coming.delete(key);
                if (list) this.put(key, list);
                return list;
            });
            this.coming.set(key, coming);
        }
        return coming;
    }

    get files(): ReadonlyMap<string, { list: Uint32Array }> {
        return this.filed;
    }

    /** Those a file came with, until what this gives is called. */
    file(all: readonly KeptClusters[]): () => void {
        for (const { key, list } of all) {
            const at = this.filed.get(key);
            if (at) at.files++;
            else this.filed.set(key, { list, files: 1 });
        }
        this.changes++;
        return () => {
            for (const { key } of all) {
                const at = this.filed.get(key);
                if (at && --at.files === 0) this.filed.delete(key);
            }
            this.changes++;
        };
    }

    private put(key: string, list: Uint32Array): void {
        this.held += list.byteLength - (this.kept.get(key)?.byteLength ?? 0);
        this.kept.delete(key);
        this.kept.set(key, list);
        for (const [k, of] of this.kept) {
            if (this.held <= this.most || k === key) break;
            this.kept.delete(k);
            this.held -= of.byteLength;
        }
    }
}

export const clusters = new ClusterCache(new ClusterWorkers(async () => (await loadModeler()).module).build, KEPT);

/** Hands a renderer the clusters its frames ask for. */
export class Clusters3D {
    private readonly coming = new Set<Promise<void>>();
    private readonly r: ClusterRenderer | null;
    private readonly own: OwnClusters | null;
    private stopped = false;
    /** What `own` was told of, and when. */
    private readonly told = new Set<string>();
    private toldAt = 0;

    constructor(r: object, private readonly cache: Pick<ClusterCache, "get" | "files" | "changes"> = clusters) {
        // One that records what is drawn has neither.
        this.r = "wanted_clusters3d" in r ? r as ClusterRenderer : null;
        this.own = "keep_clusters3d" in r ? r as OwnClusters : null;
    }

    /** Before a frame is prepared. An exact one waits for clusters; any other draws a mesh whole until they are there. */
    begin(exact: boolean): void {
        this.r?.set_exact3d(exact);
    }

    /** Before scenes are sent: a renderer that makes clusters itself hears of those that came with a file. */
    tell(): void {
        const { own, told, cache } = this;
        if (!own || this.toldAt === cache.changes) return;
        this.toldAt = cache.changes;
        for (const key of told) {
            if (cache.files.has(key)) continue;
            told.delete(key);
            own.keep_clusters3d(key);
        }
        for (const [key, { list }] of cache.files) {
            if (told.has(key)) continue;
            told.add(key);
            own.keep_clusters3d(key, list);
        }
    }

    /** After it was: asks for what it lacks. Whether some was at hand, so that it is worth preparing it again. */
    take(): boolean {
        const { r } = this;
        if (!r || this.stopped) return false;
        let had = false;
        for (let w = r.wanted_clusters3d(); w; w = r.wanted_clusters3d()) {
            const wanted = w, key = w.key();
            const list = this.cache.get({ key, part: w.part(), lists: () => [wanted.positions(), wanted.normals(), wanted.uvs(), wanted.colors(), wanted.indices()] });
            wanted.free();
            if (!(list instanceof Promise)) {
                r.put_clusters3d(key, list);
                had = true;
                continue;
            }
            const put: Promise<void> = list.then((made) => {
                this.coming.delete(put);
                if (!this.stopped) r.put_clusters3d(key, made);
            });
            this.coming.add(put);
        }
        return had;
    }

    /** Null, or where it is no frame to show yet, a promise that it may be. */
    wait(): Promise<void> | null {
        if (!this.r || this.stopped || !this.r.awaits_clusters3d()) return null;
        return this.coming.size === 0 ? Promise.resolve() : Promise.race(this.coming);
    }

    /** The renderer is going: nothing is asked of it again. */
    stop(): void {
        this.stopped = true;
    }
}
