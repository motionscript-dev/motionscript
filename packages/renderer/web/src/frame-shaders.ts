import { isWgslShader } from "@motionscript/core";
import type { Doc, Paint } from "./doc";
import type { ShaderScope, UserProgram } from "./user-shaders";

/** A 2D user shader a doc's nodes draw with, as the backend asks for it. */
export interface FrameShader {
    scope: Extract<ShaderScope, "fill" | "effect" | "brush">;
    source: string;
}

/** Every 2D user shader `doc` names: fills (on shapes, strokes and text), brushes and WGSL effects. 3D scenes name theirs as they encode. */
export function docShaders(doc: Doc): FrameShader[] {
    const out: FrameShader[] = [];
    const paint = (p: Paint | undefined) => {
        if (p?.kind === "shader") out.push({ scope: "fill", source: p.source });
    };
    for (const n of doc.nodes) {
        paint(n.fill);
        paint(n.stroke?.paint);
        for (const run of n.text?.runs ?? []) paint(run.paint);
        if (n.ribbon) out.push({ scope: "brush", source: n.ribbon.brush.source });
        for (const e of (n.effects ?? []) as { type?: string; source?: string; language?: string }[]) {
            if (e.type === "shader" && e.source?.trim() && isWgslShader(e)) out.push({ scope: "effect", source: e.source });
        }
    }
    return out;
}

/**
 * The programs synced frames named while they were still compiling. A program is looked up only when what draws
 * with it is written, and an unchanged scene or paint is not written again, so one stays awaited from the frame
 * that first named it until it is ready or has failed.
 */
export class AwaitedPrograms {
    private readonly compiling = new Set<UserProgram>();

    named(p: UserProgram): UserProgram {
        if (p.state === "compiling") this.compiling.add(p);
        return p;
    }

    /** Settles once every awaited program is ready or has failed; null when none is still compiling. */
    whenReady(): Promise<void> | null {
        for (const p of this.compiling) if (p.state !== "compiling") this.compiling.delete(p);
        if (this.compiling.size === 0) return null;
        return Promise.all([...this.compiling].map((p) => p.settled)).then(() => undefined);
    }

    clear(): void {
        this.compiling.clear();
    }
}
