// Writes a material into a 3D scene's word stream (`read_material` in crates/render3d/src/material.rs): what every
// material has, then what its kind has, and of a lit one's groups only those that are there.

import {
    LAYER_STATES, depthNudge3D, isLitMaterial3D, isNoiseTexture3D, isPlain3D, lightingIssue3D, lightingOf, materialKindIssue3D, overSurface3D, parseColor, resolveLitMaterial3D, toneMapped3D, unknownInMaterial3D,
    type Color, type FillPlacement3D, type LightingData3D, type LitMaterial3D, type Material3D, type MaterialCommon3D, type MaterialPlacement3D, type NoiseTexture3D, type RenderIssue,
    type ResolvedLitMaterial3D, type ResolvedMask3D, type ResolvedMaterialLayer3D, type SurfaceMaterial3D, type Texture3D, type VolumeMaterial3D,
} from "@motionscript/core";
import type { UserProgram } from "../user-shaders";
import { isLitSurface, type ShaderScope3D, type ShaderWriter, type WordWriter } from "./programs";
import { colorTexels, greenIsUp, isPicture3D, writePicture, type Picture3D, type Texels, type TextureTable } from "./textures";

type AnyMaterial = Material3D | VolumeMaterial3D;
type Kind = NonNullable<AnyMaterial["type"]>;

interface MaterialWriter extends WordWriter {
    color(c: Color | undefined): void;
}

/** Where a drawable's shader sits: its node and clock, and what writes it. */
export interface MaterialContext {
    readonly shaders: ShaderWriter;
    readonly at: ShaderScope3D;
    readonly textures: TextureTable | undefined;
    /** The scene's, for what says none of its own. */
    readonly lighting?: LightingData3D | null;
    /** Whose clock and programs those of the scene are. */
    readonly root?: ShaderScope3D;
    /** Whether a picture is loaded. */
    readonly here?: (texture: Picture3D) => boolean;
    readonly report: { unsupported: Set<string>; issues?: RenderIssue[] };
    /** What of the scene is glass, noted as it is written. */
    readonly glass?: { any: boolean; /** The node of the first that colours what is seen through it. */ tinted?: string };
}

const LIGHTING: Record<LightingData3D["type"], number> = { realistic: 0, unlit: 1, toon: 2, shader: 0 };
const KIND: Record<Exclude<Kind, "lit">, number> = { normal: 3, depth: 4, points: 5, lineBasic: 6, lineDashed: 6, sprite: 7, shadow: 8, surface: 9, volume: 10 };
const FACES: Record<string, number> = { front: 0, back: 1, both: 2 };
const BLEND: Record<string, number> = { normal: 0, additive: 1, subtractive: 2, multiply: 3, none: 4 };
const PROJECTION: Record<MaterialPlacement3D["projection"], number> = { uv: 0, object: 1, world: 2 };
const NOISE_KIND: Record<string, number> = { fbm: 0, ridged: 1, turbulence: 2, cells: 3 };
const WHERE: Record<string, number> = { all: 0, rim: 1, facing: 2, bottom: 3, top: 4, edges: 5, creases: 6 };
const PATTERN: Record<string, number> = { even: 0, noise: 1, picture: 2, shader: 3 };

const bits = (...on: (boolean | undefined)[]) => on.reduce<number>((all, bit, i) => all | (bit ? 1 << i : 0), 0);

function isWhite(color: Color | undefined): boolean {
    return color === undefined || (typeof color === "string" ? parseColor(color) : color).slice(0, 3).every((c) => c >= 1);
}

/** `part`: which part of a mesh it is what of. */
export function writeMaterial(w: MaterialWriter, material: AnyMaterial, ctx: MaterialContext, part?: { name: string; mesh: Material3D }): void {
    if (material.type === "surface" && material.fallback && !ctx.shaders.compiles("surface", material, ctx.at)) return writeMaterial(w, material.fallback, ctx, part);
    // A part is made of what its mesh is, mistakes and all, and those are the mesh's.
    const known = part && isLitMaterial3D(part.mesh) ? resolveLitMaterial3D(part.mesh).issues : [];
    const issue = (at: string, message: string) => {
        if (known.some((said) => said.at === at && said.message === message)) return;
        if (part) materialIssue(ctx.report, ctx.at.node, `parts.${part.name}.${at}`, `In the part \`${part.name}\`: ${message}`);
        else materialIssue(ctx.report, ctx.at.node, at, message);
    };
    const unknown = materialKindIssue3D(material.type);
    if (unknown) issue("type", unknown);
    if (unknown || isLitMaterial3D(material as Material3D)) {
        const lit = resolveLitMaterial3D(material as LitMaterial3D, ctx.lighting);
        for (const { at, message } of lit.issues) issue(at, message);
        writeCommon(w, LIGHTING[lit.lighting.type], material as LitMaterial3D, lit.color, lit.opacity, { flat: lit.flat, lighting: lit.lighting });
        writeLit(w, lit, ctx);
        if (inRealLight(lit.lighting)) noteGlass(lit, ctx, (m) => m.glass.tint !== undefined || m.maps.color !== undefined || !isWhite(m.color));
        return;
    }
    for (const { at, message } of unknownInMaterial3D(material as Material3D)) issue(at, message);
    const m = material as Exclude<AnyMaterial, LitMaterial3D>;
    writeCommon(w, KIND[m.type], m as MaterialCommon3D, "color" in m ? m.color : undefined, "opacity" in m ? m.opacity : undefined, {
        flat: m.type === "normal" && m.flat === true,
        steady: m.type === "points" && m.sizeAttenuation === false,
        dashed: m.type === "lineDashed",
    });
    if (m.type === "points") w.f(m.size);
    if (m.type === "lineDashed") { w.f(m.dashSize); w.f(m.gapSize); w.f(m.scale); }
    if (m.type === "sprite") w.f(m.rotation);
    if (m.type === "points" || m.type === "sprite") writeOwnPicture(w, m.map, ctx);
    if (m.type === "surface" || m.type === "volume") {
        const s = m as SurfaceMaterial3D | VolumeMaterial3D;
        const program = ctx.shaders.shader(s.type, s, ctx.at);
        w.u(s.type === "surface" && s.mirror ? 1 : 0);
        w.f(s.type === "surface" ? s.reach : undefined);
        w.u(s.type === "volume" ? s.steps ?? 64 : 0);
        if (s.type === "surface") writeOver(w, s, ctx, issue, program);
    }
}

function noteGlass(lit: ResolvedLitMaterial3D, { glass, at }: MaterialContext, tints: (m: ResolvedLitMaterial3D) => boolean): void {
    if (!glass) return;
    for (const m of [lit, ...lit.layers.map((l) => l.material)]) {
        if (m.glass.amount <= 0) continue;
        glass.any = true;
        if (tints(m)) glass.tinted ??= at.node;
    }
}

const inRealLight = (lighting: LightingData3D) => lighting.type === "realistic" || lighting.type === "shader";

/** The shader that says what a material does with light: its own, on its own clock, or the scene's. */
function writeLighting(w: MaterialWriter, own: LightingData3D & { type: "shader" }, ctx: MaterialContext): void {
    ctx.shaders.shader("lighting", own, own === ctx.lighting ? ctx.root ?? ctx.at : ctx.at);
}

/** What lies over a surface shader and gets into it, as on a lit material, and what is done with light there. */
function writeOver(w: MaterialWriter, material: SurfaceMaterial3D, ctx: MaterialContext, issue: (at: string, message: string) => void, program: UserProgram | null): void {
    const { lighting } = material, shades = program !== null && !isLitSurface(program);
    let over = overSurface3D(material);
    if (shades && Object.keys(over).length > 0) {
        const names = Object.keys(over).map((name) => `\`${name}\``).join(", ");
        issue("shade", `${names}: a \`fn shade\` is a surface's final colour, with nothing over it and no light inside. Write \`fn surface\` for a lit one, or leave ${names.includes(",") ? "them" : "it"} out.`);
        over = {};
    }
    const lit = resolveLitMaterial3D(over);
    for (const { at, message } of lit.issues) issue(at, message);
    // The shader says its colour, so it is taken to have one.
    noteGlass(lit, ctx, (m) => m === lit || m.glass.tint !== undefined || m.maps.color !== undefined || !isWhite(m.color));
    const wrong = lightingIssue3D(lighting), said = lightingOf(lighting);
    if (wrong) issue("lighting", `\`lighting\`: ${wrong}`);
    else if (said && !inRealLight(said)) issue("lighting", `A surface shader takes real light or a \`Lighting.shader(SOURCE)\`, not \`Lighting.${said.type}()\`: for a colour of its own write \`fn shade\`.`);
    else if (said && shades) issue("lighting", "`fn shade` is a surface's final colour, so no `lighting` is asked about it: write `fn surface` for a lit one, or leave `lighting` out.");
    const own = said ?? ctx.lighting;
    writeLit(w, own?.type === "shader" ? { ...lit, lighting: own } : lit, ctx);
}

/** Says what is wrong with a node's material, once: a mesh's parts are made of what it is, mistakes and all. */
export function materialIssue({ issues }: MaterialContext["report"], node: string, at: string, message: string): void {
    const feature = `material:${at}`;
    if (issues?.some((said) => said.feature === feature && said.message === message && (said.nodeId ?? "") === node)) return;
    issues?.push({ kind: "missing", feature, message, ...(node && { nodeId: node }) });
}

function writeCommon(w: MaterialWriter, kind: number, m: MaterialCommon3D, color: Color | undefined, opacity: number | undefined, own: { flat?: boolean; steady?: boolean; dashed?: boolean; lighting?: LightingData3D }): void {
    w.u(kind);
    w.u(bits(
        m.transparent === true, m.wireframe === true, !isPlain3D(m), own.flat, !toneMapped3D(m, own.lighting), m.visible === false, m.depthTest === false,
        m.depthWrite !== undefined, m.depthWrite === true, m.polygonOffset === true, own.steady, own.dashed,
    ));
    w.color(color);
    w.f(opacity);
    w.u((FACES[m.faces ?? "front"] ?? 0) | ((BLEND[m.blend ?? "normal"] ?? 0) << 4));
    w.f(m.alphaTest);
    if (m.polygonOffset === true) { w.f(depthNudge3D(m.polygonOffsetFactor)); w.f(depthNudge3D(m.polygonOffsetUnits)); }
}

function writeLit(w: MaterialWriter, m: ResolvedLitMaterial3D, ctx: MaterialContext): void {
    const lit = inRealLight(m.lighting), ramp = m.lighting.type === "toon" ? m.lighting.ramp : undefined;
    const { relief, coat, sheen, subsurface, glass, brushed, film, mirror } = m;
    const maps: Pictures = lit ? { ...m.maps, brushed: brushed.amount !== 0 ? brushed.map : undefined, film: film.amount > 0 ? film.map : undefined } : m.maps;
    const layers = lit ? m.layers : [];
    const toon = isPicture3D(ramp) && ctx.textures !== undefined && (ctx.here?.(ramp) ?? true);
    const groups = {
        maps: PICTURES.some((k) => maps[k] !== undefined),
        relief: maps.normal !== undefined || maps.occlusion !== undefined || maps.height !== undefined,
        coat: lit && coat.amount > 0,
        sheen: lit && sheen.amount > 0,
        glass: lit && glass.amount > 0,
        brushed: lit && brushed.amount !== 0,
        film: lit && film.amount > 0,
        mirror: lit && mirror.amount > 0,
        layers: layers.length > 0,
        ramp: toon,
        subsurface: lit && subsurface.amount > 0 && subsurface.radius > 0,
        lighting: m.lighting.type === "shader",
    };
    w.f(m.strength);
    w.f(m.roughness);
    w.f(m.metalness);
    w.color(m.emission);
    w.f(m.emissionStrength);
    w.f(m.environment);
    w.f(m.ior);
    w.u(bits(...Object.values(groups)));
    if (groups.maps) writeMaps(w, maps, m.placement, m.wrap, ctx, m.fillPlace);
    if (groups.relief) { w.f(relief.normal); w.f(relief.occlusion); w.f(relief.height); w.f(relief.level); w.u(relief.by === "pixels" ? 1 : 0); }
    if (groups.coat) { w.f(coat.amount); w.f(coat.roughness); }
    if (groups.sheen) { w.color(sheen.color); w.f(sheen.amount); w.f(sheen.roughness); }
    if (groups.glass) { w.f(glass.amount); w.f(glass.thickness); w.color(glass.tint); w.f(glass.tint === undefined ? 0 : glass.tintDepth); }
    if (groups.brushed) { w.f(brushed.amount); w.f(brushed.angle); w.f(greenIsUp(maps.brushed) ? 1 : -1); }
    if (groups.film) { w.f(film.amount); w.f(film.ior); w.f(film.thickness[0]); w.f(film.thickness[1]); }
    if (groups.mirror) { w.f(mirror.amount); w.f(mirror.fade); }
    if (groups.layers) writeLayers(w, layers, ctx);
    if (toon) writePicture(w, ramp, "data", ctx.textures);
    if (groups.subsurface) { w.f(subsurface.amount); w.color(subsurface.color); w.f(subsurface.radius); }
    if (m.lighting.type === "shader") writeLighting(w, m.lighting, ctx);
}

/** Where the pictures of `material` lie on uvs: whether it needs any, and whether it measures them. */
export function uvsOf(material: AnyMaterial): { readonly read: boolean; readonly measured: boolean } {
    if (material.type !== "surface" && !isLitMaterial3D(material as Material3D)) return { read: false, measured: false };
    const lit = resolveLitMaterial3D(material.type === "surface" ? overSurface3D(material) : material as LitMaterial3D);
    const all = [lit, ...lit.layers.map((l) => l.material)].map(({ maps, brushed, film, placement, fillPlace }) => {
        const placed = Object.entries(maps).flatMap(([key, map]) => (fillPlace && key === "color" ? [] : [map]));
        const read = placement.projection === "uv" && [...placed, brushed.map, film.map].some(isPicture3D);
        return { read: read || (fillPlace?.span === "side" && isPicture3D(maps.color)), measured: read && placement.size !== null };
    });
    return { read: all.some((m) => m.read), measured: all.some((m) => m.measured) };
}

/** The pictures of a material, in the renderer's order. */
const PICTURES = ["color", "normal", "emission", "height", "occlusion", "roughness", "metalness", "opacity", "brushed", "film"] as const;
type Pictures = { readonly [K in (typeof PICTURES)[number]]?: Texture3D } & { readonly tint?: NoiseTexture3D };
/** What may be noise, in the renderer's order. */
const NOISY = ["color", "roughness", "normal", "height"] as const;

function texelsOf(key: (typeof PICTURES)[number], texture: Exclude<Texture3D, NoiseTexture3D>): Texels {
    if (key === "color" || key === "emission") return colorTexels(texture);
    return key === "normal" ? "normal" : "data";
}

/** Where the pictures lie, those there are, and what is noise. `fill`: the colour picture's own place, where it has one. */
function writeMaps(w: MaterialWriter, maps: Pictures, place: MaterialPlacement3D, wrap: "clamp" | "repeat", { textures, report, here = () => true }: MaterialContext, fill?: FillPlacement3D | null): void {
    // What ends at a picture's edge has no repeat to hide.
    const breakup = wrap === "repeat" ? place.breakup : null;
    w.u(PROJECTION[place.projection] | (place.size && place.projection === "uv" ? 16 : 0) | (breakup ? 32 : 0) | (fill ? 64 : 0));
    placementRows(place).forEach((v) => w.f(v));
    w.f(place.sharpness);
    if (breakup) breakup.forEach((n) => w.f(n));
    if (fill) {
        w.u(fill.span === "object" ? 1 : 0);
        placementRows({ ...fill, size: null }).forEach((v) => w.f(v));
    }
    const given = PICTURES.map((key) => (isPicture3D(maps[key]) && here(maps[key]) ? { key, texture: maps[key] } : undefined));
    if (!textures && given.some(Boolean)) report.unsupported.add("texture:map");
    w.u(textures ? bits(...given.map(Boolean)) : 0);
    if (textures) for (const p of given) if (p) writePicture(w, p.texture, texelsOf(p.key, p.texture), textures, fill && p.key === "color" ? "clamp" : wrap);
    const noises = NOISY.map((key) => (isNoiseTexture3D(maps[key]) ? maps[key] : key === "color" ? maps.tint : undefined));
    w.u(bits(...noises.map(Boolean)));
    for (const n of noises) if (n) { w.f(n.scale ?? 4); w.f(n.octaves ?? 4); w.f(n.seed ?? 0); w.f(NOISE_KIND[n.noise] ?? 0); }
    if (noises[0]) { w.color(noises[0].colors?.[0]); w.color(noises[0].colors?.[1]); }
}

/** From uvs, or a projection's metres, to tiles: rows of a 3x2, as three's `Texture.matrix` has them. */
export function placementRows({ size, repeat, offset: [tx, ty], rotation, center: [cx, cy] }: Omit<MaterialPlacement3D, "projection" | "sharpness" | "breakup">): [number, number, number, number, number, number] {
    const [sx, sy] = size ? [1 / size[0], 1 / size[1]] : repeat;
    const r = (rotation * Math.PI) / 180;
    const c = Math.cos(r), s = Math.sin(r);
    return [sx * c, sx * s, -sx * (c * cx + s * cy) + cx + tx, -sy * s, sy * c, -sy * (-s * cx + c * cy) + cy + ty];
}

const pair = (v: unknown, d: number): [number, number] => {
    if (v === undefined) return [d, d];
    if (Array.isArray(v)) return [v[0] ?? d, v[1] ?? d];
    const { x = d, y = d } = v as { x?: number; y?: number };
    return [x, y];
};

/** Where a picture that is no material's lies: as it says itself. */
function placeOf(texture: Texture3D): MaterialPlacement3D {
    const t = (typeof texture === "string" ? {} : texture) as { repeat?: unknown; offset?: unknown; rotation?: number; center?: unknown };
    return { projection: "uv", size: null, repeat: pair(t.repeat, 1), offset: pair(t.offset, 0), rotation: t.rotation ?? 0, center: pair(t.center, 0), sharpness: 4, breakup: null };
}

/** A sprite's or a point's one picture. */
function writeOwnPicture(w: MaterialWriter, map: Texture3D | undefined, ctx: MaterialContext): void {
    w.u(map ? 1 : 0);
    if (map) writeMaps(w, { color: map }, placeOf(map), "clamp", ctx);
}

function writeMask(w: MaterialWriter, m: ResolvedMask3D, { textures, report, shaders, at, here = () => true }: MaterialContext): void {
    w.u(WHERE[m.where] | (PATTERN[m.pattern] << 4));
    for (const v of [m.spread, m.scale, m.seed]) w.f(v);
    const picture = isPicture3D(m.picture) && here(m.picture) ? m.picture : undefined;
    if (picture && !textures) report.unsupported.add("texture:map");
    w.u(picture && textures ? 1 : 0);
    if (picture && textures) {
        writePicture(w, picture, "data", textures, "repeat");
        placementRows(placeOf(picture)).forEach((v) => w.f(v));
    }
    for (const v of [m.width, m.sized, m.softness]) w.f(v);
    if (m.shader) shaders.shader("mask", m.shader, at);
}

/** Bottom first: where and pattern, strength, spread, scale, seed, the picture and its place, width, softness, height; then what its material states, and that. */
function writeLayers(w: MaterialWriter, layers: readonly ResolvedMaterialLayer3D[], ctx: MaterialContext): void {
    w.u(layers.length);
    for (const l of layers) {
        w.f(l.strength);
        w.f(l.height);
        writeMask(w, l, ctx);
        w.u(l.also?.length ?? 0);
        l.also?.forEach((mask) => writeMask(w, mask, ctx));
        w.u(bits(l.whole, ...LAYER_STATES.map((state) => l.states[state])));
        w.color(l.material.color);
        // A packed picture brings an occlusion that a layer has no use for.
        writeLit(w, { ...l.material, maps: { ...l.material.maps, occlusion: undefined } }, ctx);
    }
}
