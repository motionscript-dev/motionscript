import { applyMatrix4, invert4, nearestStep3D, type MaskComparison, type SolidStepAt, type SubjectMask, type Vector3 } from "@motionscript/core";
import { dot, placeAt, seenIn, type PhotoView, type Triple } from "./photo-view";
import type { PictureSize3D } from "./camera";
import type { Stage3D, StagePicture3D } from "./stage";
import { round } from "./subject";

/** One thing to change about the model, in its own terms. */
export interface PartDifference3D {
    node: string;
    /** The named part of its material, where it has one there. */
    part?: string;
    /** The step of the solid, or the edit of the sculpture, that makes the surface there. */
    step?: SolidStepAt;
    /** `moved`: too much on one side and too little on the other, so it is in the wrong place. */
    kind: "extra" | "missing" | "moved";
    /** How far off the surface is, in the model's units, and as a share of the model's largest side. */
    distance: number;
    share: number;
    /** Where on the model, and the way its surface has to go to fit. Across the photo's view only: what lies straight ahead a photo cannot tell. */
    at: [number, number, number];
    by: [number, number, number];
    /** Where it shows, by its number in that photo's sheet. */
    photos: { photo: string; number: number; x: number; y: number }[];
    text: string;
}

/** One photo's part of the answer. Pictures are of the size the masks were compared at. */
export interface SeenDifferences {
    photo: string;
    size: PictureSize3D;
    view: PhotoView;
    /** The `parts` look. */
    parts: StagePicture3D;
    model: SubjectMask;
    wanted: SubjectMask;
    comparison: MaskComparison;
}

interface Item extends Omit<PartDifference3D, "photos" | "text" | "share"> {
    photo: PartDifference3D["photos"][number];
    centre: Triple;
    half: Triple;
}

/** What every photo says of the model, biggest first, the same change seen in several photos said once. */
export function partDifferences3D(stage: Stage3D, omit: readonly number[], seen: readonly SeenDifferences[], largest: number): PartDifference3D[] {
    const colours = stage.colours(omit);
    const items = seen.flatMap((one) => one.comparison.differences.flatMap((_, i) => itemOf(stage, colours, one, i) ?? []));
    const groups: Item[][] = [];
    for (const item of items.sort((a, b) => b.distance - a.distance)) {
        const same = groups.find(([first]) => nameOf(first) === nameOf(item) && dot(unit(first.by), unit(item.by)) > 0.5);
        if (same) same.push(item);
        else groups.push([item]);
    }
    return groups.map((group): PartDifference3D => {
        const [first] = group;
        const kind = group.some((item) => item.kind !== first.kind && item.distance > first.distance * 0.4) ? "moved" : first.kind;
        const { node, part, step, distance, at, by } = first;
        return { node, ...(part && { part }), ...(step && { step }), kind, distance, share: distance / largest, at, by, photos: group.map((item) => item.photo), text: describe(group, kind, seen.length > 1) };
    });
}

function itemOf(stage: Stage3D, colours: ReturnType<Stage3D["colours"]>, { photo, size, view, parts, model, wanted, comparison }: SeenDifferences, index: number): Item | null {
    const { x, y, kind, distance } = comparison.differences[index], scale = parts.width / size.width;
    const px = clamp(Math.round(x * scale), parts.width), py = clamp(Math.round(y * scale), parts.height);
    const [mx, my] = kind === "extra" ? [px, py] : nearestIn(model, px, py, distance * scale) ?? [px, py];
    const [tx, ty] = kind === "extra" ? nearestIn(wanted, px, py, distance * scale) ?? [px, py] : [px, py];
    const whose = colourNear(colours, parts, mx, my);
    const drawn = whose && stage.parts.find((part) => part.op === whose.op);
    if (!whose || !drawn) return null;

    const at = { x: (mx + 0.5) / scale, y: (my + 0.5) / scale };
    const geometry = stage.geometry(whose.op);
    const place = placeAt(view, at.x, at.y, depthNear(view, drawn.bounds, geometry, at, Math.max(size.width, size.height) * 0.04));
    const depth = seenIn(view, place)?.depth ?? 1, k = view.perUnit(depth) * scale;
    const by = [0, 1, 2].map((i) => (view.right[i] * (tx - mx) - view.up[i] * (ty - my)) / k) as [number, number, number];
    const box = drawn.bounds;
    const centre: Triple = box ? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2] : [place.x, place.y, place.z];
    let step: SolidStepAt | null = null;
    if (geometry?.solid) {
        // Of instances, the one it lies nearest to.
        const own = geometry.worlds.flatMap((world) => { const back = invert4(world); return back ? [applyMatrix4(back, place)] : []; });
        const near = own.sort((a, b) => Math.hypot(a.x, a.y, a.z) - Math.hypot(b.x, b.y, b.z))[0];
        step = near ? nearestStep3D(geometry.solid, near) : null;
        // A solid of one step is its node.
        if (step && step.step === undefined && step.edit === undefined && geometry.solid.op === step.op) step = null;
    }
    return {
        node: drawn.nodes[drawn.nodes.length - 1] ?? "the model", ...(whose.part && { part: whose.part }), ...(step && { step }), kind,
        distance: Math.hypot(...by), at: [place.x, place.y, place.z], by, photo: { photo, number: index + 1, x, y }, centre,
        half: box ? [(box.max.x - box.min.x) / 2, (box.max.y - box.min.y) / 2, (box.max.z - box.min.z) / 2] : [0, 0, 0],
    };
}

/** Whose colour is at a pixel: at an edge it is mixed with black, so the nearest pixel that has one unmixed. */
function colourNear(colours: ReturnType<Stage3D["colours"]>, { width, height, data }: StagePicture3D, x: number, y: number) {
    let found: (typeof colours)[number] | null = null, least = Infinity;
    for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++) {
        for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++) {
            const d = (u - x) ** 2 + (v - y) ** 2, from = (v * width + u) * 4;
            const colour = d < least && colours.find(({ color }) => color.every((c, k) => Math.abs(c - data[from + k]) <= 3));
            if (colour) [found, least] = [colour, d];
        }
    }
    return found;
}

/** How deep the model is where it shows at a pixel: its vertex nearest that pixel, or its middle where none is near. */
function depthNear(view: PhotoView, bounds: Stage3D["parts"][number]["bounds"], geometry: ReturnType<Stage3D["geometry"]>, at: { x: number; y: number }, reach: number): number {
    let best = reach, depth: number | null = null;
    const position = geometry?.position;
    if (geometry && position) {
        for (const world of geometry.worlds.slice(0, 200)) {
            for (let i = 0; i + 2 < position.length; i += 3) {
                const seen = seenIn(view, applyMatrix4(world, { x: position[i], y: position[i + 1], z: position[i + 2] }));
                const off = seen ? Math.hypot(seen.x - at.x, seen.y - at.y) : Infinity;
                if (off < best) { best = off; depth = seen!.depth; }
            }
        }
    }
    if (depth !== null) return depth;
    const middle: Vector3 = bounds ? { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2, z: (bounds.min.z + bounds.max.z) / 2 } : { x: 0, y: 0, z: 0 };
    return seenIn(view, middle)?.depth ?? 1;
}

const clamp = (v: number, size: number) => Math.min(size - 1, Math.max(0, v));
const unit = (v: Triple): Triple => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** The pixel of `mask` nearest to one that is `off` or so away from it. */
function nearestIn({ width, height, data }: SubjectMask, x: number, y: number, off: number): [number, number] | null {
    const reach = Math.ceil(off) + 2;
    let best: [number, number] | null = null, least = Infinity;
    for (let v = Math.max(0, y - reach); v <= Math.min(height - 1, y + reach); v++) {
        for (let u = Math.max(0, x - reach); u <= Math.min(width - 1, x + reach); u++) {
            const d = (u - x) ** 2 + (v - y) ** 2;
            if (data[v * width + u] && d < least) { least = d; best = [u, v]; }
        }
    }
    return best;
}

/** `"kettle", step "spout"`, or `"cat", edit 3 "left ear" (sphere)`. */
function nameOf({ node, part, step }: Pick<PartDifference3D, "node" | "part" | "step">): string {
    const words = [`"${node}"`];
    if (step?.edit !== undefined) words.push(`${step.step && step.step !== node ? `"${step.step}", ` : ""}edit ${step.edit + 1}${step.name ? ` "${step.name}"` : ""} (${step.op})`);
    else if (step?.step) words.push(`step "${step.step}" (${step.op})`);
    else if (step) words.push(step.op);
    if (part) words.push(`part "${part}"`);
    return words.join(", ");
}

/** By axis: what it is called where it is less, and where it is more. */
const SIDES = [["left", "right"], ["bottom", "top"], ["back", "front"]] as const;
const TOO = [["too far left (-x)", "too far right (+x)"], ["too low", "too high"], ["too far back (-z)", "too far forward (+z)"]] as const;
const WAY = [["left (-x)", "right (+x)"], ["down", "up"], ["back (-z)", "forward (+z)"]] as const;

/** Axes `v` mostly goes along, the most first. */
const mainly = (v: Triple) => [0, 1, 2].filter((i) => Math.abs(v[i]) > 0.5 * Math.max(...v.map(Math.abs))).sort((a, b) => Math.abs(v[b]) - Math.abs(v[a]));

const listed = (words: readonly string[]) => (words.length < 3 ? words.join(" and ") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

function describe(group: readonly Item[], kind: PartDifference3D["kind"], several: boolean): string {
    const [first] = group, { by, at, centre, half, distance } = first;
    const seen = [...new Set(group.map((item) => item.photo.photo))].map((photo) => `at ${listed(group.filter((item) => item.photo.photo === photo).map((item) => String(item.photo.number)))}${several ? ` in "${photo}"` : ""}`);
    const out: Triple = [at[0] - centre[0], at[1] - centre[1], at[2] - centre[2]];
    const far = round(distance, distance < 0.1 ? 4 : 3), long = Math.max(...half);
    const ends = out.some((v, i) => half[i] === long && long > 0 && Math.abs(v) > 0.7 * long && Math.abs(by[i]) > 0.7 * distance);
    const off = listed(mainly(by).map((i) => TOO[i][by[i] > 0 ? 0 : 1]));
    let what: string;
    if (ends) what = `ends ${far} ${off}`;
    else if (kind === "moved") what = `sits ${far} ${off}`;
    else {
        const side = mainly([half[0] ? out[0] / half[0] : 0, half[1] ? out[1] / half[1] : 0, half[2] ? out[2] / half[2] : 0]).slice(0, 2).sort((a, b) => Number(b === 1) - Number(a === 1)).map((i) => SIDES[i][out[i] > 0 ? 1 : 0]).join(" ");
        const way = listed(mainly(by).map((i) => WAY[i][by[i] > 0 ? 1 : 0]));
        what = `${kind === "missing" ? `stops ${far} short` : `reaches ${far} too far`} at its ${side || "middle"}: take its surface ${way} there`;
    }
    return `${nameOf(first)} ${what} (seen ${listed(seen)}).`;
}
