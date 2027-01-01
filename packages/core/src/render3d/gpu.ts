import { shaderText, type ShaderCode } from "@/attributes/shape/shaders/source";
import {
    assertResourceCount, shaderResources3D, shaderUniforms3D, type ShaderOptions3D, type ShaderUniforms3D,
} from "./shader";
import type { Material3D } from "./material";
import type { Texture3D, TextureOptions3D } from "./texture";
import type { Geometry3D } from "./geometry";
import type { Blend3D, Transform3D } from "./transform";

/** A buffer a program owns, for a shader, a geometry or another program to read. */
export interface GpuBufferRef3D {
    readonly program: GpuProgram3D;
    readonly buffer: string;
}

/** A grid a program owns, read as a texture; sampler options may be spread over it. */
export interface GpuTextureRef3D extends TextureOptions3D {
    readonly program: GpuProgram3D;
    readonly texture: string;
}

/** A storage buffer: `count` elements of a WGSL `type`, one declared in the program's `types` included. Starts at zero, or at `init`. */
export interface GpuBufferSpec3D {
    readonly type: string;
    readonly count: number;
    /** The buffer's starting bytes, as its scalars in order. */
    readonly init?: ArrayLike<number>;
}

export type GpuGridFormat3D = "rgba16float" | "r32float" | "rgba32float" | "rgba8unorm";

/** A 2D or 3D grid of texels a program writes and a shader samples. */
export interface GpuGridSpec3D {
    /** `"frame"`: as large as the picture. */
    readonly size: readonly [number, number] | readonly [number, number, number] | "frame";
    readonly format: GpuGridFormat3D;
}

/** A compute pass: the source's one `@compute` function, run over every element or texel of a resource (or `[x, y, z]` workgroups). */
export interface GpuKernelPass3D {
    readonly kind: "kernel";
    readonly source: string;
    readonly over: string | readonly [number, number, number];
    readonly repeat: number;
    readonly uniforms?: ShaderUniforms3D;
}

/** `fn texel(in: TexelIn) -> vec4f` for each texel of a grid. */
export interface GpuTexelPass3D {
    readonly kind: "texel";
    readonly source: string;
    readonly over: string;
    readonly repeat: number;
    readonly uniforms?: ShaderUniforms3D;
}

/** `fn element(i: u32, time: f32) -> Element` for each element of a buffer. */
export interface GpuElementPass3D {
    readonly kind: "element";
    readonly source: string;
    readonly over: string;
    readonly repeat: number;
    readonly uniforms?: ShaderUniforms3D;
}

export type GpuTopology3D = "triangle-list" | "triangle-strip" | "line-list" | "line-strip" | "point-list";

/** A render pass with your own `@vertex` and `@fragment` functions, into grids of the program. */
export interface GpuDrawPass3D {
    readonly kind: "draw";
    readonly source: string;
    /** Vertices drawn. */
    readonly count: number;
    /** The grids it draws into, in `@location` order. */
    readonly targets: readonly string[];
    /** Test and write a depth buffer the targets' size. */
    readonly depth?: boolean;
    readonly blend?: Blend3D;
    /** The buffer its counts come from, in place of `count`. */
    readonly indirect?: string;
    readonly topology?: GpuTopology3D;
    readonly uniforms?: ShaderUniforms3D;
}

/** The scene's own objects, drawn into a grid of the program. */
export interface GpuScenePass3D {
    readonly kind: "scene";
    readonly into: string;
    readonly only?: readonly string[];
    readonly material?: Material3D;
}

export type GpuPass3D = GpuKernelPass3D | GpuTexelPass3D | GpuElementPass3D | GpuDrawPass3D | GpuScenePass3D;

/** Whether a pass runs a shader of its author's. */
export function isWrittenPass3D(pass: GpuPass3D): pass is Exclude<GpuPass3D, GpuScenePass3D> {
    return pass.kind !== "scene";
}

/** A surface by what it is made of, one of these, and where: a geometry or a model's file by the transform beside it, a node by its own. */
export interface GpuSurfaceSpec3D extends Pick<Transform3D, "position" | "rotation" | "quaternion" | "scale"> {
    /** A node by its id or `key`: all that it and its children draw, hidden or not. */
    readonly node?: string;
    readonly geometry?: Geometry3D;
    /** A glTF/GLB file, at rest. */
    readonly src?: string;
    /** Only this named part of it. */
    readonly part?: string;
}

/** A surface kernels can ask about; a geometry alone stands in the space of the node that draws the program. */
export type GpuSurface3D = Geometry3D | GpuSurfaceSpec3D;

/** What a program reads and does not own. */
export interface GpuInputs3D {
    readonly textures?: Readonly<Record<string, Texture3D | GpuTextureRef3D>>;
    readonly buffers?: Readonly<Record<string, GpuBufferRef3D>>;
    /** One called `land` gives `nearest_land(p, reach)` and `trace_land(origin, dir)`, and counts as one of the buffers. */
    readonly surfaces?: Readonly<Record<string, GpuSurface3D>>;
}

/**
 * WGSL compute (and raw draws) over buffers and grids of its own. A value: a backend knows it by its structure
 * (everything but uniform values, {@link programKey3D}) and the node that drew it, so building it afresh every frame
 * is the same program.
 */
export interface GpuProgram3D<B extends string = string, T extends string = string> {
    /** `"program"` runs whole every frame; `"sim"` advances by `step` and carries its state. */
    readonly gpu: "program" | "sim";
    /** WGSL structs every pass sees. */
    readonly types: string;
    readonly bufferSpecs: Readonly<Record<string, GpuBufferSpec3D>>;
    readonly textureSpecs: Readonly<Record<string, GpuGridSpec3D>>;
    readonly inputs: GpuInputs3D;
    readonly uniforms: ShaderUniforms3D;
    readonly passes: readonly GpuPass3D[];
    /** Each of its buffers, to hand on. */
    readonly buffers: { readonly [K in B]: GpuBufferRef3D };
    /** Each of its grids, to hand on. */
    readonly textures: { readonly [K in T]: GpuTextureRef3D };
    /** A sim's seconds per step. */
    readonly step?: number;
    /** Seconds of simulated time between the states a backend keeps to seek from. */
    readonly checkpoint?: number;
    readonly seed?: number;
    /** What a sim runs once, before its first step. */
    readonly init?: readonly GpuPass3D[];
}

/** What {@link Gpu.program} takes. */
export interface GpuProgramOptions3D<B extends string = string, T extends string = string> {
    types?: ShaderCode;
    buffers?: Readonly<Record<B, GpuBufferSpec3D>>;
    textures?: Readonly<Record<T, GpuGridSpec3D>>;
    inputs?: GpuInputs3D;
    uniforms?: ShaderOptions3D["uniforms"];
    passes: readonly GpuPass3D[];
}

/** What {@link Gpu.sim} takes. */
export interface GpuSimOptions3D<B extends string = string, T extends string = string> extends GpuProgramOptions3D<B, T> {
    step: number;
    checkpoint?: number;
    seed?: number;
    init?: readonly GpuPass3D[];
}

function buffer(o: { type: string; count: number; init?: ArrayLike<number> }): GpuBufferSpec3D {
    if (typeof o.type !== "string" || o.type.trim() === "") throw new TypeError("Gpu.buffer needs `type`, the WGSL type of one element.");
    assertCount("Gpu.buffer", "count", o.count);
    return { type: o.type, count: o.count, ...(o.init !== undefined && { init: o.init }) };
}

function grid(
    size: GpuGridSpec3D["size"],
    o?: { format?: GpuGridFormat3D },
): GpuGridSpec3D {
    if (size === "frame") return { size, format: o?.format ?? "rgba16float" };
    if (!Array.isArray(size) || size.length !== 2 && size.length !== 3) throw new TypeError('Gpu.grid takes [width, height], [width, height, depth] or "frame", as large as the picture.');
    for (const length of size) assertCount("Gpu.grid", "each size", length);
    return { size, format: o?.format ?? "rgba16float" };
}

function kernel(
    code: ShaderCode,
    o: { over: string | readonly [number, number, number]; repeat?: number; uniforms?: ShaderOptions3D["uniforms"] },
): GpuKernelPass3D {
    const source = shaderText("Gpu.kernel", code);
    if (o.repeat !== undefined) assertCount("Gpu.kernel", "repeat", o.repeat);
    const uniforms = shaderUniforms3D("Gpu.kernel", o.uniforms, [source]);
    return { kind: "kernel", source, over: o.over, repeat: o.repeat ?? 1, ...(uniforms && { uniforms }) };
}

function draw(
    code: ShaderCode,
    o: {
        count: number; targets: readonly string[]; depth?: boolean; blend?: Blend3D; indirect?: string;
        topology?: GpuTopology3D; uniforms?: ShaderOptions3D["uniforms"];
    },
): GpuDrawPass3D {
    const source = shaderText("Gpu.draw", code);
    assertCount("Gpu.draw", "count", o.count);
    if (o.targets.length === 0) throw new TypeError("Gpu.draw needs `targets`, the grids it draws into.");
    const uniforms = shaderUniforms3D("Gpu.draw", o.uniforms, [source]);
    return {
        kind: "draw", source, count: o.count, targets: o.targets,
        ...(o.depth !== undefined && { depth: o.depth }),
        ...(o.blend !== undefined && { blend: o.blend }),
        ...(o.indirect !== undefined && { indirect: o.indirect }),
        ...(o.topology !== undefined && { topology: o.topology }),
        ...(uniforms && { uniforms }),
    };
}

/**
 * Draws objects of the scene into a grid, from its camera: a pixel of the picture and the grid's texel at the same `uv` show the
 * same place. In linear light, premultiplied, before fog, tone curve and post, and nothing where nothing is.
 *
 *   const ink = Gpu.program({
 *       textures: { shapes: Gpu.grid("frame") },
 *       passes: [Gpu.scene({ into: "shapes", only: ["hero"], material: Mat.lit({ fill: "white", lighting: Lighting.unlit() }) })],
 *   });
 *   <scene3d post={[Post.shader(LINES, { textures: { shapes: ink.textures.shapes } })]} />
 */
function scene(o: {
    /** The grid, a 2D one of `"rgba16float"`. */
    into: string;
    /** The nodes it draws, by `key` or `id`, each with all that is in it. All there are, unset. */
    only?: readonly string[];
    /** What their meshes and lines are made of there. What they are made of, unset. */
    material?: Material3D;
}): GpuScenePass3D {
    if (typeof o?.into !== "string") throw new TypeError("Gpu.scene needs `into`, the grid it draws into.");
    if (o.only !== undefined && !(Array.isArray(o.only) && o.only.every((name) => typeof name === "string"))) {
        throw new TypeError("Gpu.scene: `only` is a list of nodes, by the `key` or `id` of each.");
    }
    return { kind: "scene", into: o.into, ...(o.only && { only: o.only }), ...(o.material && { material: o.material }) };
}

/** @internal */
export function gpuProgram3D<B extends string, T extends string>(
    where: string,
    gpu: "program" | "sim",
    o: GpuProgramOptions3D<B, T> & Partial<Pick<GpuSimOptions3D, "step" | "checkpoint" | "seed" | "init">>,
): GpuProgram3D<B, T> {
    const bufferSpecs = (shaderResources3D(where, "buffer", o.buffers) ?? {}) as Readonly<Record<string, GpuBufferSpec3D>>;
    const textureSpecs = (shaderResources3D(where, "texture", o.textures) ?? {}) as Readonly<Record<string, GpuGridSpec3D>>;
    const inputTextures = shaderResources3D(where, "texture", o.inputs?.textures);
    const inputBuffers = shaderResources3D(where, "buffer", o.inputs?.buffers);
    const inputSurfaces = shaderResources3D(where, "surface", o.inputs?.surfaces);
    for (const name in inputSurfaces) assertSurface(where, name, inputSurfaces[name]);
    const names = [bufferSpecs, textureSpecs, inputTextures ?? {}, inputBuffers ?? {}, inputSurfaces ?? {}].flatMap((bag) => Object.keys(bag));
    const twice = names.find((name, i) => names.indexOf(name) !== i);
    if (twice !== undefined) throw new TypeError(`${where} names "${twice}" twice; a program's buffers, textures and inputs share one set of names.`);
    assertResourceCount(where, "texture", Object.keys(textureSpecs).length + Object.keys(inputTextures ?? {}).length);
    assertResourceCount(where, "buffer", Object.keys(bufferSpecs).length + Object.keys(inputBuffers ?? {}).length + Object.keys(inputSurfaces ?? {}).length);

    const passes = [...o.passes];
    if (passes.length === 0) throw new TypeError(`${where} needs at least one pass.`);
    const init = o.init && [...o.init];
    const over = new Set(names.filter((name) => !Object.hasOwn(inputSurfaces ?? {}, name)));
    for (const pass of [...passes, ...(init ?? [])]) assertPass(where, pass, over, bufferSpecs, textureSpecs);

    if (gpu === "sim") {
        if ([...passes, ...(init ?? [])].some((pass) => pass.kind === "scene")) throw new TypeError(`${where} can't draw the scene: its steps are of other moments than the picture. Draw it in a Gpu.program and read that.`);
        const frame = Object.keys(textureSpecs).find((name) => textureSpecs[name].size === "frame");
        if (frame !== undefined) throw new TypeError(`${where}: "${frame}" is as large as the picture, and what a simulation comes to can't hang on that. Give it a size.`);
    }

    const types = typeof o.types === "object" ? shaderText(where, o.types) : o.types ?? "";
    const sources = [types, ...[...passes, ...(init ?? [])].filter(isWrittenPass3D).map((pass) => pass.source)];
    const buffers: Record<string, GpuBufferRef3D> = {};
    const textures: Record<string, GpuTextureRef3D> = {};
    const program: GpuProgram3D = {
        gpu,
        types,
        bufferSpecs,
        textureSpecs,
        inputs: { ...(inputTextures && { textures: inputTextures }), ...(inputBuffers && { buffers: inputBuffers }), ...(inputSurfaces && Object.keys(inputSurfaces).length > 0 && { surfaces: inputSurfaces }) },
        uniforms: shaderUniforms3D(where, o.uniforms, sources) ?? {},
        passes,
        buffers,
        textures,
        ...(o.step !== undefined && { step: o.step }),
        ...(o.checkpoint !== undefined && { checkpoint: o.checkpoint }),
        ...(o.seed !== undefined && { seed: o.seed }),
        ...(init && { init }),
    };
    for (const name of Object.keys(bufferSpecs)) buffers[name] = { program, buffer: name };
    for (const name of Object.keys(textureSpecs)) textures[name] = { program, texture: name };
    return program as GpuProgram3D<B, T>;
}

function assertPass(
    where: string, pass: GpuPass3D, names: ReadonlySet<string>,
    buffers: Readonly<Record<string, unknown>>, textures: Readonly<Record<string, GpuGridSpec3D>>,
): void {
    if (pass.kind === "scene") {
        const grid = Object.hasOwn(textures, pass.into) ? textures[pass.into] : null;
        if (!grid) throw new TypeError(`${where}: Gpu.scene draws into "${pass.into}", which is none of its textures.`);
        if (grid.format !== "rgba16float" || grid.size.length === 3) throw new TypeError(`${where}: Gpu.scene draws into a grid of two sides and the format "rgba16float", which "${pass.into}" isn't.`);
        return;
    }
    if (pass.kind === "draw") {
        for (const target of pass.targets) {
            if (!(target in textures)) throw new TypeError(`${where}: a draw's target "${target}" is none of its textures.`);
        }
        if (pass.indirect !== undefined && !(pass.indirect in buffers)) {
            throw new TypeError(`${where}: a draw's indirect "${pass.indirect}" is none of its buffers.`);
        }
        return;
    }
    if (typeof pass.over === "string") {
        if (!names.has(pass.over)) throw new TypeError(`${where}: a pass runs over "${pass.over}", which is none of its buffers or textures.`);
        return;
    }
    if (pass.over.length !== 3) throw new TypeError(`${where}: a pass runs over a resource's name, or [x, y, z] workgroups.`);
    for (const groups of pass.over) assertCount(where, "each workgroup count", groups);
}

function assertSurface(where: string, name: string, surface: GpuSurface3D): void {
    if (typeof surface !== "object" || surface === null) throw new TypeError(`${where}: the surface "${name}" is a geometry, or { node }, { geometry } or { src }.`);
    if ("type" in surface) return;
    const { node, geometry, src, position, rotation, quaternion, scale } = surface;
    if ([node, geometry, src].filter((of) => of !== undefined).length !== 1) throw new TypeError(`${where}: the surface "${name}" is made of one of \`node\`, \`geometry\` and \`src\`.`);
    if (node !== undefined && [position, rotation, quaternion, scale].some((of) => of !== undefined)) throw new TypeError(`${where}: the surface "${name}" is a node, which stands where it stands. Move the node.`);
}

function assertCount(where: string, what: string, count: number): void {
    if (Number.isInteger(count) && count > 0) return;
    throw new TypeError(`${where}: ${what} must be a whole number above 0, not ${String(count)}.`);
}

function assertSeconds(where: string, what: string, seconds: number): void {
    if (Number.isFinite(seconds) && seconds > 0) return;
    throw new TypeError(`${where}: ${what} must be seconds above 0, not ${String(seconds)}.`);
}

/**
 * WGSL compute programs. `Gpu.program` runs its passes each frame; `Gpu.sim` carries its state from step to step and
 * can be scrubbed: the state at `t` is the replay from its first step, whichever way `t` was reached.
 *
 *   const erode = Gpu.program({
 *       types: `struct Cell { height: f32, water: f32 }`,
 *       buffers: { cells: Gpu.buffer({ type: "Cell", count: 512 * 512 }) },
 *       textures: { relief: Gpu.grid([512, 512]) },
 *       passes: [Gpu.kernel(WEAR, { over: "cells", repeat: 60 }), Gpu.kernel(BAKE, { over: "relief" })],
 *   });
 *   Mat.shader(TERRAIN, { textures: { relief: erode.textures.relief } })
 */
export const Gpu = {
    buffer,
    grid,
    kernel,
    draw,
    scene,
    program<B extends string = never, T extends string = never>(o: GpuProgramOptions3D<B, T>): GpuProgram3D<B, T> {
        return gpuProgram3D("Gpu.program", "program", o);
    },
    sim<B extends string = never, T extends string = never>(o: GpuSimOptions3D<B, T>): GpuProgram3D<B, T> {
        assertSeconds("Gpu.sim", "`step`", o.step);
        if (o.checkpoint !== undefined) assertSeconds("Gpu.sim", "`checkpoint`", o.checkpoint);
        return gpuProgram3D("Gpu.sim", "sim", o);
    },
} as const;

/** Buffers computed on the GPU, one function per element. */
export const Buf = {
    /** `fn element(i: u32, time: f32) -> Element` for each of `count` elements; the source (or `types`) declares `struct Element`. */
    compute(code: ShaderCode, o: ShaderOptions3D & { count: number; types?: ShaderCode }): GpuBufferRef3D {
        const source = shaderText("Buf.compute", code);
        return gpuProgram3D("Buf.compute", "program", {
            types: o.types,
            buffers: { elements: buffer({ type: "Element", count: o.count }) },
            inputs: { textures: o.textures, buffers: o.buffers },
            uniforms: o.uniforms,
            passes: [{ kind: "element", source, over: "elements", repeat: 1 }],
        }).buffers.elements;
    },
} as const;

/** `Tex.shader`'s program and its grid. @internal */
export function shaderTexture3D(
    code: ShaderCode,
    o: ShaderOptions3D & TextureOptions3D & { width: number; height: number },
): GpuTextureRef3D {
    const source = shaderText("Tex.shader", code);
    const { width, height, uniforms, textures, buffers, ...sampler } = o;
    const program = gpuProgram3D("Tex.shader", "program", {
        textures: { texels: grid([width, height]) },
        inputs: { textures, buffers },
        uniforms,
        passes: [{ kind: "texel", source, over: "texels", repeat: 1 }],
    });
    return { ...sampler, ...program.textures.texels };
}

export function isGpuTextureRef3D(value: unknown): value is GpuTextureRef3D {
    return typeof value === "object" && value !== null && "program" in value && "texture" in value;
}

export function isGpuBufferRef3D(value: unknown): value is GpuBufferRef3D {
    return typeof value === "object" && value !== null && "program" in value && "buffer" in value;
}

const programKeys = new WeakMap<GpuProgram3D, string>();

/** A program's structure as a short key: equal for two programs that differ only in uniform values, however often they are built. */
export function programKey3D(program: GpuProgram3D): string {
    return keyOf(program, new Set());
}

/** The key a sim's state is held under: the node that drew it (`""` for a scene-wide shader) and its structure. */
export function simKey3D(node: string, program: GpuProgram3D): string {
    return `${node}|${programKey3D(program)}`;
}

function keyOf(program: GpuProgram3D, open: Set<GpuProgram3D>): string {
    let key = programKeys.get(program);
    if (key !== undefined) return key;
    // A program cannot read itself through a builder; a hand-built one that does ends here.
    if (open.has(program)) return "self";
    open.add(program);
    const sorted = (bag: Readonly<Record<string, unknown>> | undefined, describe: (value: never) => unknown) =>
        Object.keys(bag ?? {}).sort().map((name) => [name, describe(bag![name] as never)]);
    // As the values of a shader, those of a material don't count.
    const pass = (p: GpuPass3D) => ({ ...p, uniforms: undefined, material: undefined });
    key = hash(JSON.stringify([
        program.gpu, program.types,
        sorted(program.bufferSpecs, (spec: GpuBufferSpec3D) => [spec.type, spec.count, spec.init === undefined ? null : dataKey(spec.init)]),
        sorted(program.textureSpecs, (spec: GpuGridSpec3D) => [spec.size, spec.format]),
        sorted(program.inputs.textures, (texture: Texture3D | GpuTextureRef3D) => textureKey(texture, open)),
        sorted(program.inputs.buffers, (ref: GpuBufferRef3D) => [keyOf(ref.program, open), ref.buffer]),
        program.passes.map(pass), (program.init ?? []).map(pass),
        program.step ?? null, program.checkpoint ?? null, program.seed ?? null,
        // By what it is, not by its shape: one that changes shape is still the same program.
        ...(program.inputs.surfaces ? [sorted(program.inputs.surfaces, (of: GpuSurface3D) => ("type" in of ? of.type : [of.node, of.geometry?.type, of.src, of.part]))] : []),
    ]));
    open.delete(program);
    programKeys.set(program, key);
    return key;
}

/** What an input texture is, as far as a program's structure goes: a surface's pixels are live, so only its size counts. */
function textureKey(texture: Texture3D | GpuTextureRef3D, open: Set<GpuProgram3D>): unknown {
    if (typeof texture === "string") return texture;
    if (isGpuTextureRef3D(texture)) {
        const { program, ...rest } = texture;
        return [keyOf(program, open), rest];
    }
    if ("data" in texture) {
        const { data, ...rest } = texture;
        return [dataKey(data), rest];
    }
    if ("source" in texture) return ["surface", texture.width, texture.height];
    return texture;
}

const dataKeys = new WeakMap<object, string>();

function dataKey(data: ArrayLike<number>): string {
    let key = dataKeys.get(data);
    if (key === undefined) {
        const words = new Uint32Array(Float64Array.from(data).buffer);
        dataKeys.set(data, key = mix(words.length, (i) => words[i]));
    }
    return key;
}

function hash(text: string): string {
    return mix(text.length, (i) => text.charCodeAt(i));
}

/** cyrb53: 53 bits of hash, in base 36. */
function mix(length: number, at: (i: number) => number): string {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < length; i++) {
        const v = at(i);
        a = Math.imul(a ^ v, 2654435761);
        b = Math.imul(b ^ v, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
