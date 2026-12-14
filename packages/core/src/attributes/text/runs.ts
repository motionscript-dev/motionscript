/** `Text` runs in between: one list of styled stretches blended into another, field by field, over the node's own style. */
import { fillOps } from "@/attributes/shape/fill/registry";
import type { FillResolved } from "@/attributes/shape/fill/union";
import { strokeOps, type StrokeResolved } from "@/attributes/shape/stroke/stroke";
import { shadowOps, type ShadowResolved } from "@/attributes/shape/shadow/shadow";
import { lerpNumber } from "@/tween/lerp";
import type { ResolvedTextRun } from "./types";

/** A run's style, without its offsets. */
export type RunStyle = Omit<ResolvedTextRun, "start" | "end">;

const FIELDS = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "textDecoration", "fill", "stroke", "shadow"] as const;
type Field = (typeof FIELDS)[number];

/** What a piece shows where no run sets a field, as the layout reads the node. */
export type RunBase = Partial<RunStyle>;

/** The style the runs set over `[start, end)`, the later winning field by field, as the layout reads them. */
function styleOver(runs: readonly ResolvedTextRun[], start: number, end: number): RunStyle {
    const out: Record<string, unknown> = {};
    for (const run of runs) {
        if (start < run.start || end > run.end) continue;
        for (const k of FIELDS) if (run[k] !== undefined) out[k] = run[k];
    }
    return out as RunStyle;
}

/** A shadow lying flat under its letters, unseen: where one a side lacks grows from. */
const flat = (sh: ShadowResolved): ShadowResolved => ({ ...sh, blur: 0, offset: { x: 0, y: 0 }, fill: sh.fill.map((f) => ({ ...f, opacity: 0 }) as FillResolved) });

function mixShadows(a: readonly ShadowResolved[], b: readonly ShadowResolved[], t: number): ShadowResolved[] {
    const n = Math.max(a.length, b.length);
    return shadowOps.lerp(
        Array.from({ length: n }, (_, i) => a[i] ?? flat(b[i])),
        Array.from({ length: n }, (_, i) => b[i] ?? flat(a[i])),
        t,
    );
}

function mixField(k: Field, a: unknown, b: unknown, t: number): unknown {
    if (k === "fill") return fillOps.lerp((a ?? []) as FillResolved[], (b ?? []) as FillResolved[], t);
    if (k === "shadow") return mixShadows((a ?? []) as ShadowResolved[], (b ?? []) as ShadowResolved[], t);
    if (k === "stroke") return strokeOps.lerp((a ?? []) as StrokeResolved[], (b ?? []) as StrokeResolved[], t);
    if (typeof a === "number" && typeof b === "number") return lerpNumber(a, b, t);
    return t < 0.5 ? a : b;
}

/**
 * `t` of the way from runs `from` to runs `to`: cut at every boundary of either, each piece blending the
 * style each list gives it, a field one side leaves unset blending from `base`. Ends on `to` exactly, so
 * what follows reads the runs as written.
 */
export function mixRuns(from: readonly ResolvedTextRun[], to: readonly ResolvedTextRun[], base: RunBase, t: number): ResolvedTextRun[] {
    if (t <= 0) return from.slice();
    if (t >= 1) return to.slice();
    const cuts = [...new Set([...from, ...to].flatMap((r) => [r.start, r.end]))].sort((a, b) => a - b);
    const out: ResolvedTextRun[] = [];
    for (let i = 0; i < cuts.length - 1; i++) {
        const [start, end] = [cuts[i], cuts[i + 1]];
        if (end <= start) continue;
        const f = styleOver(from, start, end);
        const g = styleOver(to, start, end);
        const run: Record<string, unknown> = { start, end };
        let any = false;
        for (const k of FIELDS) {
            if (f[k] === undefined && g[k] === undefined) continue;
            const value = mixField(k, f[k] ?? base[k], g[k] ?? base[k], t);
            if (value === undefined) continue;
            run[k] = value;
            any = true;
        }
        if (any) out.push(run as unknown as ResolvedTextRun);
    }
    return out;
}
