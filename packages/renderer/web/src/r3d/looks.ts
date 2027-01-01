// What a clip is going to draw in 3D, for the renderer to compile before it does: core's looks, which carry a material's
// structure and none of its values, in the words `Shared3D::prepare` reads.

import { bareMaterial3D, isPlain3D, partMaterial3D, type LightingData3D, type Look3D, type Material3D } from "@motionscript/core";
import type { Renderer } from "../../pkg/ms_renderer.js";
import { Compiler } from "../compiler";
import { Writer } from "./writer";
import type { ModelFile } from "./gltf";
import { writeMaterial, type MaterialContext } from "./materials";
import { ownMaterial } from "./model";
import { ShaderWriter, type ProgramHost } from "./programs";
import { TextureTable } from "./textures";

const KIND = { mesh: 0, points: 1, line: 2, sprite: 3, particles: 4, copies: 5, clusters: 6 } as const;
/** As `COLORED` in crates/render3d/src/scene/read.rs. */
const COLORED = 16;
/** As `MANY` in crates/render3d/src/renderer/clusters.rs: a wrong guess here only has a frame wait for what it is drawn with. */
const CLUSTERED = 2_000_000;

export interface Drawn {
    readonly kind: keyof typeof KIND;
    readonly material: Material3D;
    readonly colored?: true;
}

/** What drawing `file` takes, with `parts` different. */
function drawnOf(file: ModelFile, parts: Extract<Look3D, { kind: "model" }>["parts"] = {}, copies = false, lighting?: LightingData3D): Drawn[] {
    const out = new Map<string, Drawn>();
    for (const node of file.nodes) {
        if (node.mesh === undefined) continue;
        const mesh = file.meshes[node.mesh];
        for (const primitive of mesh.primitives) {
            const { name, material } = file.materials[primitive.material];
            const own = ownMaterial(parts, node.name, mesh.name, name);
            const bare = bareMaterial3D(own ? partMaterial3D(material, own) : material, lighting);
            if (copies && primitive.kind !== "mesh") continue;
            const { prepared, index } = primitive.geometry, drawn = ((index?.length ?? 0) / 3) * (node.instances ? node.instances.length / 16 : 1);
            const kind = copies ? "copies" : primitive.kind === "segments" ? "line" : prepared && drawn >= CLUSTERED ? "clusters" : primitive.kind;
            const colored = primitive.geometry.color !== undefined && !isPlain3D(material);
            if (bare) out.set(`${kind}${colored}${JSON.stringify(bare)}`, { kind, material: bare, ...(colored && { colored }) });
        }
    }
    return [...out.values()];
}

/** A look as it is drawn: what a frame does, as `Shared3D::prepare` has it, and each kind of drawable with its material. */
export interface ReadLook3D {
    readonly does: number;
    /** The scripts of the lights on it. */
    readonly lights?: Look3D["lights"];
    readonly tone?: Extract<Look3D, { kind: "frame" }>["tone"];
    readonly drawn: readonly Drawn[];
}

/** `look` as it is drawn; a model's is its file's, or nothing while there is none. */
export function readLook3D(look: Look3D, file?: ModelFile | null): ReadLook3D {
    const does = look.kind === "frame" ? (look.fog ? 1 : 0) | (look.indirect ? 2 : 0) | (look.reflections ? 4 : 0) | (look.background ? 8 : 0) | (look.shadows ? 16 : look.shadows === false ? 128 : 0) | (look.lensBlur ? 256 : 0) | (look.bloom ? 512 : 0) | (look.softBoxes ? 1024 : look.softBoxes === false ? 2048 : 0) | (look.bounce ? 4096 : 0) | (look.litByRays ? 16384 : 0) | (look.mirroredByRays ? 32768 : 0) | (look.manyLights ? 65536 : look.manyLights === false ? 131072 : 0) : 0;
    const drawn = look.kind === "frame" ? [] : look.kind === "model" ? (file ? drawnOf(file, look.parts, look.copies, look.lighting) : []) : [look];
    return { does, drawn, lights: look.lights, ...(look.kind === "frame" && look.tone && { tone: look.tone }) };
}

/** `look` in the renderer's words. `host`: whose shaders it draws with, compiling those it doesn't have. */
export function encodeLook3D({ does, drawn, lights = [], tone }: ReadLook3D, host?: ProgramHost): Uint32Array {
    const w = new Writer();
    w.u(does);
    // Nothing is loaded for these, and what is wrong with a material is said where it is drawn.
    const textures = new TextureTable();
    const report = { unsupported: new Set<string>() };
    const ctx: MaterialContext = { shaders: new ShaderWriter(w, host, undefined, () => w.u(0), () => 0, report), at: { node: "", time: 0 }, textures, report };
    w.u(lights.length);
    for (const light of lights) ctx.shaders.shader("light", light, ctx.at);
    w.u(tone ? 1 : 0);
    if (tone) ctx.shaders.shader("tone", tone, ctx.at);
    w.u(drawn.length);
    for (const { kind, material, colored } of drawn) {
        w.u(KIND[kind] | (colored ? COLORED : 0));
        writeMaterial(w, material, ctx);
    }
    return w.result();
}

/**
 * Compiles a renderer's 3D pipelines: ahead of the frames that need them, and those a frame turned out to lack, which
 * isn't shown until they are there. A browser compiles beside the page's own work ({@link Compiler}).
 */
export class Pipelines3D {
    private readonly compiler: Compiler | null;
    private soon = false;
    private stopped = false;

    constructor(private readonly r: Renderer, private readonly shaders?: ProgramHost) {
        this.compiler = Compiler.of(r);
    }

    /** Has what drawing `look` takes compiled before a frame does. */
    prepare(look: ReadLook3D): void {
        // One that records what is drawn compiles nothing.
        if (this.stopped || !(this.r as Partial<Renderer>).prepare3d) return;
        this.r.prepare3d(encodeLook3D(look, this.shaders));
        // A clip's looks come one after the other: what they take together is known once all are in.
        if (this.soon) return;
        this.soon = true;
        queueMicrotask(() => {
            this.soon = false;
            this.compile();
        });
    }

    /** Starts compiling what is known to be drawn, or what a frame lacked, and isn't compiled or under way yet. */
    compile(): void {
        if (this.stopped || !this.r.unprepared3d()) return;
        const { compiler } = this;
        if (!compiler) {
            this.r.ask3d();
            return;
        }
        for (let left = this.r.ask3d(); left > 0; left--) {
            const run = compiler.run(() => next(compiler)).finally(() => compiler.compiling.delete(run));
            compiler.compiling.add(run);
        }
    }

    /** Settles once there is all that the last frame lacked, or that telling what is at a point did. */
    async whole(): Promise<void> {
        while (!this.stopped) {
            const lacking = this.r.lacking3d();
            if (lacking === 0) return;
            const compiling = this.compiler?.compiling;
            if (!compiling?.size) throw new Error(`A 3D scene waits for ${lacking} pipelines that nothing is compiling.`);
            await Promise.race(compiling);
        }
    }

    /** The renderer is going: nothing is asked of it again. */
    stop(): void {
        this.stopped = true;
        this.compiler?.renderers.delete(this.r);
    }
}

/**
 * Compiles the pipeline that is wanted soonest. Its module is made only now: the browser reads one after the other, and all
 * at once would hold up the first compile until the last is read.
 */
async function next(compiler: Compiler): Promise<void> {
    for (const r of compiler.renderers) {
        const { result: ticket, descriptors } = compiler.asked(() => r.begin3d());
        if (ticket === undefined) continue;
        try {
            const made = await compiler.make(descriptors[0]);
            compiler.given([made], () => take(compiler, ticket));
        } catch (e) {
            take(compiler, ticket, String((e as Error)?.message ?? e));
        }
        return;
    }
}

function take(compiler: Compiler, ticket: number, refused?: string): void {
    for (const r of compiler.renderers) if (r.take3d(ticket, refused)) return;
}
