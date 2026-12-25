import { applyMatrix4, invert4, nearestStep3D, type MaskComparison, type Matrix4, type SolidStepAt, type SubjectMask } from "@motionscript/core";
import type { PictureSize3D } from "./camera";
import { edgeOf, signedDistances, type DistanceField } from "./mask-geometry";
import { placeAt, seenIn, type PhotoView, type Triple } from "./photo-view";
import type { Stage3D, StagePicture3D } from "./stage";

/** One photo with the model drawn from its camera. Pictures and masks are of the size they were compared at. */
export interface SeenDifferences {
    photo: string;
    size: PictureSize3D;
    view: PhotoView;
    /** The `parts` look. */
    parts: StagePicture3D;
    model: SubjectMask;
    /** Where the subject is hidden it is the model's own, so that nothing differs there. */
    wanted: SubjectMask;
    hidden: SubjectMask | null;
    comparison: MaskComparison;
    /** How far off the camera may be, in degrees, where marks gave it; `null` of one given by hand. */
    trusted: number | null;
}

/** What of the model is at a place. */
export interface Owner {
    /** Of all owners, the same words for the same thing. */
    key: string;
    node: string;
    part?: string;
    step?: SolidStepAt;
    op: number;
    /** Which of the drawable's instances, or of the node's drawables, where there are several: the middle of it. */
    one?: Triple;
}

/** A place on the model's outline as a photo sees it. */
export interface OutlineSpot {
    seen: SeenDifferences;
    /** In the pictures compared. */
    x: number;
    y: number;
    place: Triple;
    /** Which way is off the model there. */
    out: [number, number];
    owner: Owner;
}

/** What a photo's pictures say of the model where it shows. */
export interface ModelReading {
    seen: SeenDifferences;
    /** Pictures' pixels in one of the photo's. */
    scale: number;
    wanted: DistanceField;
    model: DistanceField;
    spots: OutlineSpot[];
    /** Whose surface shows at a pixel, and where it is in the world. */
    at(x: number, y: number): { owner: Owner; place: Triple } | null;
}

const SPOTS = 500;
/** Side of the cells vertices are sorted into, in pixels. */
const CELL = 12;
type Colours = ReturnType<Stage3D["colours"]>;

export function readModel(stage: Stage3D, omit: readonly number[]): (seen: SeenDifferences) => ModelReading {
    const colours = stage.colours(omit);
    const geometries = new Map<number, ReturnType<Stage3D["geometry"]>>();
    const geometryOf = (op: number) => { if (!geometries.has(op)) geometries.set(op, stage.geometry(op)); return geometries.get(op)!; };
    const nameOf = (op: number) => stage.parts.find((part) => part.op === op)?.nodes.at(-1);
    const shown = stage.parts.filter((part) => !omit.includes(part.op));

    const ownerAt = (op: number, part: string | undefined, world: number, place: Triple): Owner => {
        const drawn = stage.parts.find((one) => one.op === op)!, geometry = geometryOf(op), node = nameOf(op) ?? "the model";
        const back = geometry?.solid ? invert4(geometry.worlds[world] ?? geometry.worlds[0]) : null;
        const names = colours.flatMap((colour) => (colour.op === op ? colour.part ?? [] : []));
        let step = back && geometry?.solid ? nearestStep3D(geometry.solid, applyMatrix4(back, { x: place[0], y: place[1], z: place[2] }), { name: part, names }) : null;
        // A solid of one step is its node.
        if (step && step.step === undefined && step.edit === undefined && geometry!.solid!.op === step.op) step = null;
        const several = (geometry?.worlds.length ?? 1) > 1, twins = shown.filter((one) => one.nodes.at(-1) === drawn.nodes.at(-1)).length > 1;
        const m = geometry?.worlds[world], box = drawn.bounds;
        const one: Triple | undefined = several && m ? [m[12], m[13], m[14]] : twins && box ? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2] : undefined;
        return { key: `${op} ${several ? world : ""} ${step?.step ?? ""} ${step?.edit ?? ""} ${step?.op ?? ""}`, node, op, ...(part && { part }), ...(step && { step }), ...(one && { one }) };
    };

    return (seen) => {
        const { view, size, parts, model, wanted, hidden } = seen, scale = parts.width / size.width;
        const depths = depthsOf(view, scale, parts, shown.map(({ op, bounds }) => ({ op, bounds, geometry: geometryOf(op) })));
        const at = (x: number, y: number) => {
            const whose = colourNear(colours, parts, x, y);
            if (!whose) return null;
            const { depth, world } = depths(whose.op, x, y), { x: px, y: py, z: pz } = placeAt(view, (x + 0.5) / scale, (y + 0.5) / scale, depth);
            const place: Triple = [px, py, pz];
            return { owner: ownerAt(whose.op, whose.part, world, place), place };
        };
        const field = signedDistances(model);
        const spots = edgeOf(model, SPOTS, hidden).flatMap(([x, y]): OutlineSpot[] => {
            const found = at(x, y);
            return found ? [{ seen, x, y, place: found.place, out: field.out(x, y), owner: found.owner }] : [];
        });
        return { seen, scale, wanted: signedDistances(wanted), model: field, spots, at };
    };
}

/** Whose colour is at a pixel: at an edge it is mixed with black, so the nearest pixel that has one unmixed. */
function colourNear(colours: Colours, { width, height, data }: StagePicture3D, x: number, y: number): Colours[number] | null {
    let found: Colours[number] | null = null, least = Infinity;
    for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++) {
        for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++) {
            const d = (u - x) ** 2 + (v - y) ** 2, from = (v * width + u) * 4;
            const colour = d < least && colours.find(({ color }) => color.every((c, k) => Math.abs(c - data[from + k]) <= 3));
            if (colour) [found, least] = [colour, d];
        }
    }
    return found;
}

interface Standing { op: number; bounds: Stage3D["parts"][number]["bounds"]; geometry: { worlds: readonly Matrix4[]; position: ArrayLike<number> | null } | null }

/** How deep a drawable is where it shows at a pixel, and which instance of it: by its vertex nearest that pixel, or its middle where none is near. */
function depthsOf(view: PhotoView, scale: number, { width, height }: PictureSize3D, all: readonly Standing[]): (op: number, x: number, y: number) => { depth: number; world: number } {
    const columns = Math.ceil(width / CELL) + 1, reach = Math.max(2, Math.ceil((Math.max(width, height) * 0.04) / CELL));
    const cells = new Map<number, Map<number, number[]>>();
    const sorted = (op: number) => {
        const known = cells.get(op);
        if (known) return known;
        const own = new Map<number, number[]>(), geometry = all.find((one) => one.op === op)?.geometry, position = geometry?.position;
        if (geometry && position) geometry.worlds.slice(0, 200).forEach((world, index) => {
            for (let i = 0; i + 2 < position.length; i += 3) {
                const seen = seenIn(view, applyMatrix4(world, { x: position[i], y: position[i + 1], z: position[i + 2] }));
                if (!seen) continue;
                const x = seen.x * scale, y = seen.y * scale;
                if (x < -CELL || y < -CELL || x > width + CELL || y > height + CELL) continue;
                const cell = Math.floor(y / CELL) * columns + Math.floor(x / CELL), list = own.get(cell);
                if (list) list.push(x, y, seen.depth, index); else own.set(cell, [x, y, seen.depth, index]);
            }
        });
        cells.set(op, own);
        return own;
    };
    return (op, x, y) => {
        const own = sorted(op), cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
        let least = Infinity, found: { depth: number; world: number } | null = null;
        for (let ring = 0; ring <= reach && (ring - 1) * CELL < least; ring++) {
            for (let v = cy - ring; v <= cy + ring; v++) for (let u = cx - ring; u <= cx + ring; u += Math.abs(v - cy) === ring ? 1 : Math.max(1, 2 * ring)) {
                const list = own.get(v * columns + u) ?? [];
                for (let i = 0; i < list.length; i += 4) {
                    const off = Math.hypot(list[i] - x, list[i + 1] - y);
                    if (off < least) { least = off; found = { depth: list[i + 2], world: list[i + 3] }; }
                }
            }
        }
        if (found) return found;
        const box = all.find((one) => one.op === op)?.bounds;
        const middle = box ? { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 } : { x: 0, y: 0, z: 0 };
        return { depth: seenIn(view, middle)?.depth ?? 1, world: 0 };
    };
}
