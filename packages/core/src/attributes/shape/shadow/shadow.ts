import { fillOps } from '../fill/registry';
import { FillResolved } from '../fill/union';
import { Fill } from '../fill/chain';
import { Vector2, lerpVector2 } from '@/attributes/layout/vector2';
import type { AttributeOps } from '@/attributes/shared/operators';
import { lerpList } from '@/attributes/shared/lerp-list';

export interface ShadowProp {
    blur?: number;
    /** Offset of the shadow from the shape, in px. Defaults to `{ x: 0, y: 0 }`. */
    offset?: Vector2;
    /** Any loose fill: a CSS color string, fill prop object, resolved fill, or {@link FillChain}/array of layers. */
    fill?: Fill;
    /** When true, the shadow is cast inward (inset) instead of as a drop shadow. Defaults to false. */
    inner?: boolean;
    /** Grows (positive) or shrinks (negative) the silhouette before offset and blur, like CSS `box-shadow` spread. Only honoured for ellipses and rectangles, whose geometry resizes cleanly. Defaults to 0. */
    spread?: number;
}
/** Fully resolved shadow: all fields normalised, defaults applied. */
export interface ShadowResolved {
    blur: number;
    offset?: Vector2;
    fill: FillResolved[];
    /** When true, the shadow is cast inward (inset) instead of as a drop shadow. */
    inner: boolean;
    /** Silhouette grow (positive) / shrink (negative) before blur, in px. Only ellipses and rects honour it. */
    spread: number;
}

/** Accepted shapes for a node's `shadow`: a loose {@link ShadowProp}, an array of them (stacked), or already-resolved values, which pass through `resolveShadow` idempotently so a read-back `shadow` can be assigned straight back. */
export type Shadow =
    | ShadowProp
    | ShadowResolved
    | (ShadowProp | ShadowResolved)[];

export function resolveShadow(prop: ShadowProp, previous?: ShadowResolved): ShadowResolved {
    return {
        blur: prop.blur ?? previous?.blur ?? 0,
        offset: prop.offset ?? previous?.offset,
        fill: prop.fill != null ? fillOps.resolve(prop.fill) : (previous?.fill ?? fillOps.resolve('transparent')),
        inner: prop.inner ?? previous?.inner ?? false,
        spread: prop.spread ?? previous?.spread ?? 0,
    };
}

function lerpShadow(from: ShadowResolved, to: ShadowResolved, t: number): ShadowResolved {
    return {
        blur: Math.max(0, from.blur + (to.blur - from.blur) * t),
        offset: lerpVector2(from.offset ?? { x: 0, y: 0 }, to.offset ?? { x: 0, y: 0 }, t),
        fill: fillOps.lerp(from.fill, to.fill, t),
        // inner/outer is a discrete kind — keep the start's until the tween completes.
        inner: t < 1 ? from.inner : to.inner,
        spread: from.spread + (to.spread - from.spread) * t,
    };
}

/** What a shadow one side lacks fades from or to, as CSS pads a shorter `box-shadow` list: flat under its shape, unseen. */
const vanished = (sh: ShadowResolved): ShadowResolved => ({
    ...sh,
    blur: 0,
    offset: { x: 0, y: 0 },
    spread: 0,
    fill: sh.fill.map((f) => ({ ...f, opacity: 0 })),
});

export const shadowOps: AttributeOps<Shadow, ShadowResolved[]> = {
    resolve: (prop, previous) => {
        if (prop == null) return [];
        const arr = Array.isArray(prop) ? prop : [prop];
        return arr.map((p, i) => resolveShadow(p as ShadowProp, previous?.[i]));
    },
    lerp: (from, to, t) => (from === to ? from : lerpList(from, to, t, lerpShadow, vanished)),
};
