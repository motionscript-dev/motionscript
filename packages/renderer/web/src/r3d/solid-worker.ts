// Solids built ahead of the frame that draws them, in a worker, so that one which takes a second doesn't stop playback
// when it comes into view. Only ever a head start: what isn't done in time is built where it is drawn.

import { connect, type RawSolid } from "./modeler";

/** The worker is let go when it had nothing to do for this long. */
const IDLE_MS = 20_000;
/** Recipes that differ in numbers alone are a tween, and more than so many of one are left to the frames that draw them. */
const ALIKE = 3;
/** Waiting at once; a later one than that is dropped. */
const MOST = 32;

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
    const url = URL.createObjectURL(new Blob([`(${work.toString()})(${connect.toString()});`], { type: "text/javascript" }));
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
    /** How many of each form were asked for, forgotten when all is done. */
    private forms = new Map<string, number>();
    private idle: ReturnType<typeof setTimeout> | undefined;
    /** A page may forbid workers from blobs. */
    private refused = typeof Worker === "undefined" || typeof Blob === "undefined";

    constructor(
        private readonly module: () => Promise<WebAssembly.Module>,
        private readonly has: (key: string) => boolean,
        private readonly done: (key: string, made: RawSolid) => void,
    ) {}

    /** The recipe is its own key. */
    ask(key: string): void {
        if (this.refused || this.has(key) || this.building === key || this.waiting.some((w) => w.key === key)) return;
        const f = form(key), n = (this.forms.get(f) ?? 0) + 1;
        this.forms.set(f, n);
        if (n > ALIKE) {
            this.waiting = this.waiting.filter((w) => w.form !== f);
            return;
        }
        if (this.waiting.length < MOST) this.waiting.push({ key, form: f });
        void this.next();
    }

    private async next(): Promise<void> {
        if (this.building !== null || this.refused) return;
        // After those asked for in the same go, which may show that it is a tween.
        this.building = "";
        try {
            const module = await this.module();
            await new Promise((resolve) => setTimeout(resolve, 0));
            let key: string | undefined;
            do key = this.waiting.shift()?.key;
            while (key !== undefined && this.has(key));
            clearTimeout(this.idle);
            if (key === undefined) {
                this.building = null;
                this.forms.clear();
                this.idle = setTimeout(() => this.stop(), IDLE_MS);
                return;
            }
            this.building = key;
            const worker = (this.worker ??= start(module));
            worker.onmessage = ({ data }: MessageEvent<RawSolid>) => {
                const made = this.building;
                this.building = null;
                if (made) this.done(made, data);
                void this.next();
            };
            worker.onerror = (e) => {
                e.preventDefault();
                this.giveUp();
            };
            worker.postMessage({ recipe: key });
        } catch {
            this.giveUp();
        }
    }

    /** What failed here fails, or works, where it is drawn, and is told there. */
    private giveUp(): void {
        this.refused = true;
        this.stop();
    }

    stop(): void {
        clearTimeout(this.idle);
        this.worker?.terminate();
        this.worker = null;
        this.building = null;
        this.waiting = [];
        this.forms.clear();
    }
}
