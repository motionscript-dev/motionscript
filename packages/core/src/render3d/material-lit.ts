import { isColorString, type Color } from "@/attributes/shape/fill/color/parser";
import { colorOps } from "@/attributes/shape/fill/lerp";
import { didYouMean } from "@/util/nearest-word";
import { isGradientFill3D, lerpFill3D, resolveFill3D, type Fill3D, type ResolvedFill3D } from "./fill3d";
import { lerpUniformRecord, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import { lerpLighting3D, lightingIssue3D, lightingOf, REALISTIC, type LightingData3D } from "./lighting";
import type { FillSpan3D, LayerMaterial3D, LitMaterial3D, Material3D, MaterialOptions3D, SurfaceMaterial3D } from "./material";
import { checkLayers, drawsOnFolds, lerpLayers, liesOnFolds, type CheckedMaterialLayers3D, type LayerMaterials, type MaterialLayer3D, type ResolvedMaterialLayer3D } from "./material-layers";
import { masksOf } from "./masks";
import { BASIC_FIELDS, COMMON_FIELDS, GROUP_NAMES, MATERIAL_GROUPS, movedOption, MOVED_KINDS, OWN_FIELDS, SURFACE_OVER, unknownOfKind, type MaterialField, type MaterialGroup } from "./material-table";
import { isNoiseTexture3D, type DataTexture3D, type ImageTexture3D, type NoiseTexture3D, type SurfaceTexture3D, type Texture3D, type TextureProjection3D } from "./texture";

type Bag = Record<string, unknown>;

/** Whether `material` is a lit one: what has no `type` is. */
export function isLitMaterial3D(material: Material3D): material is LitMaterial3D {
    return material.type === undefined || material.type === "lit";
}

const NOTHING_OVER: LitMaterial3D = {};
const over = new WeakMap<SurfaceMaterial3D, LitMaterial3D>();

/** What an author's surface has of a lit one, over what its shader says: its layers, its coat, its glass. */
export function overSurface3D(material: SurfaceMaterial3D): LitMaterial3D {
    let out = over.get(material);
    if (out) return out;
    const bag: Bag = {};
    for (const key in SURFACE_OVER) if (material[key as keyof typeof SURFACE_OVER] !== undefined) bag[key] = material[key as keyof typeof SURFACE_OVER];
    if (typeof material.mirror === "object") bag.mirror = material.mirror;
    out = Object.keys(bag).length ? bag as LitMaterial3D : NOTHING_OVER;
    over.set(material, out);
    return out;
}

/** Whether the scene's tone mapping and exposure change `material`'s colour: what takes no light is the very colour it says. */
export function toneMapped3D(material: { readonly type?: string; readonly toneMapped?: boolean }, lighting: LightingData3D = REALISTIC): boolean {
    return material.toneMapped ?? !(lighting.type === "unlit" || ["lineBasic", "lineDashed", "points", "sprite"].includes(material.type ?? "lit"));
}

// ─── Over one another ────────────────────────────────────────────────────────

const stated = (from: object): Bag => Object.fromEntries(Object.entries(from).filter(([, value]) => value !== undefined));

/** `over` laid on `under`: what it states wins, a group whole. */
export function layMaterial3D(under: LitMaterial3D, over: LitMaterial3D): LitMaterial3D {
    return { ...under, ...stated(over) };
}

const laid = new WeakMap<Material3D, { readonly under: Material3D; readonly out: Material3D }>();

/** What a named part of a mesh is made of: `part` alone when it says its `type` (`Mat.lit(…)`), else what is different in it over the mesh's. */
export function partMaterial3D(mesh: Material3D, part: Material3D): Material3D {
    if (part.type !== undefined || !isLitMaterial3D(mesh)) return part;
    const last = laid.get(part);
    if (last?.under === mesh) return last.out;
    const out = layMaterial3D(mesh, part);
    laid.set(part, { under: mesh, out });
    return out;
}

/** `material` with `changes` made to it, a group's values one by one. */
export function changeMaterial3D<T extends MaterialOptions3D>(material: T | undefined, changes: LitMaterial3D): T {
    const out: Bag = { ...material };
    for (const [key, value] of Object.entries(stated(changes))) {
        out[key] = isGroup(key) && isObject(value) ? { ...(out[key] as object | undefined), ...stated(value) } : value;
    }
    return out as T;
}

const isObject = (value: unknown): value is Bag => typeof value === "object" && value !== null && !Array.isArray(value);
const isGroup = (key: string): key is MaterialGroup => Object.hasOwn(MATERIAL_GROUPS, key);

// ─── Tween ───────────────────────────────────────────────────────────────────

const pairOf = (value: unknown, fallback: number): readonly [number, number] => {
    if (Array.isArray(value)) return [Number(value[0] ?? fallback), Number(value[1] ?? value[0] ?? fallback)];
    if (isObject(value)) return [Number(value.x ?? fallback), Number(value.y ?? fallback)];
    const one = typeof value === "number" ? value : fallback;
    return [one, one];
};

function lerpField(field: MaterialField, a: unknown, b: unknown, t: number): unknown {
    if (a === b) return b;
    if (field.kind === "number") {
        // Nothing says what an unset one is: it starts where the other is.
        const from = (a ?? field.default ?? b) as number;
        return from + (((b ?? field.default ?? a) as number) - from) * t;
    }
    if (field.kind === "pair") {
        const [x, y] = pairOf(a ?? field.default ?? b, 1);
        const [u, v] = pairOf(b ?? field.default ?? a, 1);
        return [x + (u - x) * t, y + (v - y) * t];
    }
    if (field.kind === "color") {
        const unset = field.default ?? field.unset;
        const from = colorOps.resolve((a ?? unset ?? b) as Color);
        return colorOps.lerp(from, colorOps.resolve((b ?? unset ?? a) as Color), t);
    }
    return t < 1 ? a : b;
}

function lerpFields(fields: Readonly<Record<string, MaterialField>>, from: Bag, to: Bag, t: number): Bag {
    const out: Bag = {};
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
        const field = fields[key];
        out[key] = field ? lerpField(field, from[key], to[key], t) : t < 1 ? from[key] : to[key];
    }
    return out;
}

/** How much metal there is where nobody says: all a picture of it shows. */
const unsaidMetalness = (maps: unknown): number => (isObject(maps) && (maps.metalness ?? maps.orm) !== undefined ? 1 : 0);

/** The tween of one of a mesh's own six values: from unset it starts at what an unset one is drawn as on `mesh`. */
export function lerpBasic3D<K extends keyof typeof BASIC_FIELDS>(name: K) {
    return <T>(from: T, to: T, t: number, mesh?: unknown): T => {
        const unset = name === "metalness" ? unsaidMetalness((mesh as { material?: LitMaterial3D } | undefined)?.material?.maps) : undefined;
        return lerpField(BASIC_FIELDS[name], from ?? unset, to ?? unset, t) as T;
    };
}

/** A group that isn't there, beside one that is: the same, and none of it. */
function lerpGroup(name: MaterialGroup, from: unknown, to: unknown, t: number): unknown {
    const there = (from ?? to) as Bag | undefined;
    if (!isObject(there) || (from !== undefined && !isObject(from)) || (to !== undefined && !isObject(to))) return t < 1 ? from : to;
    const fields: Readonly<Record<string, MaterialField>> = MATERIAL_GROUPS[name];
    const none = (like: Bag): Bag => ("amount" in fields ? { ...like, amount: 0 } : {});
    let a = (from as Bag | undefined) ?? none(to as Bag), b = (to as Bag | undefined) ?? none(from as Bag);
    if (name === "glass" && (a.tintDepth ?? b.tintDepth) !== undefined) {
        const said = (glass: Bag): Bag => ({ ...glass, tintDepth: glass.tintDepth ?? glass.thickness ?? 0 });
        a = said(a);
        b = said(b);
    }
    const out = lerpFields(fields, a, b, t);
    if (name === "maps" && (a.size === undefined) !== (b.size === undefined)) {
        // How big a tile is that is told by the uvs is only known to who draws the mesh, so it changes at the end.
        const held = t < 1 ? a : b;
        out.size = held.size;
        out.repeat = held.repeat;
    }
    return out;
}

/** One material on its way to another, value by value: numbers and colours move, a group comes up from nothing, a picture or a switch changes at the end. What neither says is `under` both: the mesh's own values. */
export function lerpMaterial3D<T extends Material3D | undefined>(from: T, to: T, t: number, under?: LitMaterial3D): T {
    if (from === to || t >= 1) return to;
    if (t <= 0) return from;
    if (from?.type === "surface" && to?.type === "surface") return lerpSurface(from, to, t) as T;
    if ((from && !isLitMaterial3D(from)) || (to && !isLitMaterial3D(to))) return from;
    const drawn = (side: T): Bag => layMaterial3D(under ?? {}, (side ?? {}) as LitMaterial3D) as Bag;
    const a = drawn(from), b = drawn(to);
    const out: Bag = {};
    for (const key of new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])) {
        if (isGroup(key)) out[key] = lerpGroup(key, a[key], b[key], t);
        else if (key === "layers") out[key] = lerpMaterialLayers3D(a[key] as never, b[key] as never, t);
        else if (key === "fill") out[key] = lerpFill3D((a[key] ?? "#ffffff") as Fill3D, (b[key] ?? "#ffffff") as Fill3D, t);
        else if (key === "lighting") out[key] = lerpLighting3D(lightingOf(a[key]), lightingOf(b[key]), t);
        else if (key === "metalness") out[key] = lerpField(FIELDS[key], a[key] ?? unsaidMetalness(a.maps), b[key] ?? unsaidMetalness(b.maps), t);
        else out[key] = lerpFields(FIELDS, { [key]: a[key] }, { [key]: b[key] }, t)[key];
    }
    return out as T;
}

/** One shader's values blend, and what lies over it; another shader comes at the end. */
function lerpSurface(from: SurfaceMaterial3D, to: SurfaceMaterial3D, t: number): SurfaceMaterial3D {
    if (from.source !== to.source) return from;
    const own = lerpFields({ ...COMMON_FIELDS, reach: { kind: "number", default: 0, step: 0.1 } }, from as unknown as Bag, to as unknown as Bag, t);
    return {
        ...own, ...lerpMaterial3D(overSurface3D(from), overSurface3D(to), t),
        lighting: lerpLighting3D(lightingOf(from.lighting), lightingOf(to.lighting), t),
        uniforms: lerpUniformRecord((from.uniforms ?? {}) as ShaderUniformRecord, (to.uniforms ?? {}) as ShaderUniformRecord, t),
    } as unknown as SurfaceMaterial3D;
}

const LAYERS: LayerMaterials = {
    resolve: (material) => resolveLitMaterial3D(material),
    lerp: (from, to, t) => lerpMaterial3D<LayerMaterial3D & LitMaterial3D>(from, to, t),
};

/** Checks a material's `layers` and resolves the ones that draw, bottom first. Never throws: one it can't draw is left out and said why in `issues`. */
export function checkMaterialLayers3D(layers: unknown): CheckedMaterialLayers3D {
    return checkLayers(layers, LAYERS);
}

/** Tweens a stack of layers, layer by layer. */
export function lerpMaterialLayers3D(from: readonly MaterialLayer3D[] | undefined, to: readonly MaterialLayer3D[] | undefined, t: number): readonly MaterialLayer3D[] | undefined {
    return lerpLayers(from, to, t, LAYERS);
}

/** Whether something of a material lies on a mesh's edges or in its creases. */
export function onFolds3D(material: unknown): boolean {
    const layers = (material as { layers?: unknown } | null | undefined)?.layers;
    return Array.isArray(layers) && layers.some(liesOnFolds) && checkMaterialLayers3D(layers).layers.some(drawsOnFolds);
}

type Parts = Readonly<Record<string, Material3D>>;

/** The materials of a mesh's parts, part by part. One that is new or goes changes from or to what `mesh` is made of; without it, at the end. */
export function lerpParts3D(from: Parts | undefined, to: Parts | undefined, t: number, mesh?: Material3D): Parts | undefined {
    if (t >= 1 || from === to) return to;
    if (t <= 0) return from;
    if (!mesh) {
        if (!from || !to) return from;
        return Object.fromEntries(Object.entries(from).map(([part, material]) => [part, Object.hasOwn(to, part) ? lerpMaterial3D(material, to[part], t) : material]));
    }
    const between = (a: Material3D, b: Material3D): Material3D => {
        // What neither says stays unsaid, so that it follows the mesh while they move.
        if (a.type === undefined && b.type === undefined && isLitMaterial3D(mesh)) return lerpMaterial3D(a, b, t, mesh);
        return lerpMaterial3D(partMaterial3D(mesh, a), partMaterial3D(mesh, b), t);
    };
    return Object.fromEntries([...new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])].map((part) => [part, between(from?.[part] ?? {}, to?.[part] ?? {})]));
}

const FIELDS: Readonly<Record<string, MaterialField>> = { ...COMMON_FIELDS, ...OWN_FIELDS, ...BASIC_FIELDS };

// ─── What a backend draws ────────────────────────────────────────────────────

/** Something a material says that isn't drawn as it says, with what to write instead. */
export interface MaterialIssue3D {
    /** The value it is about: `glass.thickness`. */
    readonly at: string;
    readonly message: string;
}

/** Where a material's pictures lie. */
export interface MaterialPlacement3D {
    readonly projection: TextureProjection3D;
    /** What one tile covers, in the mesh's units; `null` where it is told in {@link repeat}. */
    readonly size: readonly [number, number] | null;
    readonly repeat: readonly [number, number];
    readonly offset: readonly [number, number];
    /** Degrees, about {@link center}. */
    readonly rotation: number;
    readonly center: readonly [number, number];
    readonly sharpness: number;
    /** How many places in a tile, across and up, a patch may be taken from to hide the repeat; `null` where nothing hides it. */
    readonly breakup: readonly [number, number] | null;
}

/** Where a picture in `fill` lies when not with the material's own. */
export interface FillPlacement3D extends Pick<MaterialPlacement3D, "repeat" | "offset" | "rotation" | "center"> {
    /** `"side"`: by the mesh's own uvs. `"object"`: over the mesh's box, seen from the front. */
    readonly span: FillSpan3D;
}

/** A {@link LitMaterial3D} with everything it leaves out filled in, checked: what a backend draws. */
export interface ResolvedLitMaterial3D {
    readonly lighting: LightingData3D;
    readonly color: Color | undefined;
    readonly roughness: number;
    readonly metalness: number;
    readonly opacity: number | undefined;
    /** How solid it is where no layer lies on it. */
    readonly strength: number;
    readonly emission: Color | undefined;
    readonly emissionStrength: number;
    readonly ior: number;
    readonly environment: number;
    readonly maps: {
        readonly color?: Texture3D;
        /** A noise beside the picture in `color`, multiplied with it. */
        readonly tint?: NoiseTexture3D;
        readonly normal?: Texture3D;
        readonly emission?: Texture3D;
        readonly height?: Texture3D;
        /** Red, green and blue of the packed picture, and what shows. */
        readonly occlusion?: Texture3D;
        readonly roughness?: Texture3D;
        readonly metalness?: Texture3D;
        readonly opacity?: Texture3D;
    };
    readonly placement: MaterialPlacement3D;
    /** Of `maps.color`, where it is a `fill`'s picture that {@link placement} doesn't move; `null` where it does. It ends at its edges. */
    readonly fillPlace: FillPlacement3D | null;
    /** What a picture that {@link placement} lays does past its edge, unless it says: a `fill` shows once, a material's pictures repeat. */
    readonly wrap: "clamp" | "repeat";
    readonly relief: { readonly normal: number; readonly occlusion: number; readonly height: number; readonly level: number; readonly by: "vertices" | "pixels" };
    readonly coat: { readonly amount: number; readonly roughness: number };
    readonly sheen: { readonly amount: number; readonly color: Color; readonly roughness: number };
    readonly subsurface: { readonly amount: number; readonly color: Color; readonly radius: number };
    readonly glass: { readonly amount: number; readonly thickness: number; readonly tint: Color | undefined; readonly tintDepth: number };
    readonly brushed: { readonly amount: number; readonly angle: number; readonly map?: Texture3D };
    readonly film: { readonly amount: number; readonly thickness: readonly [number, number]; readonly ior: number; readonly map?: Texture3D };
    readonly mirror: { readonly amount: number; readonly fade: number };
    /** Bottom first. */
    readonly layers: readonly ResolvedMaterialLayer3D[];
    readonly flat: boolean;
    readonly issues: readonly MaterialIssue3D[];
}

const resolved = new WeakMap<LitMaterial3D, ResolvedLitMaterial3D>();
const resolvedIn = new WeakMap<LitMaterial3D, { readonly scene: LightingData3D; readonly out: ResolvedLitMaterial3D }>();

/** `material` as a backend draws it, in a scene of this `lighting`. The same objects give the same answer: a material is a value, never changed in place. */
export function resolveLitMaterial3D(material: LitMaterial3D, lighting?: LightingData3D | null): ResolvedLitMaterial3D {
    if (lighting && isObject(material) && lightingOf(material.lighting) === undefined) {
        const last = resolvedIn.get(material);
        if (last?.scene === lighting) return last.out;
        // What the scene's lighting doesn't draw of a material is no mistake of the material's.
        const out = { ...resolveLitMaterial3D(material), lighting };
        resolvedIn.set(material, { scene: lighting, out });
        return out;
    }
    if (!isObject(material)) {
        const issues = [{ at: "material", message: `A material is a group of values, not ${JSON.stringify(material)}: write \`material: { … }\`, or leave it out.` }];
        return { ...resolve({}), issues };
    }
    let out = resolved.get(material);
    if (!out) resolved.set(material, (out = resolve(material)));
    return out;
}

/** The place of a picture alone, as a `fill` has it. */
const OWN_PLACE = ["repeat", "offset", "rotation", "center"] as const;
const SHARED_PLACE = ["size", "repeat", "offset", "rotation", "projection", "sharpness", "breakup", "breakupGrid"] as const;
/** What only a lit surface has. */
const LIT_ONLY = ["coat", "sheen", "subsurface", "glass", "brushed", "film", "mirror", "layers", "strength", "roughness", "metalness", "environment", "ior", "maps.roughness", "maps.metalness"] as const;
/** What a surface that isn't lit doesn't draw. */
const UNDRAWN = {
    toon: LIT_ONLY,
    unlit: [...LIT_ONLY, "emission", "emissionStrength", "maps.orm", "maps.occlusion", "maps.normal", "maps.emission", "relief.normal", "relief.occlusion"],
} as const;
const NONE: Bag = {};

function resolve(material: LitMaterial3D): ResolvedLitMaterial3D {
    const issues: MaterialIssue3D[] = [];
    const issue = (at: string, message: string) => void issues.push({ at, message });
    const m = material as Bag;
    unknownKeys(m, issue);
    for (const [key, field] of Object.entries(COMMON_FIELDS)) if (key !== "opacity") checked(key, field, m[key], issue);

    const group = (name: MaterialGroup): Bag | undefined => {
        const given = m[name];
        if (given === undefined || given === null) return undefined;
        if (!isObject(given)) {
            const first = Object.keys(MATERIAL_GROUPS[name])[0];
            issue(name, `\`${name}\` is a group of values, not ${JSON.stringify(given)}: write \`${name}: { ${first}: … }\`.`);
            return undefined;
        }
        unknownGroupKeys(name, given, issue);
        return given;
    };
    const read = (at: string, field: MaterialField, value: unknown) => checked(at, field, value, issue);
    const number = (name: MaterialGroup, of: Bag, key: string): number => read(`${name}.${key}`, (MATERIAL_GROUPS[name] as Record<string, MaterialField>)[key], of[key]) as number;
    const own = (key: string) => read(key, FIELDS[key], m[key]);

    const maps = group("maps") ?? NONE;
    const picture = (at: string, value: unknown, holds: "color" | "data"): Texture3D | undefined => textureOf(at, value, holds, issue);
    const map = (key: keyof typeof MATERIAL_GROUPS.maps, holds: "color" | "data" = "data") => picture(`maps.${key}`, maps[key], holds);

    const fill = fillOf(m.fill, issue);
    const color3 = (at: string, value: unknown): Color | undefined => colorOf(at, value, issue);
    let color = map("color", "color"), tint: NoiseTexture3D | undefined;
    if (fill.map !== undefined) {
        const [filled, laid] = [isNoiseTexture3D(fill.map), color !== undefined && isNoiseTexture3D(color)];
        if (color !== undefined && filled !== laid) [color, tint] = filled ? [color, fill.map as NoiseTexture3D] : [fill.map, color as NoiseTexture3D];
        else {
            if (color !== undefined) issue("fill", `\`fill\` and \`maps.color\` are both ${filled ? "noises" : "pictures"}: only \`fill\` is drawn. Keep one, and tint \`maps.color\` with a colour or a ${filled ? "picture" : "noise"} in \`fill\`.`);
            color = fill.map;
        }
    }
    const span = read("fillSpan", OWN_FIELDS.fillSpan, m.fillSpan) as FillSpan3D | undefined;
    const fillPicture = color !== undefined && color === fill.map && !isNoiseTexture3D(color);
    const across = fillPicture && (span ?? (isGradientFill3D(m.fill) ? "object" : "side")) === "object";
    const shared = SHARED_PLACE.find((key) => maps[key] !== undefined);
    const fillPlace: FillPlacement3D | null = fillPicture && (across || shared) ? { span: across ? "object" : "side", ...ownPlace(color) } : null;
    const orm = map("orm");
    const packed = {
        occlusion: map("occlusion") ?? orm,
        roughness: map("roughness") ?? orm,
        metalness: map("metalness") ?? orm,
        opacity: map("opacity"),
    };
    const height = map("height");

    const reliefs = group("relief");
    const by = read("relief.by", MATERIAL_GROUPS.relief.by, reliefs?.by) as "vertices" | "pixels";
    const relief = { normal: 1, occlusion: 1, height: 0, level: 0.5, by };
    if (reliefs) for (const key of ["normal", "occlusion", "height", "level"] as const) relief[key] = number("relief", reliefs, key);
    if (reliefs?.by !== undefined && relief.height === 0) issue("relief.by", "`relief.by` is what stands out by `relief.height`, and there is none: add `relief: { height: … }` in the mesh's units, or leave it out.");
    if (relief.height !== 0 && !height) issue("relief.height", "`relief.height` moves the surface by a picture of heights, and there is none: give `maps: { height: … }`, a picture or a noise.");

    const coats = group("coat"), sheens = group("sheen"), depths = group("subsurface"), glasses = group("glass"), brushes = group("brushed"), films = group("film"), mirrors = group("mirror");
    if (glasses && typeof m.metalness === "number" && m.metalness > 0.5) issue("glass", `No light goes through metal, and \`metalness\` is ${m.metalness}: leave \`metalness\` out of glass.`);
    if (depths && typeof m.metalness === "number" && m.metalness > 0.5) issue("subsurface", `No light gets into metal, and \`metalness\` is ${m.metalness}: leave \`subsurface\` or \`metalness\` out.`);
    const thickness = glasses ? number("glass", glasses, "thickness") : 0;
    const tintDepth = glasses?.tintDepth === undefined ? thickness : number("glass", glasses, "tintDepth");
    if (glasses?.tint !== undefined && glasses.tintDepth !== undefined) {
        if (tintDepth <= 0) issue("glass.tintDepth", "`glass.tintDepth` is how deep light goes before it has the `tint`, and more than 0: leave it out for one `thickness`. It is drawn so.");
        else if (thickness === 0) issue("glass.thickness", "`glass.tint` is what is left of the light `tintDepth` deep in the glass, and light crosses none of it: add `thickness`, in the mesh's units, or leave `tintDepth` out to tint a thin pane.");
    }
    const filmed = pairOf(films && read("film.thickness", MATERIAL_GROUPS.film.thickness, films.thickness), 400);
    const thickest = Math.max(...filmed);
    if (thickest > 0 && thickest < 10) issue("film.thickness", `\`film.thickness\` is ${JSON.stringify(films!.thickness)}, and counts in nanometres: a soap film is some 400, so for ${thickest} micrometres write ${+(thickest * 1000).toFixed(3)}.`);

    const { layers, issues: painted } = checkMaterialLayers3D(m.layers);
    painted.forEach((message) => issue("layers", message));
    const wrong = lightingIssue3D(m.lighting);
    if (wrong) issue("lighting", `\`lighting\`: ${wrong}`);
    const lighting = lightingOf(m.lighting) ?? REALISTIC;
    const mapped = (key: string) => maps[key] !== undefined && maps[key] !== null && maps[key] !== "";
    if (lighting.type === "toon" || lighting.type === "unlit") {
        const unused = UNDRAWN[lighting.type].filter((path) => {
            const [key, inside] = path.split(".");
            return inside === undefined ? m[key] !== undefined : isObject(m[key]) && m[key][inside] !== undefined;
        });
        if (unused.length) issue("lighting", `A surface with \`Lighting.${lighting.type}()\` draws no ${list(unused, "or")}: leave ${unused.length > 1 ? "them" : "it"} out, or leave \`lighting\` out for real light.`);
    }
    if (lighting.type !== "unlit") {
        if (mapped("emission") && !isNoiseTexture3D(maps.emission as Texture3D) && m.emission === undefined) issue("maps.emission", "`maps.emission` is multiplied by `emission`, which is black unless you say so, so it gives no light: add `emission: \"#ffffff\"`.");
        if (m.emissionStrength !== undefined && m.emission === undefined && !mapped("emission")) issue("emissionStrength", "`emissionStrength` multiplies `emission`, and there is none: add `emission`, the colour of the light.");
        if (reliefs?.normal !== undefined && !mapped("normal")) issue("relief.normal", "`relief.normal` is how strongly `maps.normal` tilts the surface, and there is none: add `maps: { normal: … }`, or leave it out.");
        if (reliefs?.occlusion !== undefined && !mapped("occlusion") && !mapped("orm")) issue("relief.occlusion", "`relief.occlusion` is how strongly `maps.occlusion` darkens, and there is none: add `maps: { occlusion: … }` or `orm`, or leave it out.");
    }
    const normal = map("normal"), emission = map("emission", "color");
    const pictures = [color, ...Object.values(packed), height, normal, emission];
    if (maps.breakup === true && !pictures.some((p) => p !== undefined && !isNoiseTexture3D(p))) issue("maps.breakup", "`maps.breakup` hides that a picture repeats, and there is none: add one, or leave it out.");
    if (mapped("height") && reliefs?.height === undefined) issue("maps.height", "`maps.height` moves nothing until `relief` says how far: add `relief: { height: … }` in the mesh's units, or leave the picture out.");
    const ramp = lighting.type === "toon" ? picture("lighting.ramp", lighting.ramp, "data") : undefined;
    const others = (Object.keys(MATERIAL_GROUPS.maps) as (keyof typeof MATERIAL_GROUPS.maps)[]).some((key) => key !== "color" && MATERIAL_GROUPS.maps[key].kind === "texture" && mapped(key));
    if (fillPlace && shared && !others && brushes?.map === undefined && films?.map === undefined) {
        issue(`maps.${shared}`, `\`maps.${shared}\` places the pictures of \`maps\`, and there are none: a picture in \`fill\` lies once a side, or over the object (\`fillSpan\`). To tile it, give it as \`maps: { color }\`.`);
    }

    return {
        lighting: lighting.type === "toon" && lighting.ramp !== ramp ? { type: "toon" } : lighting,
        color: fill.color,
        roughness: own("roughness") as number,
        metalness: m.metalness === undefined ? unsaidMetalness(maps) : own("metalness") as number,
        opacity: m.opacity === undefined ? undefined : own("opacity") as number,
        strength: own("strength") as number,
        emission: color3("emission", m.emission),
        emissionStrength: own("emissionStrength") as number,
        ior: own("ior") as number,
        environment: own("environment") as number,
        maps: { color, tint, normal, emission, height: relief.height !== 0 ? height : undefined, ...packed },
        placement: placementOf(maps, fillPlace ? undefined : tint === undefined ? fill.map : color, read, issue),
        fillPlace,
        wrap: fill.map !== undefined && fill.map !== tint && !fillPlace && !shared ? "clamp" : "repeat",
        relief,
        coat: { amount: coats ? number("coat", coats, "amount") : 0, roughness: coats ? number("coat", coats, "roughness") : 0 },
        sheen: { amount: sheens ? number("sheen", sheens, "amount") : 0, color: color3("sheen.color", sheens?.color) ?? "#ffffff", roughness: sheens ? number("sheen", sheens, "roughness") : 1 },
        subsurface: {
            amount: depths ? number("subsurface", depths, "amount") : 0,
            color: color3("subsurface.color", depths?.color) ?? "#ffffff",
            radius: depths ? number("subsurface", depths, "radius") : 0,
        },
        glass: { amount: glasses ? number("glass", glasses, "amount") : 0, thickness, tint: color3("glass.tint", glasses?.tint), tintDepth },
        brushed: { amount: brushes ? number("brushed", brushes, "amount") : 0, angle: brushes ? number("brushed", brushes, "angle") : 0, map: brushes && picture("brushed.map", brushes.map, "data") },
        film: {
            amount: films ? number("film", films, "amount") : 0,
            thickness: filmed,
            ior: films ? number("film", films, "ior") : 1.3,
            map: films && picture("film.map", films.map, "data"),
        },
        mirror: { amount: mirrors ? number("mirror", mirrors, "amount") : 0, fade: mirrors ? number("mirror", mirrors, "fade") : 0 },
        layers,
        flat: own("flat") === true,
        issues,
    };
}

const NO_FILL: ResolvedFill3D = {};
const fills = new WeakMap<object, ResolvedFill3D>();

/** A rich fill makes a new surface each time it is resolved, and a mesh's textures are looked for before they are drawn. */
function fillOf(fill: unknown, issue: (at: string, message: string) => void): ResolvedFill3D {
    if (fill === undefined || fill === null) return NO_FILL;
    if (typeof fill === "string") {
        const { color, map } = resolveFill3D(fill);
        return map !== undefined ? { map } : { color: colorOf("fill", color, issue, ", or a picture's path") };
    }
    if (typeof fill !== "object") {
        issue("fill", `\`fill\` is ${JSON.stringify(fill)}: write a colour like "#e0533d", a picture, a gradient, or anything else a 2D shape is filled with.`);
        return NO_FILL;
    }
    if (isNoiseTexture3D(fill)) unknownInTexture("fill", fill, issue);
    let out = fills.get(fill);
    if (!out) fills.set(fill, (out = resolveFill3D(fill as Fill3D)));
    return out;
}

/** `value` if it is a colour. */
function colorOf(at: string, value: unknown, issue: (at: string, message: string) => void, orElse = ""): Color | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "string" ? isColorString(value) : Array.isArray(value) && value.length >= 3 && value.every((c) => typeof c === "number" && Number.isFinite(c))) return value as Color;
    issue(at, `\`${at}\` is ${JSON.stringify(value)}, which is no colour: write one like "#e0533d", "tomato" or a name of the theme${orElse}. It is left out.`);
    return undefined;
}

/** A picture's place as it says it itself. */
function ownPlace(picture: Texture3D | undefined): Pick<MaterialPlacement3D, "repeat" | "offset" | "rotation" | "center"> {
    const own = (typeof picture === "object" ? picture : NONE) as Bag;
    return { repeat: pairOf(own.repeat, 1), offset: pairOf(own.offset, 0), rotation: (own.rotation as number | undefined) ?? 0, center: pairOf(own.center, 0) };
}

function placementOf(maps: Bag, fill: Texture3D | undefined, read: (at: string, field: MaterialField, value: unknown) => unknown, issue: (at: string, message: string) => void): MaterialPlacement3D {
    const fields = MATERIAL_GROUPS.maps;
    if (!SHARED_PLACE.some((key) => maps[key] !== undefined)) {
        return { projection: "uv", size: null, ...ownPlace(fill), sharpness: 4, breakup: null };
    }
    const projection = read("maps.projection", fields.projection, maps.projection) as TextureProjection3D;
    let size = maps.size === undefined ? null : pairOf(read("maps.size", fields.size, maps.size), 1);
    if (size && !(size[0] > 0 && size[1] > 0)) {
        issue("maps.size", `\`maps.size\` is ${JSON.stringify(maps.size)}: it is what one tile covers, in metres, and more than 0.`);
        size = null;
    }
    if (maps.size !== undefined && maps.repeat !== undefined) issue("maps.repeat", "`maps.size` already says how often the pictures repeat: leave `repeat` out.");
    const repeat = pairOf(read("maps.repeat", fields.repeat, maps.repeat), 1);
    if (repeat[0] === 0 || repeat[1] === 0) issue("maps.repeat", `\`maps.repeat\` is ${JSON.stringify(maps.repeat)}: it is how many tiles go across the mesh, and 0 draws one texel all over. Write 1 or more, or \`size\` in metres.`);
    if (projection !== "uv" && !size) {
        issue("maps.size", `\`maps.projection: "${projection}"\` needs to know how big the pictures are: add \`size\`, what one tile covers in metres. It is drawn 1 metre wide.`);
        size = [1, 1];
    }
    const grid = pairOf(read("maps.breakupGrid", fields.breakupGrid, maps.breakupGrid), ANYWHERE).map((n) => Math.min(ANYWHERE, Math.max(1, Math.round(n))));
    const breakup = read("maps.breakup", fields.breakup, maps.breakup) === true;
    if (maps.breakupGrid !== undefined && !breakup) issue("maps.breakupGrid", "`maps.breakupGrid` is what `breakup` moves patches by, and that is off: add `breakup: true`, or leave it out.");
    return {
        projection,
        size,
        repeat,
        offset: pairOf(read("maps.offset", fields.offset, maps.offset), 0),
        rotation: read("maps.rotation", fields.rotation, maps.rotation) as number,
        center: [0, 0],
        sharpness: read("maps.sharpness", fields.sharpness, maps.sharpness) as number,
        breakup: breakup ? [grid[0], grid[1]] : null,
    };
}

/** As good as any place in a tile. */
const ANYWHERE = 1000;

function textureOf(at: string, value: unknown, holds: "color" | "data", issue: (at: string, message: string) => void): Texture3D | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value === "string") return value;
    if (!isObject(value)) {
        issue(at, `\`${at}\` is a picture: a path, or \`Tex.image(…)\`, not ${JSON.stringify(value)}.`);
        return undefined;
    }
    const texture = value as unknown as Exclude<Texture3D, string>;
    unknownInTexture(at, texture, issue);
    if (isNoiseTexture3D(texture)) {
        if (NOISY.has(at)) return texture;
        issue(at, `\`${at}\` can't be a noise: ${list([...NOISY])} can, and \`fill\`.`);
        return undefined;
    }
    if (holds === "data" && value.colorSpace === "srgb") {
        issue(at, `\`${at}\` holds measurements, not colours, and \`colorSpace: "srgb"\` would bend them: leave \`colorSpace\` out. It is read as measurements.`);
    }
    const placed = OWN_PLACE.filter((key) => value[key] !== undefined);
    if (placed.length && at !== "lighting.ramp") {
        issue(at, `\`${at}\` has ${list(placed)} of its own, and all pictures of a material are placed together: write \`maps: { size, offset, rotation, projection }\` once.`);
    }
    return texture;
}

const NOISE_WORDS = ["noise", "scale", "octaves", "seed", "colors"] as const satisfies readonly (keyof NoiseTexture3D)[];
const PICTURE_WORDS = ["src", "data", "width", "height", "revision", "source", "static", "identity", "maxPixelRatio", "wrapS", "wrapT", "repeat", "offset", "rotation", "center", "magFilter", "minFilter", "anisotropy", "flipY", "colorSpace"] as const satisfies readonly (keyof ImageTexture3D | keyof DataTexture3D | keyof SurfaceTexture3D)[];

function unknownInTexture(at: string, texture: Exclude<Texture3D, string>, issue: (at: string, message: string) => void): void {
    const noise = isNoiseTexture3D(texture), words: readonly string[] = noise ? NOISE_WORDS : PICTURE_WORDS;
    for (const key in texture) {
        // The mark of a model file's own picture, which no author writes (`bareTexture`, looks.ts).
        if (key === "second" || words.includes(key) || (texture as unknown as Bag)[key] === undefined) continue;
        const instead = noise && key === "size" ? "`scale` is how many features go to a metre, so a size of 0.02 is `scale: 50`." : didYouMean(key, words, `it has ${list(words)}.`);
        issue(`${at}.${key}`, `A ${noise ? "noise" : "picture"} has no \`${key}\`: ${instead}`);
    }
}

const NOISY: ReadonlySet<string> = new Set(["maps.color", "maps.normal", "maps.roughness", "maps.height"]);

/** `value` if it is one `field` takes, or its default. */
function checked(at: string, field: MaterialField, value: unknown, issue: (at: string, message: string) => void): unknown {
    const fallback = "default" in field ? field.default : undefined;
    if (value === undefined || value === null) return fallback;
    if (field.kind === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) {
            issue(at, `\`${at}\` is ${typeof value === "number" ? value : JSON.stringify(value)}, not a number.`);
            return fallback;
        }
        const { min = -Infinity, max = Infinity } = field;
        if (value >= min && value <= max) return value;
        const kept = value < min ? min : max;
        issue(at, `\`${at}\` is ${value}, and goes ${field.max === undefined ? `from ${min} up` : `from ${min} to ${max}`}. It is drawn as ${kept}.`);
        return kept;
    }
    if (field.kind === "pair") {
        const pair = pairOf(value, NaN);
        const { min = -Infinity } = field;
        if (!(Array.isArray(value) && value.length !== 2) && pair.every((v) => Number.isFinite(v) && v >= min)) return pair;
        issue(at, `\`${at}\` is ${JSON.stringify(value)}: write a number, or two as \`[1, 2]\`${min === 0 ? ", 0 or more" : ""}.`);
        return fallback;
    }
    if (field.kind === "boolean" && typeof value !== "boolean") {
        issue(at, `\`${at}\` is ${JSON.stringify(value)}: write \`true\` or \`false\`.`);
        return fallback;
    }
    if (field.kind === "enum" && !field.options.includes(value as string)) {
        const drawn = field.default ? ` It is drawn as "${field.default}".` : "";
        issue(at, `\`${at}\` is ${JSON.stringify(value)}, not ${list(field.options.map((o) => `"${o}"`), "or", "")}: write one of those.${drawn}`);
        return fallback;
    }
    return value;
}

function unknownKeys(m: Bag, issue: (at: string, message: string) => void): void {
    for (const key in m) {
        if (m[key] === undefined || key === "type" || key === "_plain" || Object.hasOwn(FIELDS, key) || isGroup(key)) continue;
        issue(key, `A material has no \`${key}\`: ${movedOption(key) ?? didYouMean(key, [...GROUP_NAMES, ...Object.keys(FIELDS)], `it has ${list([...GROUP_NAMES, ...Object.keys(OWN_FIELDS)])}, and what a mesh has itself.`)}`);
    }
}

function unknownGroupKeys(name: MaterialGroup, given: Bag, issue: (at: string, message: string) => void): void {
    for (const key in given) {
        if (given[key] === undefined || Object.hasOwn(MATERIAL_GROUPS[name], key)) continue;
        issue(`${name}.${key}`, `\`${name}\` has no \`${key}\`: ${didYouMean(key, Object.keys(MATERIAL_GROUPS[name]), `it has ${list(Object.keys(MATERIAL_GROUPS[name]))}.`)}`);
    }
}

/** What `material` names that no material has, without drawing it. */
export function unknownInMaterial3D(material: Material3D): MaterialIssue3D[] {
    const issues: MaterialIssue3D[] = [];
    const issue = (at: string, message: string) => void issues.push({ at, message });
    const kind = materialKindIssue3D(material.type);
    if (kind !== undefined) issue("type", kind);
    else if (!isLitMaterial3D(material)) {
        unknownOfKind(material, issue);
        return issues;
    }
    const m = material as Bag;
    unknownKeys(m, issue);
    for (const name of GROUP_NAMES) if (isObject(m[name])) unknownGroupKeys(name, m[name], issue);
    return issues;
}

/** What to write in place of a kind of material that is gone, or that there never was; `undefined` for one there is. */
export function materialKindIssue3D(type: string | undefined): string | undefined {
    if (type === undefined || KINDS.has(type)) return undefined;
    const moved = Object.hasOwn(MOVED_KINDS, type) ? MOVED_KINDS[type] : `the kinds are ${list([...KINDS].map((k) => `"${k}"`), "and", "")}`;
    return `There is no "${type}" material: ${moved}.`;
}

const KINDS: ReadonlySet<string> = new Set<NonNullable<Material3D["type"]> | "volume">(["lit", "normal", "depth", "points", "lineBasic", "lineDashed", "sprite", "shadow", "surface", "volume"]);

function list(names: readonly string[], word = "and", quote = "`"): string {
    const quoted = names.map((name) => `${quote}${name}${quote}`);
    return quoted.length < 2 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} ${word} ${quoted[quoted.length - 1]}`;
}

const BASICS = new Set(["type", "fill", "roughness", "metalness", "opacity", "emission", "emissionStrength"]);

/** Whether `material` has a colour and numbers and nothing else, so that there is nothing to look for in it. */
export function isBasicLit(material: LitMaterial3D): boolean {
    const { fill } = material;
    if (fill !== undefined && !(typeof fill === "string" ? isColorString(fill) : Array.isArray(fill) && fill.every((c) => typeof c === "number"))) return false;
    for (const key in material) if (!BASICS.has(key) && material[key as keyof LitMaterial3D] !== undefined) return false;
    return true;
}

const NO_PICTURES: readonly Texture3D[] = [];
const pictures = new WeakMap<LitMaterial3D, readonly Texture3D[]>();

/** Every picture a lit material draws. */
export function texturesOfLit3D(material: LitMaterial3D): readonly Texture3D[] {
    if (!isObject(material) || isBasicLit(material)) return NO_PICTURES;
    let out = pictures.get(material);
    if (!out) pictures.set(material, (out = picturesOf(material)));
    return out;
}

function picturesOf(material: LitMaterial3D): readonly Texture3D[] {
    const m = resolveLitMaterial3D(material);
    const out: (Texture3D | undefined)[] = [...Object.values(m.maps), m.brushed.map, m.film.map, m.lighting.type === "toon" ? m.lighting.ramp : undefined, ...m.layers.flatMap(({ picture, material }) => [picture, ...Object.values(material.maps)])];
    // Hidden layers' too, so showing one draws at once.
    if (Array.isArray(material.layers)) for (const layer of material.layers) {
        if (!layer?.hidden) continue;
        for (const mask of masksOf(layer.mask)) if (isObject(mask)) out.push(mask.picture as Texture3D);
        if (isObject(layer.material)) out.push(...texturesOfLit3D(layer.material));
    }
    return out.filter((texture) => texture !== undefined);
}

