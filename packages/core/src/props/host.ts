import { PropLayout } from "./layout";
import { PropSlot } from "./slot";

/** `owner` is what the prop is on, for a value whose start depends on the others: an unset one is drawn as they say. @internal */
export type TweenFn<T> = (from: T, to: T, t: number, owner?: unknown) => T;

/** The slots behind an object's `property`-declared fields plus the per-field metadata `set()` and `to()` route through. One object rather than three loose maps because every public field on the host (a `Node`) is published API. @internal */
export interface PropCells {
    /** Field → its live slot. Present for every registered prop. */
    slots: Map<string, PropSlot<any>>;
    /** The host class's prop indices; {@link list} holds its slots by them. */
    layout: PropLayout;
    /** Field → its slot, by {@link layout} index: what the prop accessors read. */
    list: (PropSlot<any> | undefined)[];
    /** How often any of them was written to or bound: at the same count, one that isn't bound holds what it did. */
    writes: number;
    /** Field → how it interpolates, for props a numeric lerp cannot cover. */
    tweens?: Map<string, TweenFn<any>>;
    /** Field → external prop value to internal slot value, for fields that need it. */
    mappers?: Map<string, (ext: any, prev?: any) => any>;
}

/** @internal */
export interface PropHost {
    /** See {@link PropCells}. Absent until the first prop is registered; cleared by `dispose()`. */
    __cells?: PropCells;
}

/** @internal */
export function getPropSlot(obj: PropHost, name: string): PropSlot<any> | undefined {
    return obj.__cells?.slots.get(name);
}

/** The host's slots, created on first use. @internal */
export function ensureCells(obj: PropHost): PropCells {
    // Every field from the start, so all cells share one shape and the prop accessors' reads of them stay monomorphic.
    return obj.__cells ??= { slots: new Map(), layout: PropLayout.of(Object.getPrototypeOf(obj) as object), list: [], writes: 0, tweens: undefined, mappers: undefined };
}
