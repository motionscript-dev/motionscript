import type { CameraData3D } from "@motionscript/core";
import type { PhotoForm3D, PhotoFormOptions3D } from "../stage3d/form";
import { comparedSize, maskAt, type StagePhoto3D } from "../stage3d/compare";
import { linesOfMask, type Outline3D } from "../stage3d/cut-out";
import { Stage3DError } from "../stage3d/error";
import { hiddenAt } from "../stage3d/mask-geometry";
import { viewOf } from "../stage3d/photo-view";
import { composeSheet, resizePicture } from "../stage3d/sheet";
import type { StagePicture3D } from "../stage3d/stage";
import type { Spot } from "./bundle";
import { squareness } from "./fit";
import { formOf, sideOf, unitOf, type FormPhoto } from "./form";
import { formGlb, meshOfGlb } from "./glb";
import { placeOf } from "./hull";
import { angleBetween, resized, type Lens } from "./lens";
import { normalsOf, type Mesh } from "./mesh";
import { modelOf } from "./model";
import { tightened } from "./outline";
import type { Plane } from "./plane";
import { drawnForm, type Source } from "./sheet";
import { sightOf } from "./raster";
import { boundsOf } from "./volume";

/** A photo's longer side at the most: beyond, it takes longer and tells no more. */
const LONGEST = 3200;
/** How near its middle a photo must face a spot to show it, as a cosine. */
const SHOWS = 0.2;
const CELL = { width: 494, height: 640 };
/** What is told on the way, and about how much of the whole is done then. */
const STEPS: Record<string, [string, number]> = {
    "start moved": ["the start form moved to the photos", 0.05], coarse: ["the body", 0.08], half: ["the surface, at half the photos' size", 0.2], "half done": ["the surface with its larger relief", 0.42],
    full: ["the surface, at the photos' full size", 0.58], relief: ["the relief", 0.72], "fine relief": ["the fine relief", 0.93], detail: ["the finer part", 0.96],
};

interface Given { photo: FormPhoto; name: string; source: StagePhoto3D; /** Where its outline was tightened and then left open. */ open: Uint8Array | null; scale: number }

export async function formPhotos({ photos, marks = [], start, detail, body = false, triangles = 150_000, scale = 1, onStep }: PhotoFormOptions3D): Promise<PhotoForm3D> {
    if (photos.length < 2) throw new Stage3DError(photos.length ? "There is only one photo." : "There is no photo.", "INVALID_OPTION", "Give two to six, best 15 to 30 degrees apart, each with its camera and outline.");
    const from = start && meshOfGlb(start), given = photos.map(taken);
    onStep?.("the outlines", 0.02);
    const spots = marks.flatMap(({ at, pixels }): Spot[] => {
        const all = given.map(({ name, scale: k }) => { const q = pixels[name]; return q ? ([q[0] * k, q[1] * k] as [number, number]) : null; });
        return all.filter(Boolean).length > 1 ? [{ at: [at.x, at.y, at.z], pixels: all, within: 3 }] : [];
    });
    const form = await formOf({ photos: given.map((g) => g.photo), marks: spots, start: from, detail, body, tell: (what) => { const step = STEPS[what]; if (step && !body) onStep?.(...step); } });
    const { mesh, lenses, cameras, sure, matched } = form, { middle } = placeOf(given.map((g, v) => ({ ...g.photo, lens: lenses[v] }))), unit = unitOf(lenses.map((lens) => ({ lens })), middle);
    const square = squareness(mesh, normalsOf(mesh), lenses.map((lens) => ({ lens })), unit), source: Source = Uint8Array.from(square, (c, i) => (c < SHOWS ? 0 : sure[i] > 0.4 ? 2 : 1));
    const model = modelOf(mesh, triangles, detail);
    onStep?.("the light model", 1);

    const shares = sharesOf(mesh, source), bounds = boundsOf(mesh.at), name = (v: number) => given[v].name;
    const report: PhotoForm3D["report"] = {
        measured: round(shares[2]), shaped: round(shares[1]), unseen: round(shares[0]), rest: start ? "start" : "guess", compared: matched, depthOpen: !start && sideOf(lenses) !== null,
        photos: given.map((g, v) => {
            const nearest = lenses.map((_, o) => o).filter((o) => o !== v).map((o) => ({ o, angle: angleBetween(lenses[v], lenses[o], middle) })).sort((a, b) => a.angle - b.angle)[0];
            return { photo: g.name, nearest: nearest ? name(nearest.o) : null, angle: nearest ? round(nearest.angle, 1) : null, overlap: round(overlapOf(mesh, lenses[v], g.photo), 4), turned: round(cameras?.turned[v] ?? 0, 2) };
        }),
        spots: cameras && { count: cameras.count, before: round(cameras.before, 2), after: round(cameras.after, 2) },
        next: nextOf(mesh, source, lenses, middle), bounds, widths: widthsOf(mesh), triangles: model.index.length / 3, size: round(Math.hypot(...bounds.max.map((v, c) => v - bounds.min[c]))),
    };
    return {
        glb: (relief, called) => formGlb(model, relief, called), relief: model.relief,
        cameras: given.map((g, v) => ({ photo: g.name, camera: cameraOf(lenses[v], g), outline: outlineOf(mesh, lenses[v], g) })),
        sheet: sheetOf(mesh, source, given, lenses, middle, report, scale), report, text: linesOf(report, body),
    };
}

/** A photo as the form is worked out from it. */
function taken(source: StagePhoto3D, i: number): Given {
    const name = source.name ?? `photo ${i + 1}`, { mask, camera } = source;
    if (!camera) throw new Stage3DError(`There is no camera for "${name}".`, "INVALID_CAMERA", "Solve the cameras first.");
    if (camera.camera.type === "orthographic") throw new Stage3DError(`The camera of "${name}" sees without perspective.`, "INVALID_CAMERA", "Solve it from the photo.");
    if (!mask) throw new Stage3DError(`"${name}" does not say where the thing is in it.`, "INVALID_MASK", 'Give the photo an "outline" (20 to 60 points round the thing and its holes) or a "mask" in the points file, and solve the cameras again.');
    const size = comparedSize(source.reference, LONGEST), picture = resizePicture(source.reference, size.width, size.height), scale = size.width / source.reference.width, view = viewOf(camera, source.reference);
    const { width, height, data } = picture, plane = (from: ArrayLike<number>): Plane => ({ width, height, data: Float32Array.from(from) });
    const behind = hiddenAt(source.hidden, source.reference, size), hidden = behind && plane(behind.data);
    const lens = resized({ width: source.reference.width, height: source.reference.height, eye: view.eye, right: view.right, up: view.up, forward: view.forward, focal: view.perUnit(1), cx: view.frame.width / 2 - view.frame.x, cy: view.frame.height / 2 - view.frame.y }, scale);
    const tight = "outline" in mask ? tightened(picture, mask.outline.map((ring) => ring.map(([x, y]) => [x * scale, y * scale] as const)), hidden) : null;
    const gray = new Float32Array(width * height);
    for (let p = 0; p < gray.length; p++) gray[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
    return {
        name, source, scale, open: tight && Uint8Array.from(tight.hidden?.data ?? new Uint8Array(width * height), (v, p) => (v > 0 && !(behind && behind.data[p]) ? 1 : 0)),
        photo: { name, lens: { ...lens, width, height }, gray: { width, height, data: gray }, rgba: data, inside: tight?.inside ?? plane(maskAt(mask, source.reference, size).data), hidden: tight ? tight.hidden : hidden },
    };
}

/** The thing's edge as the photo tells it, and as the form has it where it does not. */
function outlineOf(mesh: Mesh, lens: Lens, { photo: { inside }, open, scale }: Given): Outline3D | null {
    if (!open) return null;
    const { width, height } = inside, { depth } = sightOf(mesh, lens);
    return linesOfMask({ width, height, data: Uint8Array.from(inside.data, (v, i) => (v > 0.5 || (open[i] && depth[i] < Infinity) ? 1 : 0)) }).map((ring) => ring.map(([x, y]) => [round(x / scale, 1), round(y / scale, 1)] as const));
}

/** The lens as a camera of the photo at its own size, with the photo's place in what it draws as it was. */
function cameraOf({ eye, right, up, forward, focal }: Lens, { source, scale }: Given): CameraData3D {
    const m = [right, up, forward.map((v) => -v)], frame = source.camera!.frame ?? source.reference;
    // Each column an axis of the camera.
    const w = Math.sqrt(Math.max(0, 1 + m[0][0] + m[1][1] + m[2][2])) / 2, x = Math.sqrt(Math.max(0, 1 + m[0][0] - m[1][1] - m[2][2])) / 2, y = Math.sqrt(Math.max(0, 1 - m[0][0] + m[1][1] - m[2][2])) / 2, z = Math.sqrt(Math.max(0, 1 - m[0][0] - m[1][1] + m[2][2])) / 2;
    const signed = (v: number, by: number) => (by < 0 ? -v : v);
    return {
        type: "perspective", position: { x: eye[0], y: eye[1], z: eye[2] },
        quaternion: { x: signed(x, m[1][2] - m[2][1]), y: signed(y, m[2][0] - m[0][2]), z: signed(z, m[0][1] - m[1][0]), w },
        fov: (Math.atan(frame.height / 2 / (focal / scale)) * 360) / Math.PI,
    } as CameraData3D;
}

function round(value: number, digits = 3): number {
    return Number(value.toFixed(digits));
}

function eachArea({ at, index }: Mesh, visit: (t: number, area: number) => void): void {
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3, ux = at[b] - at[a], uy = at[b + 1] - at[a + 1], uz = at[b + 2] - at[a + 2], vx = at[c] - at[a], vy = at[c + 1] - at[a + 1], vz = at[c + 2] - at[a + 2];
        visit(t, Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2);
    }
}

function sharesOf(mesh: Mesh, source: Source): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0];
    let whole = 0;
    eachArea(mesh, (t, area) => { out[source[mesh.index[t]]] += area; whole += area; });
    return out.map((v) => v / whole) as typeof out;
}

/** The share of both outlines together that they have in common, without what is hidden. */
function overlapOf(mesh: Mesh, lens: Lens, { inside, hidden }: FormPhoto): number {
    const { depth } = sightOf(mesh, lens);
    let both = 0, either = 0;
    for (let i = 0; i < depth.length; i++) {
        if (hidden && hidden.data[i] > 0) continue;
        const a = depth[i] < Infinity, b = inside.data[i] > 0.5;
        if (a && b) both++;
        if (a || b) either++;
    }
    return either ? both / either : 0;
}

/** A camera like the first one, that far around the thing. */
function lensAround(first: Lens, middle: readonly number[], degrees: number, size: number): Lens {
    const a = (degrees * Math.PI) / 180, turn = (v: readonly number[]): [number, number, number] => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], v[2] * Math.cos(a) - v[0] * Math.sin(a)], k = size / Math.max(first.width, first.height), eye = turn(first.eye.map((v, c) => v - middle[c]));
    return { ...resized(first, k), width: Math.round(first.width * k), height: Math.round(first.height * k), eye: [eye[0] + middle[0], eye[1] + middle[1], eye[2] + middle[2]], right: turn(first.right), up: turn(first.up), forward: turn(first.forward) };
}

function nextOf(mesh: Mesh, source: Source, lenses: readonly Lens[], middle: readonly number[]): PhotoForm3D["report"]["next"] {
    const area = new Float32Array(mesh.index.length / 3), normal = normalsOf(mesh);
    let whole = 0, best = { around: 0, shows: 0 };
    eachArea(mesh, (t, v) => { area[t / 3] = v; whole += v; });
    for (let around = -150; around <= 180; around += 30) {
        const lens = lensAround(lenses[0], middle, around, 320), square = squareness(mesh, normal, [{ lens }], unitOf([{ lens }], middle));
        let shows = 0;
        for (let t = 0; t < area.length; t++) { const v = mesh.index[t * 3]; if (source[v] === 0 && square[v] > SHOWS) shows += area[t]; }
        if (shows / whole > best.shows + 0.01) best = { around, shows: round(shows / whole) };
    }
    return best.shows > 0.02 ? best : null;
}

function widthsOf({ at }: Mesh): PhotoForm3D["report"]["widths"] {
    const { min, max } = boundsOf(at), COUNT = 12, out = Array.from({ length: COUNT }, (_, i) => ({ y: round(min[1] + ((i + 0.5) * (max[1] - min[1])) / COUNT), x: [Infinity, -Infinity] as [number, number], z: [Infinity, -Infinity] as [number, number] }));
    for (let i = 0; i < at.length; i += 3) {
        const row = out[Math.min(COUNT - 1, Math.floor(((at[i + 1] - min[1]) / (max[1] - min[1])) * COUNT))];
        row.x = [Math.min(row.x[0], at[i]), Math.max(row.x[1], at[i])];
        row.z = [Math.min(row.z[0], at[i + 2]), Math.max(row.z[1], at[i + 2])];
    }
    return out.filter((row) => row.x[1] >= row.x[0]).map((row) => ({ y: row.y, x: [round(row.x[0]), round(row.x[1])], z: [round(row.z[0]), round(row.z[1])] }));
}

/** The two photos furthest apart beside the form and where it comes from, and below them the side no photo shows. */
function sheetOf(mesh: Mesh, source: Source, given: readonly Given[], lenses: readonly Lens[], middle: readonly [number, number, number], { rest, next }: PhotoForm3D["report"], scale: number): StagePicture3D {
    const far = lenses.map((l, v) => ({ v, angle: v ? angleBetween(lenses[0], l, middle) : 0 })).reduce((a, b) => (b.angle > a.angle ? b : a)).v, shown = far ? [0, far] : [0];
    const cell = { width: Math.round(CELL.width * scale), height: Math.round(CELL.height * scale) }, frames: { image: StagePicture3D; label: string }[] = [], legend = `green measured, amber only seen, pink ${rest === "start" ? "start form" : "guessed"}`;
    const fit = (lens: Lens) => {
        // The thing and a little around it.
        const { depth, width, height } = sightOf(mesh, lens);
        let x0 = width, x1 = 0, y0 = height, y1 = 0;
        for (let i = 0; i < depth.length; i++) if (depth[i] < Infinity) { const x = i % width, y = (i - x) / width; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const k = Math.min(cell.width / ((x1 - x0) * 1.06), cell.height / ((y1 - y0) * 1.06)), left = (x0 + x1) / 2 - cell.width / 2 / k, top = (y0 + y1) / 2 - cell.height / 2 / k;
        return { k, left, top, lens: { ...lens, width: cell.width, height: cell.height, focal: lens.focal * k, cx: (lens.cx - left) * k, cy: (lens.cy - top) * k } };
    };
    for (const v of shown) {
        const { k, left, top, lens } = fit(lenses[v]), { width, height } = given[v].photo.inside, whole = resizePicture({ width, height, data: given[v].photo.rgba as Uint8Array }, Math.round(width * k), Math.round(height * k)), cut = new Uint8Array(cell.width * cell.height * 4);
        for (let y = 0; y < cell.height; y++) for (let x = 0; x < cell.width; x++) { const a = x + Math.round(left * k), b = y + Math.round(top * k); if (a >= 0 && b >= 0 && a < whole.width && b < whole.height) cut.set(whole.data.subarray((b * whole.width + a) * 4, (b * whole.width + a) * 4 + 4), (y * cell.width + x) * 4); }
        frames.push({ image: { ...cell, data: cut }, label: given[v].name }, { image: drawnForm(mesh, lens), label: "the form" }, { image: drawnForm(mesh, lens, source), label: legend });
    }
    const around = next?.around ?? 180, side = fit(lensAround(lenses[0], middle, around, 1600)).lens, other = fit(lensAround(lenses[0], middle, around > 0 ? around - 90 : around + 90, 1600)).lens;
    frames.push({ image: drawnForm(mesh, other), label: `${around > 0 ? around - 90 : around + 90} degrees around` }, { image: drawnForm(mesh, side), label: `${around} degrees around` }, { image: drawnForm(mesh, side, source), label: legend });
    return composeSheet(frames, 3).sheet;
}

function linesOf({ measured, shaped, unseen, rest, compared, depthOpen, photos, spots, next, bounds: { min, max }, triangles }: PhotoForm3D["report"], body: boolean): string[] {
    const share = (v: number) => `${Math.round(v * 100)}%`, size = max.map((v, c) => round(v - min[c]));
    const lone = photos.filter((p) => p.angle !== null && p.angle > 48);
    return [
        `${size.join(" x ")} units, ${triangles.toLocaleString("en")} triangles.`,
        ...(body ? ["The body only, as asked: its size and where its parts are."] : !compared ? [
            `The photos stand too far apart to compare (${[...new Set(photos.map((p) => `${[p.photo, p.nearest].sort().join(" to ")}: ${Math.round(p.angle!)} degrees`))].slice(0, 3).join(", ")}): this is the body their outlines allow${rest === "start" ? ", with the start form's own shapes" : ""}. Photos 15 to 30 degrees apart measure the surface.`,
        ] : [
            `Of the surface, ${share(measured)} was measured in two photos or more, ${share(shaped)} is shown by photos but took its depth from light, outlines and what is around it, and ${share(unseen)} no photo shows: ${rest === "start" ? "there it is the start form, moved to fit" : "there it is guessed"}.`,
        ]),
        ...(depthOpen ? [`How deep it is was not measured, as all photos were taken from about one side. It was held to about its width; a start form, or a photo from the side, tells it.`] : []),
        `The outlines are the photos' to ${photos.map((p) => `${p.photo} ${(p.overlap * 100).toFixed(1)}%`).join(", ")}.`,
        ...(spots ? [`The cameras were corrected by ${spots.count} spots found in several photos: half lay within ${spots.before} px before, within ${spots.after} px now.`] : []),
        ...(compared && lone.length > 0 ? [`${lone.map((p) => p.photo).join(", ")}: further than 48 degrees from every other photo, so only the outline was used.`] : []),
        ...(next ? [`Two more photos about 20 degrees apart, from ${Math.abs(next.around) === 180 ? "behind" : `about ${Math.abs(next.around)} degrees further to the ${next.around > 0 ? "right" : "left"}`} as seen in ${photos[0].photo}, would show ${share(next.shows)} more of the surface.`] : []),
    ];
}
