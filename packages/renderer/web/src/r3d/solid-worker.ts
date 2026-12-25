// Solids built in a worker, so that one which takes a second doesn't stop the page: ahead of the frame that draws them,
// or after an edit, while a preview still shows the one before. What the worker can't do is built where it is drawn.

import type { WearWidths3D } from "@motionscript/core";
import { askedBy, connect, type Modeler, type ModelerExports, type RawSolid, type RawWorn } from "./modeler";
import { thinned } from "./thin";
import { MOST_WORN, radiiFor } from "./wear";

/** The worker is let go when it had nothing to do for this long. */
const IDLE_MS = 20_000;
/** Recipes at one slot that differ in numbers alone are a tween, and more than so many of one are left to the frames that draw them. */
const ALIKE = 3;
/** Waiting at once; a later one than that is dropped. */
const MOST = 512;
/** An instance whose memory grew past this is replaced, since WASM never gives any back. */
const MOST_MEMORY = 512 << 20;

/** What the worker sends: a solid, where it bends if that was asked, and how long it took. */
export type Sent = RawSolid & { ms: number; worn?: RawWorn | null };
/** So many workers that died before they made anything, and no more are started. */
const SILENT = 3;

/** Runs in the worker, with `connect`, `thinned` and `radiiFor` beside it. */
function work(connectTo: typeof connect, thin: typeof thinned, radii: typeof radiiFor, mostMemory: number): void {
    let module: WebAssembly.Module, exports: ModelerExports | null = null, modeler: Modeler;
    onmessage = ({ data }: MessageEvent<{ module?: WebAssembly.Module; recipe?: string; wear?: { widths: WearWidths3D; most: number } }>) => {
        if (data.module) module = data.module;
        if (data.recipe === undefined) return;
        if (!exports) modeler = connectTo((exports = new WebAssembly.Instance(module, {}).exports as unknown as ModelerExports));
        const from = performance.now();
        const solid = modeler.build(data.recipe);
        const raw = data.wear && modeler.wear(solid, radii(solid.positions, data.wear.widths), data.wear.most), worn = raw && thin(solid, raw);
        const made = { ...solid, worn, ms: performance.now() - from };
        if (exports.memory.buffer.byteLength > mostMemory) exports = null;
        const of = [made.positions, made.normals, made.uvs, made.indices, made.groups, ...(worn ? [worn.added, worn.between, worn.shares, worn.indices, worn.ends, worn.wear] : [])].map((a) => a.buffer as ArrayBuffer);
        (postMessage as (m: unknown, t: Transferable[]) => void)(made, of);
    };
}

function start(module: WebAssembly.Module): Worker {
    // `__name` is what esbuild's `keepNames` wraps functions in, out of the worker's sight.
    const url = URL.createObjectURL(new Blob([`const __name = (f) => f; (${work.toString()})(${connect.toString()}, ${thinned.toString()}, ${radiiFor.toString()}, ${MOST_MEMORY});`], { type: "text/javascript" }));
    try {
        const worker = new Worker(url);
        worker.postMessage({ module });
        return worker;
    } finally {
        // Its script is fetched before the URL is gone.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}

const form = (recipe: string) => recipe.replace(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, "0");

export class AheadOfTime {
    private worker: Worker | null = null;
    private waiting: { key: string; form: string }[] = [];
    private building: string | null = null;
    /** The recipes of one form asked for at one slot, forgotten when nothing was asked for a while. */
    private forms = new Map<string, Set<string>>();
    /** What a worker died of. */
    private bad = new Set<string>();
    /** Those a preview shows something older for, by slot: only the last one asked for is still wanted. */
    private wanted = new Map<string, { key: string; done: Promise<void>; end: () => void }>();
    /** Workers in a row that never answered. */
    private silent = 0;
    private idle: ReturnType<typeof setTimeout> | undefined;
    /** Counts the times it was stopped, so that what was under way knows. */
    private run = 0;
    /** There is no file, or a page forbids workers from blobs. What is asked for waits until {@link again}. */
    private refused = false;

    constructor(
        private readonly module: () => Promise<WebAssembly.Module>,
        private readonly has: (key: string) => boolean,
        private readonly done: (key: string, made: Sent) => void,
    ) {}

    /** The recipe is its own key, with what `wornKey` adds; `slot` is where it is drawn, and what is drawn there in turn is a tween. */
    ask(key: string, slot = ""): void {
        if (typeof Worker === "undefined" || typeof Blob === "undefined") return;
        if (this.has(key) || this.bad.has(key)) return;
        const f = `${slot}|${form(key)}`;
        let asked = this.forms.get(f);
        if (!asked) this.forms.set(f, (asked = new Set()));
        if (asked.size <= ALIKE) asked.add(key);
        if (asked.size > ALIKE) {
            this.waiting = this.waiting.filter((w) => w.form !== f);
            return;
        }
        if (this.building === key || this.waiting.some((w) => w.key === key)) return;
        if (this.waiting.length < MOST) this.waiting.push({ key, form: f });
        void this.next();
    }

    /** Before all others. Settles once it is there or never will be; null where only the page itself can build it. */
    want(key: string, slot: string): Promise<void> | null {
        const before = this.wanted.get(slot);
        if (before?.key === key) return before.done;
        if (typeof Worker === "undefined" || typeof Blob === "undefined" || this.refused || this.bad.has(key)) return null;
        let end!: () => void;
        const done = new Promise<void>((resolve) => (end = resolve));
        this.wanted.set(slot, { key, done, end });
        before?.end();
        if (this.building !== key) void this.next();
        return done;
    }

    private settle(key: string | null): void {
        for (const [slot, w] of this.wanted) {
            if (key !== null && w.key !== key) continue;
            this.wanted.delete(slot);
            w.end();
        }
    }

    /** The file is here: whatever stood in the way may be gone. */
    again(): void {
        if (!this.refused) return;
        this.refused = false;
        this.silent = 0;
        void this.next();
    }

    private async next(): Promise<void> {
        if (this.building !== null || this.refused) return;
        const run = this.run;
        // After those asked for in the same go, which may show that it is a tween.
        this.building = "";
        try {
            const module = await this.module();
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (run !== this.run) return;
            clearTimeout(this.idle);
            const wanted = [...this.wanted.values()].map((w) => w.key);
            for (const k of wanted) if (this.has(k)) this.settle(k);
            let key = wanted.find((k) => !this.has(k));
            if (key === undefined) {
                do key = this.waiting.shift()?.key;
                while (key !== undefined && this.has(key));
            }
            if (key === undefined) {
                this.building = null;
                this.idle = setTimeout(() => this.stop(), IDLE_MS);
                return;
            }
            this.building = key;
            const worker = (this.worker ??= start(module));
            worker.onmessage = ({ data }: MessageEvent<Sent>) => {
                this.building = null;
                this.silent = 0;
                this.done(key, data);
                this.settle(key);
                void this.next();
            };
            worker.onerror = (e) => {
                e.preventDefault();
                this.died(key);
            };
            const { recipe, wear } = askedBy(key);
            worker.postMessage({ recipe, ...(wear && { wear: { widths: wear, most: MOST_WORN } }) });
        } catch {
            if (run === this.run) this.refuse();
        }
    }

    /** What failed here fails, or works, where it is drawn, and is told there. The others get a new worker. */
    private died(key: string): void {
        this.bad.add(key);
        this.letGo();
        this.settle(key);
        if (++this.silent >= SILENT) this.refuse();
        void this.next();
    }

    private refuse(): void {
        this.refused = true;
        this.letGo();
        this.settle(null);
    }

    private letGo(): void {
        this.run++;
        clearTimeout(this.idle);
        this.worker?.terminate();
        this.worker = null;
        this.building = null;
    }

    stop(): void {
        this.letGo();
        this.settle(null);
        this.waiting = [];
        this.forms.clear();
    }
}
