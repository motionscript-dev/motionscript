import type { Renderer } from "../pkg/ms_renderer.js";

/** Settles once the page has had its turn: what a person did, and a frame. */
export function breath(): Promise<void> {
    const { scheduler } = globalThis as { scheduler?: { yield?(): Promise<void> } };
    return scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve));
}

type Create = (descriptor: object) => unknown;

/** What of a `GPUDevice` compiling takes. */
export interface CompilingDevice {
    createRenderPipeline: Create;
    createComputePipeline: Create;
    createRenderPipelineAsync(descriptor: object): Promise<unknown>;
    createComputePipelineAsync(descriptor: object): Promise<unknown>;
}

const CREATES = ["createRenderPipeline", "createComputePipeline"] as const;

/** Has `device` answer with `create` while `run` does. */
function answering<T>(device: CompilingDevice, create: Create, run: () => T): T {
    const own = CREATES.map((name) => Object.getOwnPropertyDescriptor(device, name));
    for (const name of CREATES) Object.defineProperty(device, name, { value: create, configurable: true, writable: true });
    try {
        return run();
    } finally {
        CREATES.forEach((name, i) => {
            if (own[i]) Object.defineProperty(device, name, own[i]);
            else delete (device as Partial<CompilingDevice>)[name];
        });
    }
}

const compilers = new WeakMap<object, Compiler>();
/** Of the device the page draws with now. */
let latest: Compiler | null = null;

/**
 * Compiles the pipelines of the renderers on one device beside the page's own work. The renderer asks the device for each
 * twice: once for its descriptor to be taken ({@link asked}), once to be given what came of it ({@link given}).
 */
export class Compiler {
    /** Any of them can take in what one that is gone asked for. */
    readonly renderers = new Set<Renderer>();
    /** The built-in effects compiled or being compiled, by index. */
    readonly effects = new Map<number, { done: boolean; settled: Promise<void> }>();
    readonly compiling = new Set<Promise<void>>();
    private readonly jobs: (() => Promise<unknown>)[] = [];
    private readonly waiting: (() => void)[] = [];
    private running = 0;
    /** Since there was last nothing to do. */
    private finished = 0;
    /**
     * How many at a time. Chrome compiles a page's shaders, and those it paints the page itself with, on one pool of about a
     * thread per core: with that filled, the whole page stands still until ours are done.
     */
    readonly room = Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2));

    /** The compiler of `r`'s device; none where nothing compiles beside anything (a native renderer). */
    static of(r: Renderer): Compiler | null {
        const device = r.gpu_device() as CompilingDevice | null;
        if (!device) return null;
        let compiler = compilers.get(device);
        if (!compiler) compilers.set(device, (compiler = new Compiler(device)));
        compiler.renderers.add(r);
        latest = compiler;
        return compiler;
    }

    /** Of the jobs since there was last nothing to do, how many are done; none while there is nothing to do. */
    static progress(): { done: number; total: number } | null {
        const left = latest ? latest.running + latest.jobs.length : 0;
        return left > 0 ? { done: latest!.finished, total: latest!.finished + left } : null;
    }

    private constructor(private readonly device: CompilingDevice) {}

    /** What `run` asks the device for, none of it made. */
    asked<T>(run: () => T): { result: T; descriptors: object[] } {
        const descriptors: object[] = [];
        return { result: answering(this.device, (d) => descriptors.push(d) && {}, run), descriptors };
    }

    /** Runs `run` with the device answering with `made`, in order. */
    given<T>(made: readonly unknown[], run: () => T): T {
        let next = 0;
        return answering(this.device, () => made[next++], run);
    }

    /** One pipeline, now: call it from a job. */
    make(descriptor: object): Promise<unknown> {
        return "compute" in descriptor ? this.device.createComputePipelineAsync(descriptor) : this.device.createRenderPipelineAsync(descriptor);
    }

    /** Runs `job` once there is room. */
    run<T>(job: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.jobs.push(() => job().then(resolve, reject));
            this.next();
        });
    }

    /** Settles once every job has begun, so that another would be next. */
    free(): Promise<void> {
        return this.jobs.length === 0 ? Promise.resolve() : new Promise((resolve) => this.waiting.push(resolve));
    }

    private next(): void {
        while (this.running < this.room) {
            const job = this.jobs.shift();
            if (!job) return;
            this.running++;
            if (this.jobs.length === 0) for (const resolve of this.waiting.splice(0)) resolve();
            void job().finally(() => {
                this.running--;
                this.finished++;
                this.next();
                if (this.running === 0) this.finished = 0;
            });
        }
    }
}
