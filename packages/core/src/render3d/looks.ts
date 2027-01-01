/** What a renderer has to compile before it can draw a scene, told apart from the values that only feed it: a {@link Look3D} is the same for every frame of a tween but the one where a coat or a picture first appears, so it can be loaded ahead like a picture. */

import { lightScripts3D } from "./light";
import { lightingOf, type LightingData3D } from "./lighting";
import { parseColor, type Color } from "@/attributes/shape/fill/color/parser";
import type { Graphics3D, Graphics3DOp, MaterialParts3D } from "./graphics3d";
import { isGpuTextureRef3D, isWrittenPass3D, type GpuBufferRef3D, type GpuPass3D, type GpuProgram3D, type GpuTextureRef3D } from "./gpu";
import { isPlain3D, type LitMaterial3D, type Material3D, type MaterialCommon3D, type MaterialMaps3D, type SurfaceMaterial3D } from "./material";
import { isBasicLit, isLitMaterial3D, onFolds3D, overSurface3D, partMaterial3D, resolveLitMaterial3D, type ResolvedLitMaterial3D } from "./material-lit";
import { Mask, type Mask3D } from "./masks";
import { masksOfLayer, type MaterialLayer3D } from "./material-layers";
import type { Scene3D } from "./scene3d";
import type { ShaderSource3D } from "./shader";
import { isNoiseTexture3D, type Texture3D } from "./texture";

/** What the scene lights it by of an author's (`Light.shader`), in the order a frame has them. */
interface LitBy3D {
    readonly lights?: readonly ShaderSource3D[];
}

export type Look3D = LitBy3D & (
    /** A drawable, with a material that has every group and picture the real one has, and none of their values. */
    | {
          readonly kind: "mesh" | "points" | "line" | "sprite" | "particles" | "copies"; readonly material: Material3D;
          /** Its mesh or its copies have colours of their own. */
          readonly colored?: true;
      }
    /** A model's own materials, with what is different in them; `copies` of it, for `scatter`. */
    | { readonly kind: "model"; readonly src: string; readonly parts?: MaterialParts3D; readonly copies?: true; readonly lighting?: LightingData3D }
    /** What a scene does with all it draws. */
    | { readonly kind: "frame"; readonly fog?: boolean; readonly indirect?: boolean; readonly bounce?: boolean; readonly reflections?: boolean; readonly background?: boolean; readonly shadows?: boolean; readonly lensBlur?: boolean; readonly bloom?: boolean; readonly softBoxes?: boolean; readonly manyLights?: boolean; readonly litByRays?: boolean; readonly mirroredByRays?: boolean; readonly tone?: ShaderSource3D }
);

const PICTURE = "picture";

/** The distinct looks of a drawable list or a scene. */
export function looksOf3D(g3: Graphics3D | Scene3D): Look3D[] {
    const looks = new Map<string, Look3D>();
    const lights = bareLights(g3);
    const add = (look: Look3D) => looks.set(JSON.stringify(look), lights.length > 0 && look.kind !== "frame" ? { ...look, lights } : look);
    const meshes = new Set<Material3D>(), coloredMeshes = new Set<Material3D>();
    const lighting = "lightingDescriptor" in g3 ? g3.lightingDescriptor() : null;
    const lit = bareLighting(lighting);
    for (const op of g3.ops()) {
        switch (op.kind) {
            case "mesh":
            case "instances": {
                const all = [op.material, ...Object.values(op.parts ?? {}).map((part) => partMaterial3D(op.material, part))];
                for (const m of all) {
                    // How the vertices of a program's mesh come in is only known once it runs.
                    const material = m?.type === "surface" && op.geometry.type === "gpu" ? null : bareMaterial3D(m, lighting);
                    if (!material) continue;
                    const colored = isColored(op, m);
                    const known = colored ? coloredMeshes : meshes;
                    if (!known.has(material)) add({ kind: "mesh", material, ...(colored && { colored }) });
                    known.add(material);
                }
                break;
            }
            case "line": {
                // In metres it is a body as any other.
                const material = bareMaterial3D(op.material, lighting);
                if (material) add(op.shape.weightUnit === "m" ? { kind: "mesh", material, colored: true } : { kind: "line", material });
                break;
            }
            case "points":
            case "sprite":
            case "particles": {
                const material = bareMaterial3D(op.material, lighting);
                const blended = op.kind === "particles" && (op.sort !== undefined || (op.soft ?? 0) > 0);
                const colored = op.kind === "points" && isColored(op, op.material);
                if (material) add({ kind: op.kind, material: blended ? { ...material, transparent: true } : material, ...(colored && { colored }) });
                break;
            }
            case "scatter":
                for (const { src, material, parts } of op.things) {
                    if (src !== undefined) add({ kind: "model", src, ...(parts && { parts: bareParts(parts) }), copies: true, ...lit });
                    else for (const m of [material, ...Object.values(parts ?? {}).map((part) => partMaterial3D(material, part))]) {
                        const bare = bareMaterial3D(m, lighting);
                        if (bare) add({ kind: "copies", material: bare });
                    }
                }
                break;
            case "model":
                add({ kind: "model", src: op.src, ...(op.parts && { parts: bareParts(op.parts) }), ...lit });
                break;
        }
    }
    // Structural, not `instanceof`: `scene3d` reads what this module does.
    if ("postEffects" in g3) {
        const post = new Set(g3.postEffects().map((p) => p.type));
        const lights = g3.ops().flatMap((op) => (op.kind === "light" ? [op.light.type] : []));
        const indirect = g3.indirectSettings(), tone = g3.toneSettings()?.mapping;
        const frame = {
            ...(g3.fogDescriptor() && { fog: true }),
            ...(indirect && (indirect.rays ? { litByRays: true } : { indirect: true, bounce: (indirect.bounce ?? 1) > 0 })),
            ...(post.has("ssr") && { reflections: true, ...(g3.postEffects().some((p) => p.type === "ssr" && p.rays) && { mirroredByRays: true }) }),
            ...(g3.environmentDescriptor()?.background && { background: true }),
            ...(post.has("bloom") && { bloom: true }),
            ...(lensBlurs(g3) && { lensBlur: true }),
            // Said to have none, too: a clip may draw the same things with them.
            ...(g3.shadowSettings() !== null && { shadows: g3.shadowSettings() !== false }),
            ...(lights.length > 0 && { softBoxes: lights.includes("softBox"), manyLights: lights.filter((type) => type !== "ambient").length > 16 }),
            ...(tone?.type === "shader" && { tone: bareInputs(tone) }),
        };
        if (Object.keys(frame).length > 0) add({ kind: "frame", ...frame });
        // The renderer draws the ground, as a shadow catcher.
        if ((frame.shadows || indirect) && g3.groundLevel() !== null) add({ kind: "mesh", material: bareMaterial3D({ type: "shadow", depthWrite: false })! });
    }
    return [...looks.values()];
}

function isColored(op: Extract<Graphics3DOp, { kind: "mesh" | "instances" | "points" }>, material: Material3D): boolean {
    return (op.kind === "instances" && (op.colors?.length ?? 0) > 0) || ("color" in op.geometry && op.geometry.color !== undefined && !isPlain3D(material));
}

function lensBlurs(scene: Scene3D): boolean {
    const camera = scene.cameraDescriptor();
    return camera !== null && camera.type !== "orthographic" && (camera.fStop ?? 0) > 0;
}

/** `material` in a scene of this `lighting`, without its values; `null` for one that is hidden. */
export function bareMaterial3D(material: Material3D, lighting: LightingData3D | null = null): Material3D | null {
    if (material === null || typeof material !== "object" || material.visible === false) return null;
    if (isLitMaterial3D(material)) return bareLit(material, lighting);
    const { type } = material;
    if (type === "surface") return bareSurface(material, lighting);
    const seeThrough = below1(material.opacity) || ("color" in material && seesThrough(material.color));
    return { type, ...common(material), ...(seeThrough && { opacity: 0.5 }), ...("map" in material && material.map && { map: PICTURE }) } as Material3D;
}

// By source, then by all else that tells: a mesh asks every frame, and a source is long.
const scripts = new Map<string, Map<string, object>>();
const MOST_SCRIPTS = 256;

/** `rest` with what `make` adds to it, the same object each time that `source` comes with the same `rest`. */
function kept<T extends object>(source: string, rest: object, make: () => T): T {
    let of = scripts.get(source);
    if (!of) {
        if (scripts.size >= MOST_SCRIPTS) scripts.clear();
        scripts.set(source, (of = new Map()));
    }
    const key = JSON.stringify(rest);
    let bare = of.get(key);
    if (!bare) of.set(key, (bare = make()));
    return bare as T;
}

/** What a shader's program is made from: its source, and the kind of each thing it names. */
function bareInputs({ language, contract, source, textures, buffers }: ShaderSource3D): ShaderSource3D {
    return {
        language, contract, source,
        ...(textures && { textures: Object.fromEntries(Object.entries(textures).map(([name, t]) => [name, isGpuTextureRef3D(t) ? bareRef(t) : PICTURE])) }),
        ...(buffers && { buffers: Object.fromEntries(Object.entries(buffers).map(([name, b]) => [name, bareRef(b)])) }),
    };
}

/** `scripts` without their values, each once however many have it: as the renderer counts them. */
function bareScripts(scripts: Iterable<ShaderSource3D>): ShaderSource3D[] {
    const seen: ShaderSource3D[] = [];
    const same = (a: object | undefined, b: object | undefined) => {
        const [x, y] = [Object.values(a ?? {}), Object.values(b ?? {})];
        return x.length === y.length && x.every((v, i) => v === y[i] || isGpuTextureRef3D(v) && JSON.stringify(v) === JSON.stringify(y[i]));
    };
    for (const script of scripts) {
        if (!seen.some((s) => s.source === script.source && same(s.textures, script.textures) && same(s.buffers, script.buffers))) seen.push(script);
    }
    return seen.map(bareInputs);
}

const bareLights = (g3: Graphics3D | Scene3D): ShaderSource3D[] =>
    bareScripts(g3.ops().flatMap((op) => (op.kind === "light" && typeof op.light === "object" && op.light !== null ? Object.values(lightScripts3D(op.light)) : [])));

/** A lighting without its values; nothing for real light, which is what there is without one. */
function bareLighting(lighting: LightingData3D | null | undefined): { lighting?: LightingData3D } {
    if (!lighting || lighting.type === "realistic") return {};
    return { lighting: lighting.type === "shader" ? { type: "shader", ...bareInputs(lighting) } : { type: lighting.type } };
}

function bareSurface(material: SurfaceMaterial3D, scene: LightingData3D | null): SurfaceMaterial3D {
    const { mirror } = material, { source, ...inputs } = bareInputs(material);
    const rest = {
        ...common(material), ...(below1(material.opacity) && { opacity: 0.5 }), ...(mirror === true && { mirror }),
        ...bareLit(overSurface3D(material), null), ...inputs, ...bareLighting(lightingOf(material.lighting) ?? scene),
    };
    return kept(source, rest, () => ({ ...rest, type: "surface", source }));
}

/** A program's resource as a shader's source names it: by its type, and the structs that is made of. */
function bareRef<R extends GpuTextureRef3D | GpuBufferRef3D>(ref: R): R {
    const { gpu, types, bufferSpecs, textureSpecs, passes, init } = ref.program;
    const sources = (all: readonly GpuPass3D[]) => all.filter(isWrittenPass3D).map(({ kind, source }) => ({ kind, source }));
    const program = {
        gpu, types, inputs: {}, uniforms: {}, buffers: {}, textures: {},
        bufferSpecs: Object.fromEntries(Object.entries(bufferSpecs).map(([name, { type }]) => [name, { type, count: 1 }])),
        textureSpecs, passes: sources(passes), ...(init && { init: sources(init) }),
    } as unknown as GpuProgram3D;
    return ("buffer" in ref ? { program, buffer: ref.buffer } : { program, texture: ref.texture }) as unknown as R;
}

function isBlack(color: Color): boolean {
    return (typeof color === "string" ? parseColor(color) : color).slice(0, 3).every((c) => c <= 0);
}

/** Below this a surface shows what is around it, which `ssr` draws with a program of its own (`SSR_ROUGHEST` in the renderer). */
const ROUGHEST_MIRRORING = 0.7;
const SMOOTH = { roughness: 0 };
const SOLID: LitMaterial3D = {}, FADED: LitMaterial3D = { opacity: 0.5 };
const SMOOTH_SOLID: LitMaterial3D = SMOOTH, SMOOTH_FADED: LitMaterial3D = { ...SMOOTH, ...FADED };
function bareLit(material: LitMaterial3D, scene: LightingData3D | null): LitMaterial3D {
    // Every frame of a clip is asked about every shape in it, and most say no more than this.
    if (isBasicLit(material) && (scene === null || scene.type === "realistic")) {
        const faded = below1(material.opacity) || seesThrough(material.fill as Color | undefined);
        if (material.roughness !== undefined && material.roughness < ROUGHEST_MIRRORING) return faded ? SMOOTH_FADED : SMOOTH_SOLID;
        return faded ? FADED : SOLID;
    }
    const m = resolveLitMaterial3D(material, scene);
    const maps: Record<string, unknown> = {};
    const { tint, ...laid } = m.maps;
    for (const [key, map] of Object.entries(laid)) if (map !== undefined) maps[key] = bareTexture(map);
    // `maps` lays these too.
    const brush = m.brushed.amount !== 0 && m.brushed.map, film = m.film.amount > 0 && m.film.map;
    if (Object.keys(maps).length > 0 || brush || film) {
        maps.projection = m.placement.projection;
        if (m.placement.size || m.placement.projection !== "uv") maps.size = 1;
        if (m.placement.breakup) maps.breakup = true;
    }
    const bare = {
        ...common(material),
        ...(m.roughness < ROUGHEST_MIRRORING && SMOOTH),
        ...((below1(m.opacity) || seesThrough(m.color)) && { opacity: 0.5 }),
        ...(m.strength < 1 && { strength: 0.5 }),
        ...(tint && { fill: bareTexture(tint) }),
        ...(Object.keys(maps).length > 0 && { maps: maps as MaterialMaps3D }),
        ...(m.relief.height !== 0 && m.maps.height !== undefined && { relief: { height: 1, by: m.relief.by } }),
        ...(m.coat.amount > 0 && { coat: {} }),
        ...(m.sheen.amount > 0 && !isBlack(m.sheen.color) && { sheen: {} }),
        ...(m.subsurface.amount > 0 && m.subsurface.radius > 0 && { subsurface: {} }),
        ...(m.glass.amount > 0 && { glass: {} }),
        ...(m.brushed.amount !== 0 && { brushed: brush ? { map: bareTexture(brush) } : {} }),
        ...(m.film.amount > 0 && { film: film ? { map: bareTexture(film) } : {} }),
        ...(m.mirror.amount > 0 && { mirror: m.mirror.fade > 0 ? { fade: 1 } : {} }),
        // What a layer goes over takes the longer program for these.
        ...(m.layers.length > 0 && { layers: [bareLayers(material, m.layers)], ...(m.ior !== 1.5 && { ior: 1.4 }), ...(m.emission !== undefined && !isBlack(m.emission) && { emission: "#ffffff" }) }),
    } as LitMaterial3D;
    const { lighting } = bareLighting(m.lighting);
    if (lighting?.type !== "shader") return lighting ? { ...bare, lighting } : bare;
    const { source, ...inputs } = lighting;
    return kept(source, { ...bare, inputs }, () => ({ ...bare, lighting }));
}

/** One layer with all that any of them has: what a stack compiles is the union of its layers. */
function bareLayers(material: LitMaterial3D, layers: ResolvedLitMaterial3D["layers"]): MaterialLayer3D {
    const any = (has: (m: ResolvedLitMaterial3D) => boolean) => layers.some((l) => has(l.material));
    const map = (key: keyof ResolvedLitMaterial3D["maps"]) => layers.map((l) => l.material.maps[key]).find((t) => t !== undefined);
    const maps: Record<string, unknown> = {};
    for (const key of ["color", "normal", "roughness", "metalness", "opacity"] as const) {
        const texture = map(key);
        if (texture !== undefined) maps[key] = bareTexture(texture);
    }
    // Pictures that lie by metres ask the mesh how its uvs do.
    if (Object.keys(maps).length > 0 && any((m) => m.placement.projection === "uv" && m.placement.size !== null)) maps.size = 1;
    return {
        ...bareMasks(material, layers),
        material: {
            ...(layers.some((l) => l.whole) && { fill: "#ffffff" }),
            roughness: 1,
            ...(layers.some((l) => l.states.ior && l.material.ior !== 1.5) && { ior: 1.4 }),
            ...(any((m) => m.emission !== undefined && !isBlack(m.emission)) && { emission: "#ffffff" }),
            ...(Object.keys(maps).length > 0 && { maps: maps as MaterialMaps3D }),
            ...(any((m) => m.coat.amount > 0) && { coat: {} }),
            ...(any((m) => m.sheen.amount > 0 && !isBlack(m.sheen.color)) && { sheen: {} }),
            ...(any((m) => m.subsurface.amount > 0 && m.subsurface.radius > 0) && { subsurface: {} }),
            ...(any((m) => m.glass.amount > 0) && { glass: {} }),
            ...(any((m) => m.brushed.amount !== 0) && { brushed: {} }),
            ...(any((m) => m.film.amount > 0) && { film: {} }),
        },
    };
}

/** What lands on edges and on top is painted by another program than the rest, and what is under many masks or stands out where another ends. */
function bareMasks(material: LitMaterial3D, layers: ResolvedLitMaterial3D["layers"]): Pick<MaterialLayer3D, "mask"> {
    const masks = layers.flatMap(masksOfLayer);
    const scripts = bareScripts(masks.flatMap(({ shader }) => shader ?? [])).map((shader): Mask3D => ({ type: "shader", ...shader }));
    const place = onFolds3D(material) ? [Mask.edges()] : masks.some((mask) => mask.where === "top") ? [Mask.top()] : [];
    const many = scripts.length === 0 && layers.some((l) => l.also || l.height !== 0 && !["top", "edges", "creases"].includes(l.where));
    const mask = [...place, ...scripts, ...(many ? [Mask.rim(), Mask.facing()] : [])];
    return mask.length > 0 ? { mask } : {};
}

/** A part states a change to a material of the file's, which only the renderer has read. */
function bareParts(parts: MaterialParts3D): MaterialParts3D {
    const out: Record<string, Material3D> = {};
    for (const name of Object.keys(parts)) {
        const part = parts[name];
        const material = bareMaterial3D(part);
        if (!material) continue;
        // What it doesn't state is the file's, so what it turns off has to be said.
        const off = isLitMaterial3D(part)
            ? Object.fromEntries((["coat", "sheen", "subsurface", "glass", "brushed", "film", "mirror"] as const).filter((g) => part[g] && !(g in material)).map((g) => [g, { amount: 0 }]))
            : {};
        const rough = isLitMaterial3D(part) && part.roughness !== undefined && !("roughness" in material) ? { roughness: 1 } : {};
        const whole = part.alphaTest !== undefined && !("alphaTest" in material) ? { alphaTest: 0 } : {};
        out[name] = { ...material, ...rough, ...whole, ...off } as Material3D;
    }
    return out;
}

/** A model file's picture may be marked `second` by the renderer that read it (`ModelTexture`), which it compiles apart. */
const bareTexture = (map: Texture3D): Texture3D => (isNoiseTexture3D(map) ? { noise: "fbm" } : (map as { second?: boolean }).second ? { src: PICTURE, second: true } as Texture3D : PICTURE);
const below1 = (v: unknown) => typeof v === "number" && v < 1;

function seesThrough(color: Color | undefined): boolean {
    if (color === undefined) return false;
    try {
        return (typeof color === "string" ? parseColor(color) : color)[3] < 1;
    } catch {
        return false;
    }
}

function common(m: MaterialCommon3D): MaterialCommon3D {
    return {
        ...(m.transparent === true && { transparent: true }),
        ...(m.faces !== undefined && m.faces !== "front" && { faces: m.faces }),
        ...(m.wireframe === true && { wireframe: true }),
        ...(m.blend !== undefined && m.blend !== "normal" && { blend: m.blend }),
        ...(m.toneMapped !== undefined && { toneMapped: m.toneMapped }),
        ...(m.depthWrite !== undefined && { depthWrite: m.depthWrite }),
        ...(m.depthTest === false && { depthTest: false }),
        ...((m.alphaTest ?? 0) > 0 && { alphaTest: 0.5 }),
        ...(m.polygonOffset === true && {
            polygonOffset: true,
            polygonOffsetFactor: depthNudge3D(m.polygonOffsetFactor),
            polygonOffsetUnits: depthNudge3D(m.polygonOffsetUnits),
        }),
    };
}

/** A `polygonOffset` value as it is drawn: a renderer compiles one pipeline for each, so a tween passes through a few steps, each within an eighth of what was asked, and whole numbers up to 8 as they are. */
export function depthNudge3D(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value) || value === 0) return 0;
    const step = 2 ** Math.max(-6, Math.floor(Math.log2(Math.abs(value))) - 2);
    return Math.round(value / step) * step;
}
