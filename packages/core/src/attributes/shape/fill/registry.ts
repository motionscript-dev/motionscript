import type { AssetScope } from "@/assets/scope";
import { FillProp, FillResolved, FillSpace, FillType } from "./union";
import { Fill, resolveChainFill } from "./chain";
import { canCoerce, coercePair } from "./coerce";
import type { AttributeOps } from "@/attributes/shared/operators";

import { colorFill } from "./implementations/color";
import { linearGradientFill } from "./implementations/linear-gradient";
import { radialGradientFill } from "./implementations/radial-gradient";
import { conicGradientFill } from "./implementations/conic-gradient";
import { noiseFill } from "./implementations/noise";
import { fractalNoiseFill } from "./implementations/fractal-noise";
import { stripeFill } from "./implementations/stripe";
import { dotGridFill } from "./implementations/dot-grid";
import { gridFill } from "./implementations/grid";
import { shaderFill } from "./implementations/shader";
import { imageFill } from "./implementations/image";
import { videoFill } from "./implementations/video";
import { canvas3DFill } from "./implementations/canvas3d";
// The one value import from `render3d` into the fill layer (bare-scene coercion in `resolveFill`); acyclic since `render3d` imports `Color` back type-only.
import { Scene3D } from "@/render3d/scene3d";

type FillResult<T extends FillResolved> = Omit<Omit<T, "type">, "blend">;

export interface FillData<T extends FillResolved> {
    resolve(prop: any): T;
    equals(a: T, b: T): boolean;
    lerp(from: FillResult<T>, to: FillResult<T>, t: number): FillResult<T>;
    declare?(fill: T, assets: AssetScope): void;
}

const FILLS = new Map<string, FillData<FillResolved>>([
    ["solid", colorFill as FillData<FillResolved>],
    ["linear-gradient", linearGradientFill as FillData<FillResolved>],
    ["radial-gradient", radialGradientFill as FillData<FillResolved>],
    ["conic-gradient", conicGradientFill as FillData<FillResolved>],
    ["noise", noiseFill as FillData<FillResolved>],
    ["fractalNoise", fractalNoiseFill as FillData<FillResolved>],
    ["stripe", stripeFill as FillData<FillResolved>],
    ["dotGrid", dotGridFill as FillData<FillResolved>],
    ["grid", gridFill as FillData<FillResolved>],
    ["shader", shaderFill as FillData<FillResolved>],
    ["image", imageFill as FillData<FillResolved>],
    ["video", videoFill as FillData<FillResolved>],
    ["canvas3D", canvas3DFill as FillData<FillResolved>],
]);

function get(name: string): FillData<FillResolved> {
    const data = FILLS.get(name);
    if (!data) throw new Error(`Fill "${name}" is not registered`);
    return data;
}

export function resolveFill(prop: FillProp): FillResolved {
    if (typeof prop === "string") return resolveFill({ type: "solid", color: prop });
    // A bare built scene is shorthand for a 3D fill, the same way a bare CSS
    // string is shorthand for a solid one.
    if (prop instanceof Scene3D) return resolveFill({ type: "canvas3D", scene: prop });
    const resolved = get(prop.type).resolve(prop);
    // `space` is a cross-cutting rendering directive (like `blend`); carry it
    // through generically so each fill `resolve()` doesn't have to know about it.
    const space = (prop as { space?: FillSpace }).space;
    return space !== undefined ? { ...resolved, space } : resolved;
}

/** What an empty media slot paints: an image fill naming no source, which the renderer draws as the transparency checkerboard. Both media nodes use it so they draw the same placeholder. Resolved once and shared: it has no props, and the per-fill state keyed by identity (`paintSlot`, `preflighted`) is scoped to one node's `applyFills`, where this appears once. Declared here because resolving needs {@link resolveFill}, which sits on this side of the dependency. */
export const UNSET_MEDIA_FILL: FillResolved = resolveFill({
    type: "image",
    src: "",
} as FillProp);

/** True when `a` and `b` can be interpolated into one fill by {@link lerpFill}: same type and `blend`, or a color/gradient pair {@link canCoerce} can promote. Other pairs (color↔image, image↔video, differing blends) have no single-type in-between; {@link fillOps}'s `lerp` cross-fades them as two stacked layers. */
export function canLerpFill(a: FillResolved, b: FillResolved): boolean {
    if (a.type === b.type) return a.blend === b.blend;
    return canCoerce(a, b);
}

export function lerpFill(a: FillResolved, b: FillResolved, t: number): FillResolved {
    const clamped = Math.min(1, Math.max(0, t));

    // Cross-type tween (color↔gradient, or differing gradients): promote both to a common type, then lerp; blend cannot interpolate, so it snaps with the coerced shape.
    if (a.type !== b.type) {
        if (!canCoerce(a, b)) {
            throw new Error(`No registered lerp for fills of type "${a.type}" and "${b.type}"`);
        }
        const [ca, cb] = coercePair(a, b);
        return { ...ca, ...get(ca.type).lerp(ca, cb, clamped) };
    }

    if (a.blend !== b.blend) {
        throw new Error(`No registered lerp for fills of type "${a.type}" and "${b.type}"`);
    }
    return { ...a, ...get(a.type).lerp(a, b, clamped) };
}

function scaleOpacity(fill: FillResolved, factor: number): FillResolved {
    return { ...fill, opacity: (fill.opacity ?? 1) * Math.max(0, factor) };
}

export function declareFill(fill: FillResolved, assets: AssetScope): void {
    FILLS.get(fill.type)?.declare?.(fill, assets);
}

/** What a fill entry draws (`Types.fill`'s options). Absent means drawn. */
export interface FillLimits {
    /** The layer types it draws. */
    readonly types?: readonly FillType[];
    /** `false`: a layer's `blend` is not drawn. */
    readonly blend?: boolean;
    /** `false`: a layer's `opacity` is not drawn. */
    readonly opacity?: boolean;
}

/** `fill` as a node with `limits` draws it: layers of another type dropped, `blend` and `opacity` taken off where it draws neither. */
export function limitFill(fill: FillResolved[], limits: FillLimits): FillResolved[] {
    const { types, blend, opacity } = limits;
    if (types === undefined && blend !== false && opacity !== false) return fill;
    const out: FillResolved[] = [];
    for (const layer of fill) {
        if (types !== undefined && !types.includes(layer.type)) continue;
        if ((blend === false && layer.blend !== undefined) || (opacity === false && layer.opacity !== undefined)) {
            const next = { ...layer };
            if (blend === false) delete next.blend;
            if (opacity === false) delete next.opacity;
            out.push(next);
        } else {
            out.push(layer);
        }
    }
    return out;
}

export const fillOps: AttributeOps<Fill, FillResolved[]> = {
    resolve: (prop) => resolveChainFill(prop).map(resolveFill),
    lerp: (from, to, t) => {
        if (from === to) return from;
        if (!from.length && !to.length) return [];
        const clamped = Math.min(1, Math.max(0, t));
        const maxLength = Math.max(from.length, to.length);
        const result: FillResolved[] = [];
        for (let i = 0; i < maxLength; i++) {
            const f = from[i];
            const tf = to[i];
            if (f && tf) {
                // Interpolate in place when the fills share an interpolatable shape; otherwise cross-fade, painting the outgoing fill fading out beneath the incoming one. Dropped endpoints are omitted so a static one-fill array stays a single layer.
                if (canLerpFill(f, tf)) {
                    result.push(lerpFill(f, tf, clamped));
                } else {
                    if (clamped < 1) result.push(scaleOpacity(f, 1 - clamped));
                    if (clamped > 0) result.push(scaleOpacity(tf, clamped));
                }
            } else if (f) {
                if (clamped < 1) result.push(lerpFill(f, { ...f, opacity: 0 }, clamped));
            } else if (tf) {
                result.push(lerpFill({ ...tf, opacity: 0 }, tf, clamped));
            }
        }
        return result;
    },
};
