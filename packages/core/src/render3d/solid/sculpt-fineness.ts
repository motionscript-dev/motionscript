import { num, placement, radii } from "./bounds";
import { sculptBoxes } from "./sculpt-bounds";
import type { SolidStepOptions } from "./steps";

type Fields = Readonly<Record<string, unknown>>;

/** Triangles the modeler aims for where nobody says how fine a sculpture is, and the lengths it takes, times a power of ten (`crates/model/src/sculpt/place.rs`). */
const AIM = 40_000;
const LADDER = [1, 1.5, 2, 3, 4, 6, 8];
/** Around a small form triangles are a quarter as long at least, and fewer than three of those across don't show it round. */
const RIGHT = 0.75;

/** @internal Forms of a sculpture that its triangles are too long for. */
export interface CoarseForms {
    /** How many there are, and the finest of them. */
    count: number;
    finest: { said: string; wide: number };
    /** How long its triangles are, and how wide the smallest form is that they still draw right. */
    length: number;
    right: number;
}

/** @internal Which forms of the sculpture in `f` get fewer than about three triangles across. `length` is how long its triangles are, if it is not as `f` or its size asks for. */
export function coarseForms(f: Fields, length = sculptLength(f)): CoarseForms | null {
    if (length === null) return null;
    const right = RIGHT * length;
    const thin = formsOf(f.edits, 1, "").filter((form) => form.wide > 0 && form.wide < right * 0.999);
    if (thin.length === 0) return null;
    return { count: thin.length, finest: thin.reduce((a, b) => (b.wide < a.wide ? b : a)), length, right };
}

/** @internal How long the triangles of a sculpture are where nothing makes them longer. Null where its numbers make no sense. */
export function sculptLength(f: Fields): number | null {
    if (typeof f.detail === "number") return f.detail;
    const box = sculptBoxes({ ...f, blend: 0, edits: added(f.edits) }).whole;
    if (!box) return null;
    const [x, y, z] = (["x", "y", "z"] as const).map((k) => box.max[k] - box.min[k]);
    const most = Math.sqrt((3.2 * (x * y + y * z + z * x)) / AIM);
    if (!(most > 0 && Number.isFinite(most))) return null;
    const ten = 10 ** Math.floor(Math.log10(most));
    return Number((LADDER.filter((l) => l * ten <= most * (1 + 1e-9)).pop()! * ten).toPrecision(2));
}

/** What adds a form where it is written. */
function added(edits: unknown): Fields[] {
    return ((Array.isArray(edits) ? edits : []) as Fields[])
        .filter((e) => (e.mode ?? "add") === "add" && e.onto === undefined)
        .flatMap((e) => (e.op === "group" ? [{ ...e, blend: 0, edits: added(e.edits) }] : FORMS[e.op as string] ? [{ ...e, blend: 0 }] : []));
}

/** How wide a form is where it is thickest, by its thinnest way through. */
const FORMS: Readonly<Record<string, (f: Fields) => number>> = {
    sphere: (f) => 2 * Math.min(...radii(f.radius)),
    capsule: (f) => 2 * Math.max(...radii(f.radius)),
    torus: (f) => 2 * num(f.thickness),
    box: (f) => Math.min(num(f.width), num(f.height), num(f.depth)),
    cylinder: (f) => Math.min(2 * Math.max(...radii(f.radius)), num(f.height)),
    lathe: () => Infinity,
    extrude: (f) => num(f.depth),
    tube: (f) => {
        const wide = radii(f.radius), high = f.thickness === undefined ? wide : radii(f.thickness), n = Math.max(wide.length, high.length);
        return 2 * Math.max(...Array.from({ length: n }, (_, i) => Math.min(wide[i % wide.length], high[i % high.length])));
    },
};

function formsOf(edits: unknown, scale: number, outer: string): { said: string; wide: number }[] {
    return ((Array.isArray(edits) ? edits : []) as Fields[]).flatMap((e, i) => {
        // One that says how fine it is has been thought of, and what is carved or kept is no form of its own.
        if (typeof e?.detail === "number" || (e?.mode ?? "add") !== "add") return [];
        const said = `${outer}edit ${i + 1}${typeof e.name === "string" ? ` \`${e.name}\`` : ""}`;
        const by = scale * least(e);
        if (e.op === "group") return formsOf(e.edits, by, `${said}: `);
        const wide = FORMS[e.op as string]?.(e);
        return wide === undefined || !Number.isFinite(wide) ? [] : [{ said, wide: wide * by }];
    });
}

/** The least it is scaled by any way. */
function least(e: Fields): number {
    if (e.scale === undefined) return 1;
    const m = placement({ scale: (e as SolidStepOptions).scale });
    return Math.min(Math.abs(m[0]), Math.abs(m[5]), Math.abs(m[10]));
}
