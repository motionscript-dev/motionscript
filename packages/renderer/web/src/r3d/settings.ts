// What a scene is lit by, seen from and stands in, as words.

import {
    parseColor, cameraIssues3D, fitCamera3D, fitLight3D, LENS_DEFAULTS, isParallel3D, lightColor3D, lightIssues3D, lightScripts3D, resolveCameraPlacement, sunPlace3D, TWO_LENSES, wholeLight3D,
    type Lens3D, type CameraData3D, type Color, type EnvironmentData3D, type LightData3D, type LightType3D, type RenderSurface, type Solid, resolveTexture3D, studioData3D, studioPanel3D, type StudioData3D,
} from "@motionscript/core";
import type { ModelFile } from "./gltf";
import { castsWritten, type ShaderScope3D, ShaderWriter } from "./programs";
import type { MaskPicture } from "./scatter";
import type { SolidMesh } from "./solids";
import type { SkySun } from "./sun";
import type { Picture3D } from "./textures";
import { type VecIn, vec, type EncodeReport, Writer, writeTransform } from "./writer";

const LIGHT: Record<LightType3D, number> = { ambient: 0, sky: 1, sun: 2, lamp: 3, spot: 4, softBox: 5, shader: 4 };

/** Whether there is a light to write; one that is written wrong is said, and what of it makes sense is drawn. */
export function lit(l: LightData3D, node: string, report: EncodeReport): boolean {
    for (const message of lightIssues3D(l)) report.issues?.push({ kind: "data", feature: `3d:light:${String((l as { type?: unknown } | null)?.type)}`, message, ...(node && { nodeId: node }) });
    const type = (l as { type?: string } | null)?.type ?? "";
    return Object.hasOwn(LIGHT, type) && (type !== "shader" || lightScripts3D(l).light !== undefined);
}

export function writeLight(w: Writer, written: LightData3D, shaders: ShaderWriter, at: ShaderScope3D, report: EncodeReport): void {
    const l = fitLight3D(written);
    const all = wholeLight3D(l), parallel = isParallel3D(l);
    const num = (key: string) => Number(all[key] ?? 0);
    const strength = Math.max(num("intensity"), 0);
    const colour = (key: string) => {
        const value = all[key] as Color | undefined;
        const kelvin = l.type === "sky" ? undefined : (all.temperature as number | undefined);
        const rgb = value === undefined ? [0, 0, 0] : lightColor3D(typeof value === "string" ? parseColor(value) : value, kelvin);
        for (const v of rgb) w.f(v * strength);
    };
    w.u(parallel ? LIGHT.sun : LIGHT[l.type]);
    colour(l.type === "sky" ? "sky" : "color");
    colour("ground");
    w.v3(parallel ? sunPlace3D(num("orbit"), num("elevation")) : vec(all.position as VecIn));
    w.vec(all.target as VecIn);
    w.f(num("distance"));
    w.f(num("angle"));
    w.f(num("penumbra"));
    w.u(all.shadow ? 1 : 0);
    w.f(num("size"));
    w.f(num("width"));
    w.f(num("height"));
    const { light, shadow } = lightScripts3D(written);
    for (const script of [light, shadow]) {
        w.u(script ? 1 : 0);
        const p = script && shaders.shader("light", script, at);
        if (p && script === shadow && !castsWritten(p)) {
            report.issues?.push({ kind: "data", feature: "3d:light:shadow", message: "A light's `shadow` takes a script with a `fn shadow(in: ShadowIn) -> vec3f`, and this one has none: the shadow is as it is without.", ...(at.node && { nodeId: at.node }) });
        }
    }
}

export function writeCamera(w: Writer, written: CameraData3D, node: string, report: EncodeReport): void {
    const c = fitCamera3D(written);
    for (const message of cameraIssues3D(written)) report.issues?.push({ kind: "data", feature: "3d:camera", message, ...(node && { nodeId: node }) });
    const placement = resolveCameraPlacement(c);
    const lens: Lens3D = c.type === "orthographic" ? {} : c;
    if (lens.lens !== undefined && lens.fov !== undefined) report.issues?.push({ kind: "data", feature: "3d:camera:lens", message: TWO_LENSES, ...(node && { nodeId: node }) });
    w.u(c.type === "orthographic" ? 1 : 0);
    writeTransform(w, { ...c, position: placement.position, lookAt: placement.lookAt });
    w.f(lens.fov);
    w.f(lens.lens ?? LENS_DEFAULTS.lens);
    w.f(lens.sensor ?? LENS_DEFAULTS.sensor);
    w.f(lens.fStop ?? 0);
    const looks = looksAt(c), focus = lens.focus ?? looks ?? Infinity;
    w.u(typeof focus === "number" ? 0 : 1);
    w.v3(typeof focus === "number" ? { x: focus, y: 0, z: 0 } : vec(focus as VecIn));
    w.f(c.type === "orthographic" ? c.frustumHeight : undefined);
    w.f(c.near);
    w.f(c.far);
    w.f(looks);
}

/** How far a camera is from what it looks at, where it says. */
export function looksAt(c: CameraData3D | null): number | undefined {
    if (!c) return undefined;
    const { position, lookAt } = resolveCameraPlacement(c);
    if (lookAt === undefined) return c.distance;
    const p = vec(position as VecIn), t = vec(lookAt as VecIn);
    return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
}

/** What of a scene's surroundings the host knows. */
export interface SceneHost {
    /** The id an environment's picture is uploaded under, and the sun taken out of it. */
    panorama?(environment: EnvironmentData3D): { id: number; sun?: SkySun } | null;
    /** Drawn pixels in one of the viewport's. */
    pixelRatio?: number;
    /** A pixel shows one place of the scene: none of its samples are mixed. */
    single?: boolean;
    /** How much of what the scene asks of rays is done. */
    rays?: RenderSurface["rays"];
    /** A model file, once it is loaded. */
    model?(src: string): ModelFile | null;
    /** Whether the picture at `src` is loaded. A material is drawn as if it hadn't one that isn't. */
    picture?(src: string): boolean;
    /** The gray values of a loaded picture, for a scatter to be masked with. */
    mask?(src: string): MaskPicture | null;
    /** The mesh of a solid. Null where there is none; why is the host's to say. */
    solid?(solid: Solid, node: string): SolidMesh | null;
}

export function isHere(texture: Picture3D, host: SceneHost | undefined): boolean {
    const t = resolveTexture3D(texture);
    return !host?.picture || !("src" in t) || host.picture(t.src);
}

interface Surroundings {
    of: EnvironmentData3D;
    weight: number;
    picture?: { id: number; sun?: SkySun };
    /** It stands in for a sky that isn't there, to light the scene and not to be seen. */
    lost?: boolean;
}

/** An environment the renderer can draw, or nothing and why. */
export function writable(of: EnvironmentData3D, weight: number, host: SceneHost | undefined, report: EncodeReport): Surroundings[] {
    // The renderer drops a picture no share is drawn of, and the host must not count it as uploaded.
    if (weight <= 0) return [];
    if (of.shader) return [{ of, weight }];
    const files = of.src ?? of.faces;
    if (files === undefined) return of.studio ? [{ of, weight }] : [];
    const picture = host?.panorama?.(of);
    if (!picture) {
        // Why is the loader's to say. Something has to light what has no lights of its own.
        report.unsupported.add("environment-not-loaded");
        return [{ of: { studio: studioData3D(), intensity: of.intensity }, weight, lost: true }];
    }
    if (of.sun && !picture.sun) {
        report.issues?.push({ kind: "missing", feature: `environment:sun:${files}`, message: `The sky "${files}" has no clear sun to make a light of, small and far brighter than all around it (it may be overcast, or hidden): it lights the scene as it is, and casts no shadow. Add a sun light, or leave out \`sun\`.` });
    }
    return [{ of, weight, picture }];
}

export function writeStudio(w: Writer, { floor, backdrop, panels }: StudioData3D): void {
    w.color(floor);
    w.color(backdrop);
    w.u(panels.length);
    for (const given of panels) {
        const p = studioPanel3D(given);
        w.vec(p.position as VecIn);
        w.f(p.width);
        w.f(p.height);
        w.f(p.softness);
        w.color(p.color);
        w.f(p.intensity);
    }
}
