import type { Color } from "@/attributes/shape/fill/color/parser";
import { colorOps } from "@/attributes/shape/fill/lerp";
import { lerpFill3D, resolveFill3D, type Fill3D, type ResolvedFill3D } from "./fill3d";
import type { LitMaterial3D, Material3D, MaterialOptions3D } from "./material";
import { checkMaterialLayers3D, lerpMaterialLayers3D, type ResolvedMaterialLayer3D } from "./material-layers";
import { BASIC_FIELDS, COMMON_FIELDS, GROUP_NAMES, MATERIAL_GROUPS, movedOption, MOVED_KINDS, OWN_FIELDS, type MaterialField, type MaterialGroup } from "./material-table";
import { isNoiseTexture3D, type Texture3D, type TextureProjection3D } from "./texture";

type Bag = Record<string, unknown>;

/** Whether `material` is a lit one: what has no `type` is. */
export function isLitMaterial3D(material: Material3D): material is LitMaterial3D {
    return material.type === undefined || material.type === "lit";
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

/** The tween of one of a mesh's own six values: from unset it starts at what an unset one is drawn as. */
export function lerpBasic3D<K extends keyof typeof BASIC_FIELDS>(name: K) {
    return <T>(from: T, to: T, t: number): T => lerpField(BASIC_FIELDS[name], from, to, t) as T;
}

/** A group that isn't there, beside one that is: the same, and none of it. */
function lerpGroup(name: MaterialGroup, from: unknown, to: unknown, t: number): unknown {
    const there = (from ?? to) as Bag | undefined;
    if (!isObject(there) || (from !== undefined && !isObject(from)) || (to !== undefined && !isObject(to))) return t < 1 ? from : to;
    const fields: Readonly<Record<string, MaterialField>> = MATERIAL_GROUPS[name];
    const none = (like: Bag): Bag => ("amount" in fields ? { ...like, amount: 0 } : {});
    return lerpFields(fields, (from as Bag | undefined) ?? none(to as Bag), (to as Bag | undefined) ?? none(from as Bag), t);
}

/** One material on its way to another, value by value: numbers and colours move, a group comes up from nothing, a picture or a switch changes at the end. */
export function lerpMaterial3D<T extends Material3D | undefined>(from: T, to: T, t: number): T {
    if (from === to || t >= 1) return to;
    if (t <= 0) return from;
    if ((from && !isLitMaterial3D(from)) || (to && !isLitMaterial3D(to))) return from;
    const a = (from ?? {}) as Bag, b = (to ?? {}) as Bag;
    const out: Bag = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (isGroup(key)) out[key] = lerpGroup(key, a[key], b[key], t);
        else if (key === "layers") out[key] = lerpMaterialLayers3D(a[key] as never, b[key] as never, t);
        else if (key === "fill") out[key] = lerpFill3D((a[key] ?? b[key]) as Fill3D, (b[key] ?? a[key]) as Fill3D, t);
        else out[key] = lerpFields(FIELDS, { [key]: a[key] }, { [key]: b[key] }, t)[key];
    }
    return out as T;
}

/** The materials of a mesh's parts, part by part; one that is new or goes changes at the end. */
export function lerpParts3D(from: Readonly<Record<string, Material3D>> | undefined, to: Readonly<Record<string, Material3D>> | undefined, t: number): Readonly<Record<string, Material3D>> | undefined {
    if (!from || !to || t >= 1) return t < 1 ? from : to;
    return Object.fromEntries(Object.entries(from).map(([part, material]) => [part, Object.hasOwn(to, part) ? lerpMaterial3D(material, to[part], t) : material]));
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
}

/** A {@link LitMaterial3D} with everything it leaves out filled in, checked: what a backend draws. */
export interface ResolvedLitMaterial3D {
    readonly shading: "lit" | "toon" | "unlit";
    readonly color: Color | undefined;
    readonly roughness: number;
    readonly metalness: number;
    readonly opacity: number | undefined;
    readonly emission: Color | undefined;
    readonly emissionStrength: number;
    readonly ior: number;
    readonly environment: number;
    readonly maps: {
        readonly color?: Texture3D;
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
    /** What a picture that doesn't say does past its edge: a `fill` shows once, a material's pictures repeat. */
    readonly wrap: "clamp" | "repeat";
    readonly relief: { readonly normal: number; readonly occlusion: number; readonly height: number; readonly level: number };
    readonly coat: { readonly amount: number; readonly roughness: number };
    readonly sheen: { readonly amount: number; readonly color: Color; readonly roughness: number };
    readonly glass: { readonly amount: number; readonly thickness: number; readonly tint: Color | undefined; readonly tintDepth: number };
    readonly brushed: { readonly amount: number; readonly angle: number; readonly map?: Texture3D };
    readonly film: { readonly amount: number; readonly thickness: readonly [number, number]; readonly ior: number; readonly map?: Texture3D };
    readonly mirror: { readonly amount: number; readonly fade: number };
    /** Bottom first. */
    readonly layers: readonly ResolvedMaterialLayer3D[];
    readonly ramp?: Texture3D;
    readonly flat: boolean;
    readonly issues: readonly MaterialIssue3D[];
}

const resolved = new WeakMap<LitMaterial3D, ResolvedLitMaterial3D>();

/** `material` as a backend draws it. The same object gives the same answer: a material is a value, never changed in place. */
export function resolveLitMaterial3D(material: LitMaterial3D): ResolvedLitMaterial3D {
    let out = resolved.get(material);
    if (!out) resolved.set(material, (out = resolve(material)));
    return out;
}

/** The place of a picture alone, as a `fill` has it. */
const OWN_PLACE = ["repeat", "offset", "rotation", "center"] as const;
const SHARED_PLACE = ["size", "repeat", "offset", "rotation", "projection", "sharpness"] as const;
/** What only a lit surface has. */
const LIT_ONLY = ["coat", "sheen", "glass", "brushed", "film", "mirror", "layers"] as const;
const NONE: Bag = {};

function resolve(material: LitMaterial3D): ResolvedLitMaterial3D {
    const issues: MaterialIssue3D[] = [];
    const issue = (at: string, message: string) => void issues.push({ at, message });
    const m = material as Bag;
    unknownKeys(m, issue);

    const group = (name: MaterialGroup): Bag | undefined => {
        const given = m[name];
        if (given === undefined || given === null) return undefined;
        if (!isObject(given)) {
            const first = Object.keys(MATERIAL_GROUPS[name])[0];
            issue(name, `\`${name}\` is a group of values, not ${JSON.stringify(given)}: write \`${name}: { ${first}: … }\`.`);
            return undefined;
        }
        for (const key in given) {
            if (given[key] === undefined || Object.hasOwn(MATERIAL_GROUPS[name], key)) continue;
            issue(`${name}.${key}`, `\`${name}\` has no \`${key}\`; it has ${list(Object.keys(MATERIAL_GROUPS[name]))}.`);
        }
        return given;
    };
    const read = (at: string, field: MaterialField, value: unknown) => checked(at, field, value, issue);
    const number = (name: MaterialGroup, of: Bag, key: string): number => read(`${name}.${key}`, (MATERIAL_GROUPS[name] as Record<string, MaterialField>)[key], of[key]) as number;
    const own = (key: string) => read(key, FIELDS[key], m[key]);

    const maps = group("maps") ?? NONE;
    const picture = (at: string, value: unknown, holds: "color" | "data"): Texture3D | undefined => textureOf(at, value, holds, issue);
    const map = (key: keyof typeof MATERIAL_GROUPS.maps, holds: "color" | "data" = "data") => picture(`maps.${key}`, maps[key], holds);

    const fill = fillOf(m.fill as Fill3D | undefined);
    let color = map("color", "color");
    if (fill.map !== undefined) {
        if (color !== undefined) issue("fill", "`fill` and `maps.color` are both pictures: only `fill` is drawn. Keep one, and tint `maps.color` with a colour in `fill`.");
        color = fill.map;
    }
    const orm = map("orm");
    const packed = {
        occlusion: map("occlusion") ?? orm,
        roughness: map("roughness") ?? orm,
        metalness: map("metalness") ?? orm,
        opacity: map("opacity"),
    };
    const height = map("height");

    const reliefs = group("relief");
    const relief = { normal: 1, occlusion: 1, height: 0, level: 0.5 };
    if (reliefs) for (const key of Object.keys(relief) as (keyof typeof relief)[]) relief[key] = number("relief", reliefs, key);
    if (relief.height !== 0 && !height) issue("relief.height", "`relief.height` moves the surface by a picture of heights, and there is none: give `maps: { height: … }`, a picture or a noise.");

    const coats = group("coat"), sheens = group("sheen"), glasses = group("glass"), brushes = group("brushed"), films = group("film"), mirrors = group("mirror");
    if (glasses && glasses.thickness === undefined) {
        issue("glass.thickness", "Glass needs to know how much of it light crosses: add `glass: { thickness: … }` in the mesh's units (the wall of a bottle, the whole of a marble), or `thickness: 0` for a thin pane. It is drawn as a thin pane.");
    }
    if (glasses && typeof m.metalness === "number" && m.metalness > 0.5) issue("glass", `No light goes through metal, and \`metalness\` is ${m.metalness}: leave \`metalness\` out of glass.`);
    const thickness = glasses ? number("glass", glasses, "thickness") : 0;
    const tintDepth = glasses?.tintDepth === undefined ? thickness || 1 : number("glass", glasses, "tintDepth");
    const filmed = pairOf(films && read("film.thickness", MATERIAL_GROUPS.film.thickness, films.thickness), 400);

    const { layers, issues: painted } = checkMaterialLayers3D(m.layers);
    painted.forEach((message) => issue("layers", message));
    const shading = own("shading") as ResolvedLitMaterial3D["shading"];
    if (shading !== "lit") {
        const unused = LIT_ONLY.filter((key) => m[key] !== undefined);
        if (unused.length) issue("shading", `A surface with \`shading: "${shading}"\` draws no ${list(unused, "or")}: leave ${unused.length > 1 ? "them" : "it"} out, or leave \`shading\` out for real light.`);
    }
    const ramp = picture("ramp", m.ramp, "data");
    if (ramp && shading !== "toon") issue("ramp", "`ramp` is the light of a toon surface: add `shading: \"toon\"`.");

    return {
        shading,
        color: fill.color,
        roughness: own("roughness") as number,
        metalness: m.metalness === undefined && packed.metalness !== undefined ? 1 : own("metalness") as number,
        opacity: m.opacity === undefined ? undefined : own("opacity") as number,
        emission: m.emission as Color | undefined,
        emissionStrength: own("emissionStrength") as number,
        ior: own("ior") as number,
        environment: own("environment") as number,
        maps: { color, normal: map("normal"), emission: map("emission", "color"), height: relief.height !== 0 ? height : undefined, ...packed },
        placement: placementOf(maps, fill.map, read, issue),
        wrap: fill.map !== undefined && !SHARED_PLACE.some((key) => maps[key] !== undefined) ? "clamp" : "repeat",
        relief,
        coat: { amount: coats ? number("coat", coats, "amount") : 0, roughness: coats ? number("coat", coats, "roughness") : 0 },
        sheen: { amount: sheens ? number("sheen", sheens, "amount") : 0, color: (sheens?.color as Color | undefined) ?? "#ffffff", roughness: sheens ? number("sheen", sheens, "roughness") : 1 },
        glass: { amount: glasses ? number("glass", glasses, "amount") : 0, thickness, tint: glasses?.tint as Color | undefined, tintDepth },
        brushed: { amount: brushes ? number("brushed", brushes, "amount") : 0, angle: brushes ? number("brushed", brushes, "angle") : 0, map: brushes && picture("brushed.map", brushes.map, "data") },
        film: {
            amount: films ? number("film", films, "amount") : 0,
            thickness: filmed,
            ior: films ? number("film", films, "ior") : 1.3,
            map: films && picture("film.map", films.map, "data"),
        },
        mirror: { amount: mirrors ? number("mirror", mirrors, "amount") : 0, fade: mirrors ? number("mirror", mirrors, "fade") : 0 },
        layers,
        ramp,
        flat: m.flat === true,
        issues,
    };
}

const NO_FILL: ResolvedFill3D = {};
const fills = new WeakMap<object, ResolvedFill3D>();

/** A rich fill makes a new surface each time it is resolved, and a mesh's textures are looked for before they are drawn. */
function fillOf(fill: Fill3D | undefined): ResolvedFill3D {
    if (fill === undefined || fill === null) return NO_FILL;
    if (typeof fill !== "object") return resolveFill3D(fill);
    let out = fills.get(fill);
    if (!out) fills.set(fill, (out = resolveFill3D(fill)));
    return out;
}

function placementOf(maps: Bag, fill: Texture3D | undefined, read: (at: string, field: MaterialField, value: unknown) => unknown, issue: (at: string, message: string) => void): MaterialPlacement3D {
    const fields = MATERIAL_GROUPS.maps;
    if (!SHARED_PLACE.some((key) => maps[key] !== undefined)) {
        const own = (typeof fill === "object" ? fill : NONE) as Bag;
        return { projection: "uv", size: null, repeat: pairOf(own.repeat, 1), offset: pairOf(own.offset, 0), rotation: (own.rotation as number | undefined) ?? 0, center: pairOf(own.center, 0), sharpness: 4 };
    }
    const projection = read("maps.projection", fields.projection, maps.projection) as TextureProjection3D;
    let size = maps.size === undefined ? null : pairOf(read("maps.size", fields.size, maps.size), 1);
    if (size && !(size[0] > 0 && size[1] > 0)) {
        issue("maps.size", `\`maps.size\` is ${JSON.stringify(maps.size)}: it is what one tile covers, in metres, and more than 0.`);
        size = null;
    }
    if (maps.size !== undefined && maps.repeat !== undefined) issue("maps.repeat", "`maps.size` already says how often the pictures repeat: leave `repeat` out.");
    if (projection !== "uv" && !size) {
        issue("maps.size", `\`maps.projection: "${projection}"\` needs to know how big the pictures are: add \`size\`, what one tile covers in metres. It is drawn 1 metre wide.`);
        size = [1, 1];
    }
    return {
        projection,
        size,
        repeat: pairOf(read("maps.repeat", fields.repeat, maps.repeat), 1),
        offset: pairOf(read("maps.offset", fields.offset, maps.offset), 0),
        rotation: read("maps.rotation", fields.rotation, maps.rotation) as number,
        center: [0, 0],
        sharpness: read("maps.sharpness", fields.sharpness, maps.sharpness) as number,
    };
}

function textureOf(at: string, value: unknown, holds: "color" | "data", issue: (at: string, message: string) => void): Texture3D | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value === "string") return value;
    if (!isObject(value)) {
        issue(at, `\`${at}\` is a picture: a path, or \`Tex.image(…)\`, not ${JSON.stringify(value)}.`);
        return undefined;
    }
    const texture = value as unknown as Texture3D;
    if (isNoiseTexture3D(texture)) {
        if (NOISY.has(at)) return texture;
        issue(at, `\`${at}\` can't be a noise: ${list([...NOISY])} can, and \`fill\`.`);
        return undefined;
    }
    if (holds === "data" && value.colorSpace === "srgb") {
        issue(at, `\`${at}\` holds measurements, not colours, and \`colorSpace: "srgb"\` would bend them: leave \`colorSpace\` out. It is read as measurements.`);
    }
    const placed = OWN_PLACE.filter((key) => value[key] !== undefined);
    if (placed.length && at !== "ramp") {
        issue(at, `\`${at}\` has ${list(placed)} of its own, and all pictures of a material are placed together: write \`maps: { size, offset, rotation, projection }\` once.`);
    }
    return texture;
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
        if (pair.every(Number.isFinite)) return pair;
        issue(at, `\`${at}\` is ${JSON.stringify(value)}: write a number, or two as \`[1, 2]\`.`);
        return fallback;
    }
    if (field.kind === "enum" && !field.options.includes(value as string)) {
        const facets = at === "shading" && (value === "flat" || value === "smooth") ? " Facets are `flat: true`." : "";
        issue(at, `\`${at}\` is ${JSON.stringify(value)}, not ${list(field.options.map((o) => `"${o}"`), "or", "")}.${facets}`);
        return fallback;
    }
    return value;
}

function unknownKeys(m: Bag, issue: (at: string, message: string) => void): void {
    for (const key in m) {
        if (m[key] === undefined || key === "type" || Object.hasOwn(FIELDS, key) || isGroup(key)) continue;
        issue(key, `A material has no \`${key}\`: ${movedOption(key) ?? `it has ${list([...GROUP_NAMES, ...Object.keys(OWN_FIELDS)])}, and what a mesh has itself.`}`);
    }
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

/** Every picture a lit material draws. */
export function texturesOfLit3D(material: LitMaterial3D): Texture3D[] {
    const m = resolveLitMaterial3D(material);
    const out: (Texture3D | undefined)[] = [...Object.values(m.maps), m.brushed.map, m.film.map, m.ramp, ...m.layers.map((layer) => layer.picture)];
    // Hidden layers' too, so showing one draws at once.
    if (Array.isArray(material.layers)) for (const layer of material.layers) if (layer?.hidden && layer.picture) out.push(layer.picture);
    return out.filter((texture) => texture !== undefined);
}

