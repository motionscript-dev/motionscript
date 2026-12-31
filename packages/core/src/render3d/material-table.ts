import { didYouMean, nearestWord } from "@/util/nearest-word";
import type { PropertyEditor } from "@/attributes/properties/decorator";
import type { Brushed3D, Coat3D, Film3D, Glass3D, MaterialBasics3D, MaterialCommon3D, MaterialMaps3D, MaterialOptions3D, Material3D, Mirror3D, Relief3D, Sheen3D, Subsurface3D, SurfaceOver3D } from "./material";

/** What one value of a material is: what it may be, what it is unless said, and what a host edits it with. The checks, the tween and the editor all read this table. */
export type MaterialField =
    | { readonly kind: "number"; readonly default?: number; readonly min?: number; readonly max?: number; readonly step: number; readonly unit?: string }
    /** Two numbers, or one for both. */
    | { readonly kind: "pair"; readonly default?: number; readonly min?: number; readonly step: number; readonly unit?: string }
    /** `unset` is what one that isn't given looks like, where a tween starts. */
    | { readonly kind: "color"; readonly default?: string; readonly unset?: string }
    | { readonly kind: "texture"; readonly holds: "color" | "data" }
    | { readonly kind: "enum"; readonly options: readonly string[]; readonly default?: string }
    | { readonly kind: "boolean" }
    /** Checked where it is used. */
    | { readonly kind: "other"; readonly editor?: string };

type Fields<T> = { readonly [K in keyof Required<T>]: MaterialField };

const share = (value: number): MaterialField => ({ kind: "number", default: value, min: 0, max: 1, step: 0.01 });
const picture = (holds: "color" | "data" = "data"): MaterialField => ({ kind: "texture", holds });

export const BASIC_FIELDS: Fields<MaterialBasics3D> = {
    fill: { kind: "other", editor: "fills" },
    roughness: share(1),
    metalness: share(0),
    opacity: share(1),
    emission: { kind: "color", unset: "#000000" },
    emissionStrength: { kind: "number", default: 1, min: 0, step: 0.1 },
};

export const COMMON_FIELDS: Fields<MaterialCommon3D> = {
    opacity: share(1),
    visible: { kind: "boolean" },
    transparent: { kind: "boolean" },
    alphaTest: share(0),
    faces: { kind: "enum", options: ["front", "back", "both"], default: "front" },
    wireframe: { kind: "boolean" },
    blend: { kind: "enum", options: ["normal", "additive", "subtractive", "multiply", "none"], default: "normal" },
    toneMapped: { kind: "boolean" },
    depthWrite: { kind: "boolean" },
    depthTest: { kind: "boolean" },
    polygonOffset: { kind: "boolean" },
    polygonOffsetFactor: { kind: "number", step: 1 },
    polygonOffsetUnits: { kind: "number", step: 1 },
};

const coat: Fields<Coat3D> = { amount: share(1), roughness: share(0) };
const sheen: Fields<Sheen3D> = { amount: share(1), color: { kind: "color", default: "#ffffff" }, roughness: share(1) };
const subsurface: Fields<Subsurface3D> = {
    amount: share(1),
    color: { kind: "color", default: "#ffffff" },
    radius: { kind: "number", default: 0.02, min: 0, step: 0.001, unit: "m" },
};
const glass: Fields<Glass3D> = {
    amount: share(1),
    thickness: { kind: "number", default: 0, min: 0, step: 0.01, unit: "m" },
    tint: { kind: "color", default: "#ffffff" },
    tintDepth: { kind: "number", min: 0, step: 0.01, unit: "m" },
};
const brushed: Fields<Brushed3D> = { amount: share(1), angle: { kind: "number", default: 0, step: 1, unit: "°" }, map: picture() };
const film: Fields<Film3D> = {
    amount: share(1),
    thickness: { kind: "pair", default: 400, min: 0, step: 10, unit: "nm" },
    ior: { kind: "number", default: 1.3, min: 1, max: 3, step: 0.01 },
    map: picture(),
};
const mirror: Fields<Mirror3D> = { amount: share(1), fade: { kind: "number", default: 0, min: 0, step: 0.1, unit: "m" } };
const relief: Fields<Relief3D> = {
    normal: { kind: "number", default: 1, step: 0.05 },
    occlusion: share(1),
    height: { kind: "number", default: 0, step: 0.01, unit: "m" },
    level: share(0.5),
    by: { kind: "enum", options: ["vertices", "pixels"], default: "vertices" },
};
const maps: Fields<MaterialMaps3D> = {
    color: picture("color"),
    normal: picture(),
    orm: picture(),
    occlusion: picture(),
    roughness: picture(),
    metalness: picture(),
    opacity: picture(),
    emission: picture("color"),
    height: picture(),
    size: { kind: "pair", step: 0.05, unit: "m" },
    repeat: { kind: "pair", default: 1, step: 0.1, unit: "×" },
    offset: { kind: "pair", default: 0, step: 0.05 },
    rotation: { kind: "number", default: 0, step: 1, unit: "°" },
    projection: { kind: "enum", options: ["uv", "object", "world"], default: "uv" },
    sharpness: { kind: "number", default: 4, min: 1, step: 0.5 },
    breakup: { kind: "boolean" },
    breakupGrid: { kind: "pair", min: 1, step: 1, unit: "×" },
};

export const MATERIAL_GROUPS = { maps, relief, coat, sheen, subsurface, glass, brushed, film, mirror } as const satisfies { readonly [group: string]: Readonly<Record<string, MaterialField>> };
export type MaterialGroup = keyof typeof MATERIAL_GROUPS;
export const GROUP_NAMES = Object.keys(MATERIAL_GROUPS) as MaterialGroup[];

export const OWN_FIELDS: { readonly [K in Exclude<keyof MaterialOptions3D, MaterialGroup | keyof MaterialCommon3D>]-?: MaterialField } = {
    fillSpan: { kind: "enum", options: ["object", "side"] },
    layers: { kind: "other", editor: "materialLayers3d" },
    strength: share(1),
    ior: { kind: "number", default: 1.5, min: 1, max: 3, step: 0.01 },
    environment: { kind: "number", default: 1, min: 0, step: 0.05 },
    lighting: { kind: "other", editor: "lighting3d" },
    flat: { kind: "boolean" },
};

/** What a host edits a mesh's `material` with, group by group. */
export function materialProperties(): Record<string, PropertyEditor> {
    const out: Record<string, PropertyEditor> = {};
    const editor = (field: MaterialField): PropertyEditor => {
        if (field.kind === "other") return { kind: field.editor };
        if (field.kind === "pair") return { ...field, kind: "number" };
        return { ...field };
    };
    const all = (fields: Readonly<Record<string, MaterialField>>) => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, editor(field)]));
    for (const group of GROUP_NAMES) out[group] = { kind: "object", properties: all(MATERIAL_GROUPS[group]) };
    const { opacity: _own, ...common } = COMMON_FIELDS;
    return { ...out, ...all(OWN_FIELDS), ...all(common) };
}

/** Where a value that other engines have on a material is said here; `null` where nothing draws it. */
const MOVED: Readonly<Record<string, string | null>> = {
    map: "maps.color",
    alphaMap: "maps.opacity",
    aoMap: "maps.occlusion",
    aoMapIntensity: "relief.occlusion",
    normalMap: "maps.normal",
    normalScale: "relief.normal",
    roughnessMap: "maps.roughness",
    metalnessMap: "maps.metalness",
    emissionMap: "maps.emission",
    emissiveMap: "maps.emission",
    bumpMap: "maps.height",
    bumpScale: "relief.height",
    displacementMap: "maps.height",
    displacementScale: "relief.height",
    displacementBias: "relief.level",
    envMapIntensity: "environment",
    mirrorFade: "mirror.fade",
    clearcoat: "coat.amount",
    clearcoatRoughness: "coat.roughness",
    transmission: "glass.amount",
    transmissionDepth: "glass.thickness",
    thickness: "glass.thickness",
    tint: "glass.tint",
    attenuationColor: "glass.tint",
    attenuationDistance: "glass.tintDepth",
    sheenColor: "sheen.color",
    sheenRoughness: "sheen.roughness",
    anisotropy: "brushed.amount",
    anisotropyRotation: "brushed.angle",
    anisotropyMap: "brushed.map",
    iridescence: "film.amount",
    iridescenceIOR: "film.ior",
    iridescenceThicknessMin: "film.thickness",
    iridescenceThicknessMax: "film.thickness",
    iridescenceThicknessRange: "film.thickness",
    iridescenceThicknessMap: "film.map",
    envMap: null,
    lightMap: null,
    lightMapIntensity: null,
    clearcoatMap: null,
    clearcoatNormalMap: null,
    clearcoatRoughnessMap: null,
    transmissionMap: null,
    thicknessMap: null,
    specularMap: null,
    matcap: null,
    dithering: null,
    params: null,
};

const SAID_DIFFERENTLY: Readonly<Record<string, string>> = {
    vertexColors: "a mesh that has colours of its own is drawn in them, so leave it out",
    color: "a surface's colour is `fill`",
    ...Object.fromEntries(["shading", "ramp", "gradientMap", "unlit", "toon"].map((key) => [key, "how a surface answers light is its `lighting`: `Lighting.unlit()`, `Lighting.toon({ ramp })` or `Lighting.shader(SOURCE)`"])),
    shininess: "a tight highlight is a low `roughness`",
    specular: "how much a surface reflects is its `ior`, and the colour of a metal's reflections its `fill`",
    specularIntensity: "how much a surface reflects is its `ior`",
    translucency: "light that comes through is `subsurface: { color, radius }`",
    subsurfaceColor: "it is `subsurface: { color }`",
    subsurfaceRadius: "it is `subsurface: { radius }`",
    specularColor: "the colour of a metal's reflections is its `fill`",
    emissive: "the light it gives off is `emission`",
    emissiveIntensity: "it is `emissionStrength`",
    side: "it is `faces`: \"front\", \"back\" or \"both\"",
    flatShading: "it is `flat: true`",
    blending: "it is `blend`: \"additive\", \"multiply\" and so on",
};

/** `a.b` as an author writes it. */
const written = (path: string) => path.split(".").reduceRight((inside, key) => (inside ? `${key}: { ${inside} }` : key), "");

/** What to write in a material in place of `key`, as other engines call it; `undefined` for a key none has. */
export function movedOption(key: string): string | undefined {
    if (key === "material") return "it is one already, so write what is in there beside its `fill`.";
    if (Object.hasOwn(SAID_DIFFERENTLY, key)) return `${SAID_DIFFERENTLY[key]}.`;
    const path = Object.hasOwn(MOVED, key) ? MOVED[key] : undefined;
    if (path === undefined) return undefined;
    return path === null ? "it drew nothing, so leave it out." : `it is now \`${written(path)}\`.`;
}

/** What a mesh has no entry for though one might look for it, with what to write instead. A torus has a `thickness`. */
export const MOVED_FROM_MESH: Readonly<Record<string, string>> = {
    ...Object.fromEntries(Object.entries(MOVED).filter(([key, path]) => path !== null && key !== "thickness").map(([key, path]) => [key, `it is now \`material: { ${written(path!)} }\`.`])),
    color: "a mesh's colour is its `fill`.",
    vertexColors: "a mesh that has colours of its own is drawn in them, so leave it out.",
    override: "it is now `parts`, by the same names.",
    ...Object.fromEntries(["shading", "ramp", "gradientMap", "unlit", "toon"].map((key) => [key, "how a mesh answers light is its `lighting`: `Lighting.unlit()`, `Lighting.toon({ ramp })` or `Lighting.shader(SOURCE)`."])),
    ...Object.fromEntries(["shininess", "specular", "specularIntensity", "specularColor", "emissive", "emissiveIntensity", "side", "flatShading", "blending"].map((key) => [key, `${SAID_DIFFERENTLY[key]}.`])),
};

const SHADOW = "it is `shadow`: true or false, and on a mesh `{ cast, receive }` too.";
/** What other engines call something that isn't a material's: our word for it, and what to write. */
const OTHER_NAMES: Readonly<Record<string, readonly [ours: string, write: string]>> = {
    castShadow: ["shadow", SHADOW],
    receiveShadow: ["shadow", SHADOW],
    skyColor: ["sky", "it is `sky`."],
    groundColor: ["ground", "it is `ground`."],
    decay: ["intensity", "light fades with distance as real light does, so leave it out."],
    focalLength: ["lens", "it is `lens`, in millimetres."],
    filmGauge: ["sensor", "it is `sensor`, in millimetres."],
    aperture: ["fStop", "it is `fStop`: 1.4 blurs a lot, 16 hardly anything."],
    focusDistance: ["focus", "it is `focus`: a distance in metres, or a point."],
};

/** What to write for `key`, a name something in 3D that has the `words` doesn't have, or `orElse`. */
export function writeInstead3D(key: string, words: Iterable<string>, orElse: string): string {
    const own = new Set(words);
    if (own.has("roughness") && own.has("material") && Object.hasOwn(MOVED_FROM_MESH, key)) return MOVED_FROM_MESH[key];
    const other = Object.hasOwn(OTHER_NAMES, key) ? OTHER_NAMES[key] : undefined;
    if (other && own.has(other[0])) return other[1];
    const near = nearestWord(key, own);
    return near === undefined ? orElse : `did you mean \`${near}\`?`;
}

/** Everything of a material that a mesh also takes beside its `fill`, as if it stood in its `material`: all but `visible`, which is the mesh's own. */
export const BESIDE_FILL: ReadonlySet<string> = new Set([...GROUP_NAMES, ...Object.keys(OWN_FIELDS), ...Object.keys(COMMON_FIELDS).filter((key) => key !== "visible" && key !== "opacity")]);

/** Whether `value` under `key` is the material's and not the shape's, which has `mirror: "x"` and names for its `faces`. */
export function isBesideFill(key: string, value: unknown): boolean {
    if (!BESIDE_FILL.has(key)) return false;
    return key === "mirror" ? typeof value !== "string" : key === "faces" ? typeof value !== "object" : true;
}

/** What a mesh in a document has to say in a `to` or a `set`, which would take the place of its whole `material`. */
export const NOT_IN_A_CHANGE: Readonly<Record<string, string>> = Object.fromEntries([...BESIDE_FILL].map((key) => [key, `change it with \`materialTo\`, or write the whole \`material: { ${key}: … }\`.`]));

/** What of a lit material an author's `fn surface` has too. */
export const SURFACE_OVER: Readonly<Record<SurfaceOver3D, true>> = { coat: true, sheen: true, subsurface: true, glass: true, brushed: true, film: true, layers: true, strength: true, ior: true, environment: true };

type OtherKind = Exclude<NonNullable<Material3D["type"]>, "lit">;
type KeysOf<K extends OtherKind> = Exclude<keyof Extract<Material3D, { type: K }>, keyof MaterialCommon3D | "type">;
export const OF_KIND: { readonly [K in OtherKind]: Readonly<Record<KeysOf<K>, true>> } = {
    normal: { flat: true },
    depth: {},
    points: { color: true, size: true, sizeAttenuation: true, map: true },
    lineBasic: { color: true, width: true },
    lineDashed: { color: true, width: true, dashSize: true, gapSize: true, scale: true },
    sprite: { color: true, map: true, rotation: true },
    shadow: { color: true },
    surface: { source: true, language: true, contract: true, uniforms: true, textures: true, buffers: true, mirror: true, reach: true, lighting: true, fallback: true, ...SURFACE_OVER },
};

/** What a material of another kind than a lit one says that its kind doesn't have. */
export function unknownOfKind(material: Material3D, issue: (at: string, message: string) => void): void {
    const own = Object.hasOwn(OF_KIND, material.type ?? "") ? OF_KIND[material.type as OtherKind] : undefined;
    if (!own) return;
    for (const key in material) {
        if (key === "type" || key === "_plain" || Object.hasOwn(own, key) || Object.hasOwn(COMMON_FIELDS, key) || (material as unknown as Record<string, unknown>)[key] === undefined) continue;
        const words = [...Object.keys(own), ...Object.keys(COMMON_FIELDS)];
        issue(key, `A "${material.type}" material has no \`${key}\`: ${didYouMean(key, words, `it has ${words.map((w) => `\`${w}\``).join(", ")}.`)}`);
    }
}

/** Kinds of material other engines have, with what to write instead. */
export const MOVED_KINDS: Readonly<Record<string, string>> = {
    basic: "write `Mat.lit({ lighting: Lighting.unlit(), … })`",
    standard: "write `Mat.lit({ … })`",
    physical: "write `Mat.lit({ … })`, whose `coat`, `sheen`, `glass`, `brushed` and `film` are what it had",
    phong: "write `Mat.lit({ … })`; a tight highlight is a low `roughness`",
    lambert: "write `Mat.lit({ roughness: 1, … })`",
    toon: "write `Mat.lit({ lighting: Lighting.toon({ ramp }), … })`",
    matcap: "write `Mat.shader(…)`, whose `fn shade` returns the picture's colour for `in.normal`",
};
