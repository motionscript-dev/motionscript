import type { Renderer } from "../../pkg/ms_renderer.js";
import { Compiler } from "../compiler";

/**
 * Compiles the built-in effects' pipelines, of those a clip has: Chrome keeps about 130 compiled shaders between
 * two loads of a page, and with many more a large 3D scene is compiled from nothing each time it is opened.
 */
export class EffectPrograms {
    private readonly compiler: Compiler | null;
    private readonly lacks = new Set<number>();

    constructor(r: Renderer) {
        this.compiler = Compiler.of(r);
    }

    /** Effect `index` is going to be drawn with. */
    prepare(index: number): void {
        const { compiler } = this;
        if (compiler && !compiler.effects.has(index)) this.enter(index, compiler.run(() => compile(compiler, index)));
    }

    /** Effect `index` is drawn with from now on. */
    use(index: number): void {
        if (!this.compiler || this.compiler.effects.get(index)?.done) return;
        this.prepare(index);
        this.lacks.add(index);
    }

    /** Null when all that is drawn with is there; else settles once it is. */
    lacking(): Promise<unknown> | null {
        const waits: Promise<void>[] = [];
        for (const index of this.lacks) {
            const known = this.compiler!.effects.get(index);
            if (known && !known.done) waits.push(known.settled);
            else this.lacks.delete(index);
        }
        return waits.length > 0 ? Promise.all(waits) : null;
    }

    private enter(index: number, compiled: Promise<boolean>): void {
        const { effects } = this.compiler!;
        // What fails (a lost device) is made, and told of, by the frame that is drawn with it.
        const settled = compiled.catch(() => true).then((made) => {
            entry.done = true;
            if (!made) effects.delete(index);
        });
        const entry = { done: false, settled };
        effects.set(index, entry);
    }
}

/** False where every renderer has gone meanwhile. */
async function compile(compiler: Compiler, index: number): Promise<boolean> {
    const [r] = compiler.renderers;
    if (!r) return false;
    const { descriptors } = compiler.asked(() => r.effect_ask(index));
    const made = await Promise.all(descriptors.map((d) => compiler.make(d)));
    const [now] = compiler.renderers;
    if (now) compiler.given(made, () => now.effect_make(index));
    return Boolean(now);
}
