import { colorOps } from "@/attributes/shape/fill/lerp";
import type { FinishResolved } from "@/attributes/shape/finish/finish";
import { finishMaterial } from "@/render3d/finish3d";
import { flatColor3D, lerpFill3D, resolveFill3D, type Fill3D } from "@/render3d/fill3d";
import type { Geometry3D } from "@/render3d/geometry";
import { Graphics3D, resolveMaterialShorthand3D, type MaterialShorthand3D } from "@/render3d/graphics3d";
import type { Material3D, Shading3D } from "@/render3d/material";
import { lerpMaterialLayers3D, type MaterialLayer3D } from "@/render3d/material-layers";
import type { Texture3D } from "@/render3d/texture";
import type { Blend3D, Faces3D } from "@/render3d/transform";
import type { FillLimits } from "@/attributes/shape/fill/registry";
import type { Type, Values } from "@/components/factory/api";
import { commandsFor } from "@/components/factory/commands-for";
import { Types } from "@/components/factory/types";
import { lerpStageShader, resolveStageShader, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { defined, optional, optionalBoolean, optionalColor, optionalNumber } from "@/components/modules/three-entries";

// A layer's opacity is not drawn: the surface's own `opacity` is. A hint for a host only: `resolveFill3D` drops nothing.
const SURFACE_LIMITS: FillLimits = { opacity: false };

/** `Mesh3D`'s surface: a material, or the shorthand entries one is built from. */
export const state = {
    material: optional<Material3D | readonly Material3D[]>(),
    fill: Types.custom<Fill3D>("white", { lerp: lerpFill3D, ...SURFACE_LIMITS }),
    opacity: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    roughness: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    metalness: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    emission: optionalColor(),
    emissionStrength: optionalNumber({ min: 0, step: 0.1 }),
    normalMap: optional<Texture3D>(),
    roughnessMap: optional<Texture3D>(),
    metalnessMap: optional<Texture3D>(),
    aoMap: optional<Texture3D>(),
    alphaMap: optional<Texture3D>(),
    envMapIntensity: optionalNumber({ min: 0, step: 0.05 }),
    mirror: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    mirrorFade: optionalNumber({ min: 0, step: 0.1 }),
    layers: Types.custom<readonly MaterialLayer3D[] | undefined>(undefined, { lerp: lerpMaterialLayers3D, kind: "materialLayers3d" }),
    wireframe: optionalBoolean(),
    shading: optional<Shading3D>(),
    faces: optional<Faces3D>(),
    vertexColors: optionalBoolean(),
    blend: optional<Blend3D>(),
    unlit: Types.custom(false),
    toon: optionalBoolean(),
    transmission: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    transmissionDepth: optionalNumber({ min: 0, step: 0.05 }),
    ior: optionalNumber({ min: 1, max: 2.5, step: 0.01 }),
    tint: optionalColor(),
    clearcoat: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    clearcoatRoughness: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    sheen: optionalColor(),
    sheenRoughness: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    anisotropy: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    anisotropyRotation: optionalNumber({ step: 1 }),
    anisotropyMap: optional<Texture3D>(),
    iridescence: optionalNumber({ min: 0, max: 1, step: 0.01 }),
    iridescenceIOR: optionalNumber({ min: 1, max: 2.5, step: 0.01 }),
    iridescenceThicknessMin: optionalNumber({ min: 0, step: 10 }),
    iridescenceThicknessMax: optionalNumber({ min: 0, step: 10 }),
    iridescenceThicknessMap: optional<Texture3D>(),
    displacementMap: optional<Texture3D>(),
    displacementScale: optionalNumber({ step: 0.01 }),
    displacementBias: optionalNumber({ step: 0.01 }),
    surface: surfaceEntry(),
    /** How the flat `fill` is laid on under the scene's light, in place of a lit material: the theme's print, wash, hatching… A `material`, a `surface` and a picture stay as they are. */
    finish: Types.finish,
};

/** A WGSL surface, `fn surface(in: SurfaceIn) -> Surface` or `fn shade(in: SurfaceIn) -> vec4f`, unset until given; its uniforms tween. */
function surfaceEntry(): Type<StageShader3D | undefined, StageShaderResolved3D | undefined> {
    return Types.custom<StageShader3D | undefined, StageShaderResolved3D | undefined>(undefined, {
        resolve: (value) => (value ? resolveStageShader(value) : undefined),
        lerp: (from, to, t) => (from && to ? lerpStageShader(from, to, t) : t < 1 ? from : to),
        kind: "surface3d",
    });
}

const {
    roughness, metalness, opacity, emission, emissionStrength, envMapIntensity, transmission, transmissionDepth, ior, tint, clearcoat, clearcoatRoughness,
    sheen, sheenRoughness, anisotropy, anisotropyRotation, iridescence, iridescenceIOR, iridescenceThicknessMin, iridescenceThicknessMax,
    displacementScale, displacementBias, mirror, mirrorFade, layers,
} = state;
const MATERIAL_ARGS = {
    roughness, metalness, opacity, emission, emissionStrength, envMapIntensity, transmission, transmissionDepth, ior, tint, clearcoat, clearcoatRoughness,
    sheen, sheenRoughness, anisotropy, anisotropyRotation, iridescence, iridescenceIOR, iridescenceThicknessMin, iridescenceThicknessMax,
    displacementScale, displacementBias, mirror, mirrorFade, layers,
};

/** `materialTo`: the surface's own numbers and colours, only those given. */
export const commands = commandsFor(state, {
    materialTo: {
        args: MATERIAL_ARGS,
        run: (timeline) => timeline.tween(defined<object>(timeline.args, Object.keys(MATERIAL_ARGS))),
    },
});

type MaterialState = Omit<Values<typeof state>, "finish"> & { readonly finish?: FinishResolved | null; readonly geometry?: Geometry3D };

const SHORTHAND_KEYS = [
    "opacity", "roughness", "metalness",
    "emission", "emissionStrength", "normalMap", "roughnessMap",
    "metalnessMap", "aoMap", "alphaMap", "envMapIntensity", "mirror", "mirrorFade", "layers", "wireframe",
    "shading", "faces", "vertexColors", "blend",
    "toon", "transmission", "transmissionDepth", "ior", "tint", "clearcoat", "clearcoatRoughness",
    "sheen", "sheenRoughness", "anisotropy", "anisotropyRotation", "anisotropyMap",
    "iridescence", "iridescenceIOR", "iridescenceThicknessMin", "iridescenceThicknessMax", "iridescenceThicknessMap",
    "displacementMap", "displacementScale", "displacementBias", "surface",
] as const;

/** The entries that are set, as a material shorthand. */
export function shorthand(s: MaterialState): MaterialShorthand3D {
    const out: Record<string, unknown> = {};
    if (s.material !== undefined) out.material = s.material;
    if (s.fill !== undefined) out.fill = s.fill;
    for (const key of SHORTHAND_KEYS) if (s[key] !== undefined) out[key] = s[key];
    if (s.unlit) out.unlit = true;
    return out as MaterialShorthand3D;
}

/** The passes a flat fill is drawn in under `finish`; `undefined` where something else decides the surface. */
function finished(s: MaterialState, geometry: Geometry3D | undefined): readonly Material3D[] | undefined {
    if (!s.finish || s.material !== undefined || s.surface !== undefined) return undefined;
    const flat = flatColor3D(s.fill);
    const fill = flat ? { color: flat } : resolveFill3D(s.fill);
    if (fill.map !== undefined) return undefined;
    const material: Record<string, unknown> = {};
    for (const key of ["opacity", "faces", "blend", "wireframe"] as const) if (s[key] !== undefined) material[key] = s[key];
    const plain = resolveMaterialShorthand3D(shorthand(flat ? { ...s, fill: flat } : s));
    const fallback = Array.isArray(plain) ? (plain as readonly Material3D[])[0] : plain as Material3D;
    return finishMaterial({ color: colorOps.resolve(fill.color ?? "white"), finish: s.finish, geometry, material, fallback });
}

/** `geometry` with this surface; nothing without one. */
export function mesh(s: MaterialState, geometry: Geometry3D | undefined): Graphics3D {
    const g3 = new Graphics3D();
    if (!geometry) return g3;
    const passes = finished(s, geometry);
    // Each pass is a mesh of its own: a list given to one mesh is a material per face group.
    // The outline stands outside the form: its shadow would fall on it.
    if (passes) passes.forEach((pass, i) => g3.mesh(geometry, pass, i > 0 ? { shadow: false } : undefined));
    else g3.mesh(geometry, resolveMaterialShorthand3D(shorthand(s)));
    return g3;
}

/** The one material instanced copies share: the first, when the shorthand resolves to several. */
export function single(s: MaterialState): Material3D {
    const resolved = finished(s, s.geometry) ?? resolveMaterialShorthand3D(shorthand(s));
    return (Array.isArray(resolved) ? resolved[0] : resolved) as Material3D;
}

const POINTS_KEYS = ["opacity", "alphaMap", "blend", "vertexColors"] as const;

/** A points material: the given one, or the fill's colour and map with what a point cloud reads. */
export function points(s: MaterialState): Material3D {
    if (s.material !== undefined) return (Array.isArray(s.material) ? s.material[0] : s.material) as Material3D;
    const material: Record<string, unknown> = { type: "points" };
    const fill = resolveFill3D(s.fill);
    if (fill.color !== undefined) material.color = fill.color;
    if (fill.map !== undefined) material.map = fill.map;
    for (const key of POINTS_KEYS) if (s[key] !== undefined) material[key] = s[key];
    return material as unknown as Material3D;
}
