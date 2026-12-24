// Solids built ahead of the frame that draws them, in a worker, so that one which takes a second doesn't stop playback
// when it comes into view. Only ever a head start: what isn't done in time is built where it is drawn.

import { connect, type RawSolid } from "./modeler";

/** The worker is let go when it had nothing to do for this long. */
const IDLE_MS = 20_000;
/** Recipes at one slot that differ in numbers alone are a tween, and more than so many of one are left to the frames that draw them. */
const ALIKE = 3;
/** Waiting at once; a later one than that is dropped. */
const MOST = 512;
/** So many workers that died before they made anything, and no more are started. */
const SILENT = 3;

/** Runs in the worker, with `connect` beside it. */
function work(connectTo: typeof connect): void {
    let build: ((recipe: string) => RawSolid) | null = null;
    onmessage = ({ data }: MessageEvent<{ module?: WebAssembly.Module; recipe?: string }>) => {
        if (data.module) build = connectTo(new WebAssembly.Instance(data.module, {}).exports as never);
        if (data.recipe === undefined) return;
        const made = build!(data.recipe);
        const of = [made.positions, made.normals, made.uvs, made.indices, made.groups].map((a) => a.buffer as ArrayBuffer);
        (postMessage as (m: unknown, t: Transferable[]) => void)(made, of);
    };
}

function start(module: WebAssembly.Module): Worker {
    // `__name` is what esbuild's `keepNames` wraps functions in, out of the worker's sight.
    const url = URL.createObjectURL(new Blob([`const __name = (f) => f; (${work.toString()})(${connect.toString()});`], { type: "text/javascript" }));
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
        private readonly done: (key: string, made: RawSolid) => void,
    ) {}

    /** The recipe is its own key; `slot` is where it is drawn, and what is drawn there in turn is a tween. */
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
            let key: string | undefined;
            do key = this.waiting.shift()?.key;
            while (key !== undefined && this.has(key));
            if (key === undefined) {
                this.building = null;
                this.idle = setTimeout(() => this.stop(), IDLE_MS);
                return;
            }
            this.building = key;
            const worker = (this.worker ??= start(module));
            worker.onmessage = ({ data }: MessageEvent<RawSolid>) => {
                this.building = null;
                this.silent = 0;
                this.done(key, data);
                void this.next();
            };
            worker.onerror = (e) => {
                e.preventDefault();
                this.died(key);
            };
            worker.postMessage({ recipe: key });
        } catch {
            if (run === this.run) this.refuse();
        }
    }

    /** What failed here fails, or works, where it is drawn, and is told there. The others get a new worker. */
    private died(key: string): void {
        this.bad.add(key);
        this.letGo();
        if (++this.silent >= SILENT) this.refused = true;
        void this.next();
    }

    private refuse(): void {
        this.refused = true;
        this.letGo();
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
        this.waiting = [];
        this.forms.clear();
    }
}
