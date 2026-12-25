// What a clip is going to draw in 3D, for the renderer to compile before it does: core's looks, which carry a material's
// structure and none of its values, in the words `Shared3D::prepare` reads.

import { bareMaterial3D, partMaterial3D, type Look3D, type Material3D } from "@motionscript/core";
import type { Renderer } from "../../pkg/ms_renderer.js";
import { Writer } from "./encode";
import type { ModelFile } from "./gltf";
import { writeMaterial, type MaterialContext } from "./materials";
import { ownMaterial } from "./model";
import { ShaderWriter, type ProgramHost } from "./programs";
import { TextureTable } from "./textures";

const KIND = { mesh: 0, points: 1, line: 2, sprite: 3, particles: 4, copies: 5 } as const;

export interface Drawn {
    readonly kind: keyof typeof KIND;
    readonly material: Material3D;
}

/** What drawing `file` takes, with `parts` different. */
function drawnOf(file: ModelFile, parts: Extract<Look3D, { kind: "model" }>["parts"] = {}, copies = false): Drawn[] {
    const out = new Map<string, Drawn>();
    for (const node of file.nodes) {
        if (node.mesh === undefined) continue;
        const mesh = file.meshes[node.mesh];
        for (const primitive of mesh.primitives) {
            const { name, material } = file.materials[primitive.material];
            const own = ownMaterial(parts, node.name, mesh.name, name);
            const bare = bareMaterial3D(own ? partMaterial3D(material, own) : material);
            if (copies && primitive.kind !== "mesh") continue;
            const kind = copies ? "copies" : primitive.kind === "segments" ? "line" : primitive.kind;
            if (bare) out.set(`${kind}${JSON.stringify(bare)}`, { kind, material: bare });
        }
    }
    return [...out.values()];
}

/** A look as it is drawn: what a frame does, as `Shared3D::prepare` has it, and each kind of drawable with its material. */
export interface ReadLook3D {
    readonly does: number;
    readonly drawn: readonly Drawn[];
}

/** `look` as it is drawn; a model's is its file's, or nothing while there is none. */
export function readLook3D(look: Look3D, file?: ModelFile | null): ReadLook3D {
    const does = look.kind === "frame" ? (look.fog ? 1 : 0) | (look.indirect ? 2 : 0) | (look.reflections ? 4 : 0) | (look.background ? 8 : 0) | (look.shadows ? 16 : look.shadows === false ? 128 : 0) | (look.lensBlur ? 256 : 0) | (look.bloom ? 512 : 0) | (look.softBoxes ? 1024 : look.softBoxes === false ? 2048 : 0) | (look.bounce ? 4096 : 0) : 0;
    const drawn = look.kind === "frame" ? [] : look.kind === "model" ? (file ? drawnOf(file, look.parts, look.copies) : []) : [look];
    return { does, drawn };
}

/** `look` in the renderer's words. `host`: whose shaders it draws with, compiling those it doesn't have. */
export function encodeLook3D({ does, drawn }: ReadLook3D, host?: ProgramHost): Uint32Array {
    const w = new Writer();
    w.u(does);
    w.u(drawn.length);
    // Nothing is loaded for these, and what is wrong with a material is said where it is drawn.
    const textures = new TextureTable();
    const report = { unsupported: new Set<string>() };
    const ctx: MaterialContext = { shaders: new ShaderWriter(w, host, undefined, () => w.u(0), () => 0, report), at: { node: "", time: 0 }, textures, report };
    for (const { kind, material } of drawn) {
        w.u(KIND[kind]);
        writeMaterial(w, material, ctx);
    }
    return w.result();
}

type Create = (descriptor: object) => unknown;
interface Device {
    createRenderPipeline: Create;
    createRenderPipelineAsync(descriptor: object): Promise<unknown>;
}

/** Has `device` answer with `create` while `run` does. */
function answering(device: Device, create: Create, run: () => void): void {
    const own = Object.getOwnPropertyDescriptor(device, "createRenderPipeline");
    Object.defineProperty(device, "createRenderPipeline", { value: create, configurable: true, writable: true });
    try {
        run();
    } finally {
        if (own) Object.defineProperty(device, "createRenderPipeline", own);
        else delete (device as Partial<Device>).createRenderPipeline;
    }
}

/** What is being compiled on each device. Its renderers share their pipelines and the list of missing ones, which a second run would replace under the first. */
const running = new WeakMap<Device, Promise<void>>();

/**
 * Compiles a renderer's 3D pipelines before a frame needs them. A browser does it beside the page's own work: the
 * renderer is asked for the pipelines twice, once to take their descriptors from it and once to give it what came of them.
 */
export class Pipelines3D {
    private soon: Promise<void> | null = null;

    constructor(private readonly r: Renderer, private readonly shaders?: ProgramHost) {}

    /** Settles once `look` can be drawn. */
    prepare(look: ReadLook3D): Promise<void> {
        // One that records what is drawn compiles nothing.
        if (!(this.r as Partial<Renderer>).prepare3d) return Promise.resolve();
        const programs: Promise<void>[] = [];
        const words = encodeLook3D(look, this.shaders && {
            program: (scope, packed) => {
                const program = this.shaders!.program(scope, packed);
                programs.push(program.settled);
                return program;
            },
        });
        // Its pipelines are made from an author's shader once the renderer has that.
        if (programs.length > 0) return Promise.all(programs).then(() => this.take(words)).catch(() => {});
        return this.take(words);
    }

    private take(words: Uint32Array): Promise<void> {
        this.r.prepare3d(words);
        // A clip's looks come one after the other, to be compiled beside each other.
        return (this.soon ??= Promise.resolve().then(() => {
            this.soon = null;
            return this.compile();
        }));
    }

    /** Compiles what is known to be drawn and isn't there yet; after a frame, which may have shown a new way all of it is drawn. */
    compile(): Promise<void> {
        const device = this.r.gpu_device() as Device | null;
        const before = device && running.get(device);
        if (before) return before.then(() => this.compile()).catch(() => {});
        if (this.r.missing3d() === 0) return Promise.resolve();
        if (!device) {
            this.r.make3d(true);
            return Promise.resolve();
        }
        // One that fails is compiled, and reported, by the frame that draws with it.
        const run = this.make(device).catch(() => {}).finally(() => running.delete(device));
        running.set(device, run);
        return run;
    }

    private async make(device: Device): Promise<void> {
        const asked: object[] = [];
        answering(device, (descriptor) => asked.push(descriptor) && {}, () => this.r.make3d(false));
        // An author's shader may be one the GPU refuses, which is no reason to leave out the rest: the device says so when asked for it.
        const made = await Promise.allSettled(asked.map((descriptor) => device.createRenderPipelineAsync(descriptor)));
        const create = device.createRenderPipeline;
        answering(device, (descriptor) => {
            const next = made.shift();
            return next?.status === "fulfilled" ? next.value : create.call(device, descriptor);
        }, () => this.r.make3d(true));
    }
}
