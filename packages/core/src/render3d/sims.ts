import { lerpUniformValue, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import type { Node } from "@/components/trees/node/node";
import { isWrittenPass3D, simKey3D, type GpuPass3D, type GpuProgram3D } from "./gpu";
import type { ShaderUniforms3D } from "./shader";
import { sameSurfaces3D, surfacesOf3D, SURFACE_PLACE, type FoundSurface3D } from "./surfaces3d";
import type { Scene3D } from "./scene3d";
import { forEachProgram3D } from "./walk";

/** A simulation's uniforms step by step: `values[k]` is what step `k` had, at `k * step` seconds. One entry alone is every step's. */
export interface SimTrack3D {
    readonly step: number;
    readonly values: readonly ShaderUniforms3D[];
    /** Its surfaces as they were when they were first there, and which of them have had another shape since. Where they are is in `values`. @internal */
    readonly surfaces?: readonly FoundSurface3D[];
    /** @internal */
    readonly reshaped?: readonly string[];
}

/** One simulation a scene reads, under its {@link simKey3D}. */
export interface Sim3D {
    readonly key: string;
    /** @internal */
    readonly program: GpuProgram3D;
    readonly track: SimTrack3D;
}

/** A simulation as a scene recorded it: who drew it, how long that has run, and its uniforms now. @internal */
export interface RecordedSim3D {
    readonly key: string;
    readonly node: string;
    readonly program: GpuProgram3D;
    readonly elapsed: number;
    /** With where each of its surfaces is, under {@link SURFACE_PLACE} and its name. */
    readonly uniforms: ShaderUniforms3D;
    readonly surfaces: readonly FoundSurface3D[];
}

/** What knows a viewport's scene at other times than the one it is drawn at: the clip it belongs to. @internal */
export interface SimPast3D {
    /** The uniforms a simulation `viewport` draws had at each step so far. */
    valuesOf(viewport: Node, sim: RecordedSim3D): readonly ShaderUniforms3D[];
    /** Its surfaces over those steps. */
    surfacesOf(viewport: Node, sim: RecordedSim3D): Pick<SimTrack3D, "surfaces" | "reshaped">;
    /** What `viewport` draws as its document writes it, before any command and whatever comes and goes; `null` where nothing in it ever changes. */
    atRest(viewport: Node): Scene3D | null;
    /** `viewport`'s scene as it was at the last of `fps` steps a second; `null` where that is what it is now. */
    held(viewport: Node, fps: number): Scene3D | null;
    /** `viewport`'s scene as node `id` was last in it, or will first be, where it is not there now; `null` for a node that never is. */
    lastWith(viewport: Node, id: string): Scene3D | null;
}

/** Every simulation `scene` reads, each once per node. @internal */
export function recordedSims3D(scene: Scene3D): RecordedSim3D[] {
    const found = new Map<string, RecordedSim3D>();
    forEachProgram3D(scene, (program, node, time) => {
        if (program.gpu !== "sim") return;
        let key = simKey3D(node, program);
        // Two of one node that only differ in the shape of what they ask about.
        for (let known = found.get(key); known; known = found.get(key += "'")) if (sameSurfaces3D(known.program, program)) return;
        const surfaces = surfacesOf3D(scene, node, program), uniforms = simUniforms3D(program);
        const places = surfaces.filter((s) => !s.problem).map((s) => [SURFACE_PLACE + s.name, s.place]);
        found.set(key, { key, node, program, elapsed: time ?? 0, uniforms: places.length ? { ...uniforms, ...Object.fromEntries(places) } : uniforms, surfaces });
    });
    return [...found.values()];
}

/**
 * A sim's uniforms as its track carries them: the program's under their own names, and what one pass adds under
 * `"<pass index>.<name>"` (`"init.<index>.<name>"` for a pass of `init`).
 */
export function simUniforms3D(program: GpuProgram3D): ShaderUniforms3D {
    const out: Record<string, number | boolean | readonly number[]> = { ...program.uniforms };
    const own = (passes: readonly GpuPass3D[] | undefined, prefix: string): void => {
        passes?.forEach((pass, i) => {
            if (isWrittenPass3D(pass)) for (const name in pass.uniforms) out[`${prefix}${i}.${name}`] = pass.uniforms[name];
        });
    };
    own(program.passes, "");
    own(program.init, "init.");
    return out;
}

/** The whole steps a sim has taken by `elapsed` seconds; a step within float error of taken counts as taken. */
export function simSteps3D(elapsed: number, step: number): number {
    const steps = elapsed / step;
    const nearest = Math.round(steps);
    return Math.max(0, Math.abs(steps - nearest) <= 1e-9 * Math.max(1, Math.abs(steps)) ? nearest : Math.floor(steps));
}

/** Uniforms between two evaluations; a value whose shape changed swaps halfway. @internal */
export function lerpSimUniforms3D(from: ShaderUniforms3D, to: ShaderUniforms3D, t: number): ShaderUniforms3D {
    if (t <= 0 || from === to) return from;
    if (t >= 1) return to;
    const out: Record<string, ShaderUniforms3D[string]> = {};
    for (const name of Object.keys({ ...from, ...to })) {
        const a = from[name], b = to[name];
        if (a === undefined || b === undefined || typeof a === "boolean" || typeof b === "boolean") out[name] = t < 0.5 ? a ?? b : b ?? a;
        else out[name] = lerpUniformValue(a as ShaderUniformRecord[string], b as ShaderUniformRecord[string], t);
    }
    return out;
}

/** @internal */
export function sameSimUniforms3D(a: ShaderUniforms3D, b: ShaderUniforms3D): boolean {
    if (a === b) return true;
    const names = Object.keys(a);
    if (names.length !== Object.keys(b).length) return false;
    return names.every((name) => {
        const x = a[name], y = b[name];
        if (x === y) return true;
        return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]);
    });
}
