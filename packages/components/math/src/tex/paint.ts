import { finishFill, themeColor, type Fill, type FillResolved, type FinishResolved, type Graphics2D } from "@motionscript/sdk";

/** What a highlighted part is drawn in: the theme's `accent`. */
export const ACCENT_COLOR = themeColor("accent", "#facc15");

/** `shape` painted with `fill`, its flat colours laid on in the node's `finish`. */
export function filled(shape: Graphics2D, fill: Fill, finish: FinishResolved | null | undefined): Graphics2D {
    return shape.fill(finish ? (finishFill(fill as FillResolved[], finish, shape.ops()) as FillResolved[]) : fill);
}

/** `record` without `keys`: the paints a node has no use for. */
export function omit<T extends object, const K extends keyof T>(record: T, ...keys: K[]): Omit<T, K> {
    const out = { ...record };
    for (const key of keys) delete out[key];
    return out;
}
