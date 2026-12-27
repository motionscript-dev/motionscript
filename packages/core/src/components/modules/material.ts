import { colorOps } from "@/attributes/shape/fill/lerp";
import type { FinishResolved } from "@/attributes/shape/finish/finish";
import { finishMaterial } from "@/render3d/finish3d";
import { flatColor3D, lerpFill3D, resolveFill3D, type Fill3D } from "@/render3d/fill3d";
import type { Geometry3D } from "@/render3d/geometry";
import { BASIC_KEYS, Graphics3D, resolveMaterialShorthand3D, type MaterialParts3D, type MaterialShorthand3D } from "@/render3d/graphics3d";
import type { LitMaterial3D, Material3D } from "@/render3d/material";
import { changeMaterial3D, isLitMaterial3D, lerpBasic3D, lerpMaterial3D, lerpParts3D, partMaterial3D } from "@/render3d/material-lit";
import { GROUP_NAMES, materialProperties, BESIDE_FILL, MOVED_FROM_MESH, NOT_IN_A_CHANGE, OWN_FIELDS, type MaterialGroup } from "@/render3d/material-table";
import type { FillLimits } from "@/attributes/shape/fill/registry";
import type { Type, Values } from "@/components/factory/api";
import { commandsFor } from "@/components/factory/commands-for";
import { Types } from "@/components/factory/types";
import { lerpStageShader, resolveStageShader, type StageShader3D, type StageShaderResolved3D } from "@/components/modules/shader3d";
import { defined, optionalColor, optionalNumber } from "@/components/modules/three-entries";

const SHORTHAND_KEYS = [...BASIC_KEYS, "material", "surface"] as const;

// A layer's opacity is not drawn: the surface's own `opacity` is. A hint for a host only: `resolveFill3D` drops nothing.
const SURFACE_LIMITS: FillLimits = { opacity: false };

/** `Mesh3D`'s surface: the six everyday values, and everything else in `material`. */
export const state = {
    fill: Types.custom<Fill3D>("white", { lerp: lerpFill3D, ...SURFACE_LIMITS }),
    opacity: optionalNumber({ min: 0, max: 1, step: 0.01, lerp: lerpBasic3D("opacity") }),
    roughness: optionalNumber({ min: 0, max: 1, step: 0.01, lerp: lerpBasic3D("roughness") }),
    metalness: optionalNumber({ min: 0, max: 1, step: 0.01, lerp: lerpBasic3D("metalness") }),
    emission: optionalColor(lerpBasic3D("emission")),
    emissionStrength: optionalNumber({ min: 0, step: 0.1, lerp: lerpBasic3D("emissionStrength") }),
    material: Types.custom<Material3D | undefined>(undefined, { lerp: (from, to, t, mesh) => lerpMaterial3D(from, to, t, mesh ? defined(mesh, BASIC_KEYS) : undefined), kind: "material3d", properties: materialProperties(), fields: BESIDE_FILL }),
    parts: Types.custom<MaterialParts3D | undefined>(undefined, { lerp: (from, to, t, mesh) => lerpParts3D(from, to, t, mesh ? meshMaterial(mesh) : undefined), kind: "materialParts3d" }),
    surface: surfaceEntry(),
    /** How the flat `fill` is laid on under the scene's light, in place of a lit material: the theme's print, wash, hatching… A `material`, a `surface` and a picture stay as they are. */
    finish: Types.finish,
};

function meshMaterial(mesh: object): Material3D {
    return resolveMaterialShorthand3D(defined<MaterialShorthand3D>(mesh, SHORTHAND_KEYS));
}

/** What a component with this `state` had before engine 2, and what a `to` can't change of its `material`: put it in the spec's `removed`. */
export const removed = { ...MOVED_FROM_MESH, ...NOT_IN_A_CHANGE };

/** A WGSL surface, `fn surface(in: SurfaceIn) -> Surface` or `fn shade(in: SurfaceIn) -> vec4f`, unset until given; its uniforms tween. */
function surfaceEntry(): Type<StageShader3D | undefined, StageShaderResolved3D | undefined> {
    return Types.custom<StageShader3D | undefined, StageShaderResolved3D | undefined>(undefined, {
        resolve: (value) => (value ? resolveStageShader(value) : undefined),
        lerp: (from, to, t) => (from && to ? lerpStageShader(from, to, t) : t < 1 ? from : to),
        kind: "surface3d",
    });
}

type Groups = { [K in MaterialGroup]: Type<LitMaterial3D[K]> };

const { roughness, metalness, opacity, emission, emissionStrength } = state;
const OPTION_ARGS = {
    ...Object.fromEntries(GROUP_NAMES.map((name) => [name, Types.custom<unknown>(undefined, { kind: "object", properties: materialProperties()[name].properties })])) as Groups,
    fillSpan: Types.custom<LitMaterial3D["fillSpan"]>(undefined, materialProperties().fillSpan),
    layers: Types.custom<LitMaterial3D["layers"]>(undefined, { kind: "materialLayers3d" }),
    ior: optionalNumber(OWN_FIELDS.ior as { min: number }),
    environment: optionalNumber(OWN_FIELDS.environment as { min: number }),
};
const MATERIAL_ARGS = {
    fill: Types.custom<Fill3D | undefined>(undefined, { kind: "fills", ...SURFACE_LIMITS }),
    roughness, metalness, opacity, emission, emissionStrength,
    ...OPTION_ARGS,
    /** Which of the mesh's named parts changes; unset is the mesh itself. */
    part: Types.custom<string | undefined>(undefined, { kind: "string" }),
};
const OPTION_NAMES = Object.keys(OPTION_ARGS);

/** `materialTo`: only what is given changes, inside a group too, on the mesh or on one named part of it. */
export const commands = commandsFor(state, {
    materialTo: {
        args: MATERIAL_ARGS,
        run: (timeline, s: MaterialState) => {
            const { part, ...args } = timeline.args;
            const basics = defined<LitMaterial3D>(args, BASIC_KEYS);
            const options = defined<LitMaterial3D>(args, OPTION_NAMES);
            if (part) {
                const from = { ...s.parts, [part]: beneath(s, part, { ...basics, ...options }) };
                const to = { ...from, [part]: changeMaterial3D(from[part] as LitMaterial3D, { ...basics, ...options }) };
                const mesh = whole(s);
                return timeline.animate((t) => ({ parts: lerpParts3D(from, to, t, mesh) }));
            }
            const own = s.material as LitMaterial3D | undefined;
            const flat: Record<string, unknown> = {};
            // What `material` states wins over the mesh's, so that is where it changes.
            for (const [key, value] of Object.entries(basics)) {
                if (own?.[key as keyof LitMaterial3D] !== undefined) (options as Record<string, unknown>)[key] = value;
                else flat[key] = value;
            }
            const changed = Object.keys(options).length > 0 ? { material: changeMaterial3D(own, options) } : {};
            return timeline.tween({ ...flat, ...changed } as object);
        },
    },
});

/** What `part` is made of now, with each value `changes` names filled in from the mesh, so that a change inside a group starts from the mesh's. */
function beneath(s: MaterialState, part: string, changes: LitMaterial3D): Material3D {
    const own = s.parts?.[part] ?? {};
    if (own.type !== undefined) return own;
    const mesh = whole(s) as LitMaterial3D;
    const out: Record<string, unknown> = { ...own };
    for (const key of Object.keys(changes)) out[key] ??= mesh[key as keyof LitMaterial3D];
    return out as LitMaterial3D;
}

type MaterialState = Omit<Values<typeof state>, "finish"> & { readonly finish?: FinishResolved | null };

/** The entries that are set, as a material shorthand. */
export function shorthand(s: MaterialState): MaterialShorthand3D {
    return defined<MaterialShorthand3D>(s, SHORTHAND_KEYS);
}

/** What of a `material` says how a surface is drawn and not what it is made of: a finish keeps it. */
const UNDER_A_FINISH: ReadonlySet<string> = new Set(["faces", "blend", "wireframe", "vertexColors", "fillSpan"]);

type Coloured = Pick<MaterialState, "fill" | "opacity" | "material" | "surface">;

/** The passes a flat fill is drawn in under `finish`; `undefined` where something else decides the surface. */
function finished(s: Coloured, finish: FinishResolved | null | undefined, geometry: Geometry3D | undefined): readonly Material3D[] | undefined {
    if (!finish || s.surface !== undefined) return undefined;
    const own = (s.material ?? {}) as Readonly<Record<string, unknown>>;
    for (const key in own) if (own[key] !== undefined && !UNDER_A_FINISH.has(key)) return undefined;
    const flat = flatColor3D(s.fill);
    const fill = flat ? { color: flat } : resolveFill3D(s.fill);
    if (fill.map !== undefined) return undefined;
    const material = { ...own, ...(s.opacity !== undefined && { opacity: s.opacity }) };
    return finishMaterial({ color: colorOps.resolve(fill.color ?? "white"), finish, geometry, material, fallback: meshMaterial(flat ? { ...s, fill: flat } : s) });
}

/** The named parts of a mesh in a finish: one that only has a colour of its own is laid on in it too, any other is what it says. */
function finishedParts(s: MaterialState, geometry: Geometry3D): MaterialParts3D | undefined {
    if (!s.parts) return undefined;
    const mesh = whole(s);
    return Object.fromEntries(Object.entries(s.parts).map(([name, part]) => {
        const { fill = s.fill, opacity = s.opacity, ...rest } = part as LitMaterial3D;
        const passes = rest.type === undefined ? finished({ fill, opacity, material: rest } as Coloured, s.finish, geometry) : undefined;
        return [name, passes?.[0] ?? partMaterial3D(mesh, part)];
    }));
}

/** What a mesh of `geometry` is made of: its material and its parts', in the finish when it has one, and the outline that goes round it. */
export function laid(s: MaterialState, geometry: Geometry3D): { readonly material: Material3D; readonly parts?: MaterialParts3D; readonly outline?: Material3D } {
    const passes = finished(s, s.finish, geometry);
    return passes ? { material: passes[0], parts: finishedParts(s, geometry), outline: passes[1] } : { material: whole(s), parts: s.parts };
}

/** `geometry` with this surface; nothing without one. */
export function mesh(s: MaterialState, geometry: Geometry3D | undefined): Graphics3D {
    const g3 = new Graphics3D();
    if (!geometry) return g3;
    const { material, parts, outline } = laid(s, geometry);
    g3.mesh(geometry, material, undefined, parts);
    // It stands outside the form: its shadow would fall on it.
    if (outline) g3.mesh(geometry, outline, { shadow: false });
    return g3;
}

/** The mesh's own material, without its parts' and its finish. */
export function whole(s: MaterialState): Material3D {
    return meshMaterial(s);
}

/** What `whole` was called in engine 1, when a mesh could have several. */
export function single(_s: unknown): never {
    throw new TypeError("Material has no \"single\" any more: write `Material.whole(s)`.");
}

/** A points material: the given one, or the fill's colour and picture with what a point cloud reads. */
export function points(s: MaterialState): Material3D {
    if (s.material !== undefined && !isLitMaterial3D(s.material)) return s.material;
    const material: Record<string, unknown> = { type: "points" };
    const fill = resolveFill3D(s.fill);
    if (fill.color !== undefined) material.color = fill.color;
    if (fill.map !== undefined) material.map = fill.map;
    if (s.opacity !== undefined) material.opacity = s.opacity;
    if (s.material?.blend !== undefined) material.blend = s.material.blend;
    if (s.material?.vertexColors !== undefined) material.vertexColors = s.material.vertexColors;
    return material as unknown as Material3D;
}
