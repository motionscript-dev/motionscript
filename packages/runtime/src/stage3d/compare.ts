import { compareMasks, maskBox, maskFromOutline, maskFromPixels, outlineOf, type CameraData3D, type MaskComparison, type SubjectMask } from "@motionscript/core";
import type { GivenCamera3D, PictureSize3D } from "./camera";
import { fitCamera, type CameraMove3D } from "./camera-fit";
import { Stage3DError } from "./error";
import { overlapOf } from "./mask-geometry";
import type { SeenDifferences } from "./model-reading";
import { modelDifferences3D, type PartDifference3D, type WholeDifference3D } from "./part-differences";
import { cutPicture, drawRegion, viewOf, type PhotoView, type Region3D } from "./photo-view";
import { bestColumns, composeSheet, drawText, fillRect, resizePicture, type Colour, type SheetCell } from "./sheet";
import type { Stage3D, StagePicture3D } from "./stage";
import { describePart3D, round, stageSubject3D, subjectNotes3D, type StageSubjectOptions3D } from "./subject";

/** The most a sheet is at a `scale` of 1: past about this, whoever looks at it sees it smaller. */
const SHEET = { width: 1500, height: 1600 };
/** The long side outlines are compared at: a finer picture says no more of a silhouette. */
const COMPARED = 1600;
/** The long side a camera is fitted at. */
const FITTED = 320;
/** Below this many pixels a side there is nothing to compare. */
const LEAST = 16;
const OUTER: Colour = [255, 0, 170];
const INNER: Colour = [0, 235, 255];
const EXTRA: Colour = [255, 90, 40];
const MISSING: Colour = [50, 120, 255];
const HIDDEN: Colour = [225, 225, 230];

/** The subject in the reference: a picture with it white on black or cut out, or closed lines traced around it in the reference's pixels. */
export type StageMask3D = StagePicture3D | { outline: readonly (readonly (readonly [number, number])[])[] };

/** Parts of a photo where something else hides the subject: closed lines, or rectangles, in the photo's pixels. */
export type StageHidden3D = readonly (Region3D | readonly (readonly [number, number])[])[];

/** A picture to compare the model with. */
export interface StagePhoto3D {
    /** What the answer calls it. */
    name?: string;
    reference: StagePicture3D;
    mask?: StageMask3D;
    /** What is there of the subject is not known, whatever the mask says, so it is judged neither missing nor too much. */
    hidden?: StageHidden3D;
    /** The camera it was taken from. Defaults to the stage's own. */
    camera?: GivenCamera3D;
}

export interface StageCompareOptions3D extends StageSubjectOptions3D {
    /** Several make one list of what to change. */
    photos: readonly StagePhoto3D[];
    /** What of a photo the sheet shows, in its pixels: `"subject"`, the subject and the model with a margin, or `"all"`. */
    region?: "subject" | "all" | Region3D;
    /**
     * Move a photo's `camera` a little so that the model covers the subject better, and say how much. Takes a mask, and is
     * only for a camera written by hand: one that marks gave stays where they put it, so that the model cannot hide in it.
     * Default true.
     */
    fit?: boolean;
    /** Of a sheet, at most 1500 by 1600 px at 1. */
    scale?: number;
    /** Panels in a row. Defaults to what shows them largest. */
    columns?: number;
}

export interface StagePhotoComparison3D {
    name: string;
    reference: PictureSize3D;
    /** What the model was drawn from: as given, or as moved. */
    camera: CameraData3D;
    /** Of a photo cut off centre, the picture that camera draws, in the photo's pixels, and where in it the photo is. */
    frame?: Region3D;
    /** `null` where the camera was left as it was given. */
    moved: CameraMove3D | null;
    /** What the panels show of the photo. */
    region: Region3D;
    panels: ({ name: string } & SheetCell)[];
    /** `null` without a mask. */
    comparison: MaskComparison | null;
    /** The share of the model that is hidden in it and was not judged. */
    hidden: number;
}

export interface StageComparison3D {
    /** One for each photo. */
    sheets: StagePicture3D[];
    report: {
        stage: string;
        frame: number;
        photos: StagePhotoComparison3D[];
        /** What is off about all of the model, in every photo alike: too high, too large, turned. To put right first. */
        whole: WholeDifference3D | null;
        /** What to change about the model, biggest first, from all photos together, once {@link whole} is done. */
        differences: PartDifference3D[];
        backdrops: ReturnType<typeof describePart3D>[];
        notes: string[];
    };
    /** The same in a few lines. */
    text: string[];
}

/** What is wrong with `photos` whatever the stage draws, before one is opened. Throws a {@link Stage3DError}. */
export function checkCompareOptions3D({ photos, region }: Pick<StageCompareOptions3D, "photos" | "region">): void {
    if (photos.length === 0) throw new Stage3DError("There is no photo to compare with.", "INVALID_OPTION");
    for (const { name, reference, mask, hidden, camera } of photos) {
        const what = name === undefined ? "The reference" : `The photo "${name}"`;
        if (Math.min(reference.width, reference.height) < LEAST) throw new Stage3DError(`${what} is ${reference.width}x${reference.height} pixels: too small to compare with.`, "INVALID_PICTURE", "Give the photo itself.");
        if (camera?.size && !sameShape(camera.size, reference)) {
            throw new Stage3DError(`The camera was matched to a ${camera.size.width}x${camera.size.height} picture, and ${what.toLowerCase()} is ${reference.width}x${reference.height}: another shape.`, "WRONG_SHAPE", "Match the camera again on this picture.");
        }
        if (mask) {
            const size = comparedSize(reference, COMPARED), wanted = maskAt(mask, reference, size), behind = hiddenAt(hidden, reference, size);
            if (behind && wanted.data.every((v, i) => !v || behind.data[i])) throw new Stage3DError(`All of the subject in ${what.toLowerCase()} is said to be hidden.`, "INVALID_MASK", "Outline only what stands in front of it.");
        }
        if (typeof region === "object") {
            const inside = region.width >= 4 && region.height >= 4 && region.x < reference.width && region.y < reference.height && region.x + region.width > 0 && region.y + region.height > 0;
            if (!inside) throw new Stage3DError(`The region shows nothing of ${what.toLowerCase()}, which is ${reference.width}x${reference.height}.`, "INVALID_OPTION", "Give x, y, width and height in its pixels.");
        }
    }
}

/** A photo with everything that is read of it once. */
interface OpenPhoto {
    name: string;
    reference: StagePicture3D;
    mask: StageMask3D | undefined;
    hidden: StageHidden3D | undefined;
    given: GivenCamera3D | undefined;
    /** What it is drawn from. */
    camera: GivenCamera3D;
    moved: CameraMove3D | null;
    seen: SeenDifferences | null;
}

type Subject = ReturnType<typeof stageSubject3D>;

/**
 * Each photo beside the stage seen from the same camera, and the model's outline over it; with a mask, how well the two
 * agree and what of the model to change. A camera that was solved from marks is taken at its word. One written by hand is
 * first moved a little to where the model fits best, unless all photos say that it is the model that is off.
 */
export async function compareStage3D(stage: Stage3D, options: StageCompareOptions3D): Promise<StageComparison3D> {
    checkCompareOptions3D(options);
    const subject = stageSubject3D(stage, options), { omit, bounds } = subject;
    const notes = subjectNotes3D(stage, subject);
    const several = options.photos.length > 1;
    const photos = options.photos.map(({ name, reference, mask, hidden, camera }, i): OpenPhoto => {
        const own = camera ?? (stage.camera && { camera: stage.camera, size: null });
        if (!own) throw new Stage3DError(`The 3D stage "${stage.id}" has no camera.`, "INVALID_CAMERA", "Give the one the photo was taken from.");
        return { name: name ?? (several ? `photo ${i + 1}` : "photo"), reference, mask, hidden, given: camera, camera: own, moved: null, seen: null };
    });
    const told = (photo: OpenPhoto, line: string) => (several ? `"${photo.name}": ${line}` : line);
    for (const photo of photos) await lookAgain(stage, photo, omit);
    const differ = (whole: boolean) => modelDifferences3D(stage, omit, photos.flatMap((photo) => photo.seen ?? []), bounds, { whole });
    let found = differ(true);
    const byHand = photos.filter(({ given, mask }) => given && mask && !given.within);
    // One camera by hand and a whole model that is off are the same picture; several that all are off alike are not.
    if (options.fit !== false && byHand.length > 0 && !(found.whole && photos.filter((photo) => photo.seen).length > 1)) {
        for (const photo of byHand) await fitTo(stage, photo, bounds, omit);
        if (byHand.some((photo) => photo.moved)) found = differ(false);
    }
    const { whole, differences } = found;

    const sheets: StagePicture3D[] = [], reports: StagePhotoComparison3D[] = [], text: string[] = [];
    for (const photo of photos) {
        const { sheet, report, shows } = await sheetOf(stage, photo, subject, options);
        sheets.push(sheet);
        reports.push(report);
        text.push(...linesOf(photo, whole !== null).map((line) => told(photo, line)));
        notes.push(...notesOf(stage, photo, shows).map((note) => told(photo, note)));
    }
    const fitted = photos.some((photo) => photo.moved);
    if (whole) text.push(whole.text);
    if (differences.length > 0) text.push(`What to change${whole ? " after that" : ""}, biggest first (in the stage's units; an orange or blue patch has its number):`, ...differences.map((d) => `  ${d.text}`));
    else if (whole) text.push("After that the outlines agree to within 1% of the subject's size, as far as they can be told from here: compare again.");
    else if (photos.some((photo) => photo.seen) && photos.every((photo) => !photo.seen || photo.seen.comparison.model)) text.push(`The outlines agree to within 1% of the subject's size${fitted ? ", with the cameras fitted to them" : ""}.`);
    if (fitted) text.push("A model that is as a whole too high, too large or turned hides in a fitted camera. Marked points give cameras that show it (`camera`).");
    return {
        sheets,
        report: { stage: stage.id, frame: stage.frame, photos: reports, whole, differences, backdrops: subject.backdrops.map(describePart3D), notes },
        text: [...text, ...notes],
    };
}

async function outlineIn(stage: Stage3D, view: PhotoView, { width, height }: PictureSize3D, size: PictureSize3D, omit: readonly number[]) {
    const parts = await drawRegion(stage, view, { x: 0, y: 0, width, height }, size, { look: "parts", omit, exact: true });
    return { parts, model: outlineOf({ ...size, parts: parts.data, normals: parts.data }).mask };
}

/** Reads the model from the photo's camera as it now is. */
async function lookAgain(stage: Stage3D, photo: OpenPhoto, omit: readonly number[]): Promise<void> {
    const { reference, mask, hidden, camera, given } = photo;
    if (!mask) return;
    const view = viewOf(camera, reference), size = comparedSize(reference, COMPARED), wanted = maskAt(mask, reference, size);
    const { parts, model } = await outlineIn(stage, view, reference, size, omit);
    refuseInverted(wanted, model);
    const behind = hiddenAt(hidden, reference, size);
    behind?.data.forEach((v, i) => { if (v) wanted.data[i] = model.data[i]; });
    photo.seen = {
        photo: photo.name, size: { width: reference.width, height: reference.height }, view, parts, model, wanted, hidden: behind,
        comparison: compareMasks(wanted, model, { scale: reference.width / size.width, ignore: behind }), trusted: given?.within?.direction ?? null,
    };
}

async function fitTo(stage: Stage3D, photo: OpenPhoto, { min, max }: Subject["bounds"], omit: readonly number[]): Promise<void> {
    const { reference, mask, hidden, given } = photo, small = comparedSize(reference, FITTED), before = photo.seen!.comparison.overlap;
    const middle = [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2] as const;
    const fitted = await fitCamera(given!, reference, maskAt(mask!, reference, small), middle, async (view) => (await outlineIn(stage, view, reference, small, omit)).model, hiddenAt(hidden, reference, small));
    // Where it wins nothing the camera stays the one that was given.
    if (!fitted || fitted.move.after <= fitted.move.before + 0.002) return;
    photo.camera = fitted.camera;
    await lookAgain(stage, photo, omit);
    photo.moved = { ...fitted.move, before, after: photo.seen!.comparison.overlap };
}

function linesOf({ given, moved, seen }: OpenPhoto, wholeIsOff: boolean): string[] {
    if (!seen) return ["No overlap score: that takes a mask, the subject white on black, cut out, or traced."];
    const { comparison } = seen;
    return [
        `Overlap ${percent(comparison.overlap)} (intersection over union); ${percent(comparison.missing)} of the subject is not covered, ${percent(comparison.extra)} is drawn outside it.`,
        ...(hiddenShare(seen) > 0.002 ? [`${percent(hiddenShare(seen))} of the model is hidden in it, and was not judged.`] : []),
        ...(moved ? [describeMove(moved)] : []),
        ...(given?.within ? [describeTrust(given)] : []),
        // Of a model near its place the joint reading knows better whether it is all of it that is off, or a part.
        ...(!comparison.model ? comparison.advice : wholeIsOff || comparison.overlap > 0.75 ? [] : comparison.whole),
    ];
}

function notesOf(stage: Stage3D, { given, seen, reference }: OpenPhoto, shows: boolean): string[] {
    return [
        ...(given?.notes ?? []),
        ...(given ? [] : ["Seen from the stage's own camera, not from one matched to the reference."]),
        ...(!given && !sameShape(stage, reference) ? ["The stage's box is another shape than the reference, which shows more or less at the sides than the stage does."] : []),
        ...(!seen && !shows ? ["The model does not show from this camera."] : []),
    ];
}

async function sheetOf(stage: Stage3D, { name, reference, mask, hidden, camera, moved, seen }: OpenPhoto, { omit }: Subject, options: StageCompareOptions3D): Promise<{ sheet: StagePicture3D; report: StagePhotoComparison3D; shows: boolean }> {
    const { width, height } = reference, view = viewOf(camera, reference), comparison = seen?.comparison ?? null;
    const region = regionOf(options.region ?? "subject", reference, comparison, seen ? null : (await outlineIn(stage, view, reference, comparedSize(reference, COMPARED), omit)).model);
    const scale = options.scale ?? 1, count = mask ? 4 : 3;
    const { columns, cell } = bestColumns(count, region.width / region.height, { width: SHEET.width * scale, height: SHEET.height * scale }, options.columns);
    const panel = { width: cell, height: Math.max(1, Math.round((cell * region.height) / region.width)) };
    const partly = Boolean(options.nodes?.length || options.hide?.length);
    const render = await drawRegion(stage, view, region, panel, { look: "real", omit: partly ? omit : [], plain: false });
    const flat = await drawRegion(stage, view, region, panel, { look: "parts", omit, exact: true });
    const normals = await drawRegion(stage, view, region, panel, { look: "normals", omit, exact: true });
    const lines = outlineOf({ ...panel, parts: flat.data, normals: normals.data });
    const plain = resizePicture(cutPicture(reference, region), panel.width, panel.height);
    const frames = [{ image: plain, label: "REFERENCE" }, { image: render, label: "RENDER" }, { image: withOutline(plain, lines.outline), label: "OUTLINE OVER REFERENCE" }];
    if (mask && comparison) {
        const wanted = maskAt(mask, reference, panel, region);
        frames.push({ image: withDifference(plain, wanted, lines.mask, hiddenAt(hidden, reference, panel, region), comparison, region, panel.width / region.width), label: `OVERLAP ${percent(comparison.overlap)}  ORANGE EXTRA  BLUE MISSING${hidden?.length ? "  STRIPED HIDDEN" : ""}` });
    }
    const { sheet, cells } = composeSheet(frames, columns);
    return {
        sheet, shows: lines.mask.data.some(Boolean),
        report: {
            name, reference: { width, height }, camera: camera.camera, ...(camera.frame && { frame: camera.frame }), moved, region,
            panels: cells.map((at, i) => ({ name: ["reference", "render", "outline", "difference"][i], ...at })), comparison, hidden: seen ? hiddenShare(seen) : 0,
        },
    };
}

/** Of the model's picture. */
function hiddenShare({ model, hidden }: SeenDifferences): number {
    if (!hidden) return 0;
    let all = 0, behind = 0;
    model.data.forEach((v, i) => { if (v) { all++; if (hidden.data[i]) behind++; } });
    return behind / Math.max(1, all);
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

function describeMove({ turned, rolled, farther, shifted: [right, down], before, after }: CameraMove3D): string {
    const parts = [
        turned >= 0.1 && `turned ${round(turned, 1)}° about the model`,
        Math.abs(rolled) >= 0.1 && `rolled ${round(Math.abs(rolled), 1)}°`,
        Math.abs(farther) >= 0.002 && `moved ${percent(Math.abs(farther))} ${farther > 0 ? "farther" : "nearer"}`,
        Math.hypot(right, down) >= 1 && `shifted the model ${round(Math.hypot(right, down), 0)} px`,
    ].filter(Boolean);
    return `The camera was written by hand, so it was fitted to the outline (${parts.join(", ") || "hardly moved"}): overlap ${percent(before)} before, ${percent(after)} after.`;
}

/** Of a camera that marks gave: what holds it, and how far it can be trusted. */
function describeTrust({ within, marks }: GivenCamera3D): string {
    const held = marks ? `its ${marks.count} marks, which are ${round(marks.error, 1)} px off on average` : "what it was solved from";
    const loose = within!.direction > 8;
    return `The camera is held by ${held}, and was not moved to fit the model: ${loose ? `it is only known to within ${round(within!.direction, 0)}°, so some of what differs may still be the camera's` : "what differs is the model's"}.`;
}

function regionOf(wanted: "subject" | "all" | Region3D, { width, height }: PictureSize3D, comparison: MaskComparison | null, model: SubjectMask | null): Region3D {
    if (typeof wanted === "object") return { x: Math.round(wanted.x), y: Math.round(wanted.y), width: Math.round(wanted.width), height: Math.round(wanted.height) };
    const own = model && maskBox(model), k = model ? width / model.width : 1;
    const boxes = comparison ? [comparison.reference, comparison.model].filter((box) => box !== null) : own ? [{ x: own.x * k, y: own.y * k, width: own.width * k, height: own.height * k }] : [];
    if (wanted === "all" || boxes.length === 0) return { x: 0, y: 0, width, height };
    const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
    const x1 = Math.max(...boxes.map((b) => b.x + b.width)), y1 = Math.max(...boxes.map((b) => b.y + b.height));
    const room = Math.max(x1 - x0, y1 - y0) * 0.08;
    const x = Math.max(0, Math.floor(x0 - room)), y = Math.max(0, Math.floor(y0 - room));
    return { x, y, width: Math.max(4, Math.min(width, Math.ceil(x1 + room)) - x), height: Math.max(4, Math.min(height, Math.ceil(y1 + room)) - y) };
}

function comparedSize({ width, height }: PictureSize3D, long: number): PictureSize3D {
    const fit = Math.min(1, long / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * fit)), height: Math.max(1, Math.round(height * fit)) };
}

/** To within 1%, which a resized copy of a picture is. */
function sameShape(a: PictureSize3D, b: PictureSize3D): boolean {
    return Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01;
}

const HOW = "Give the subject white on black, or cut out on a transparent ground, or traced as closed lines of pixels.";

function maskAt(from: StageMask3D, reference: PictureSize3D, size: PictureSize3D, region: Region3D = { x: 0, y: 0, width: reference.width, height: reference.height }): SubjectMask {
    let mask: SubjectMask;
    if ("outline" in from) {
        if ("data" in from) throw new Stage3DError("Both a mask picture and an outline are given for one photo.", "INVALID_MASK", "Give one of the two.");
        const kx = size.width / region.width, ky = size.height / region.height;
        mask = maskFromOutline(size.width, size.height, from.outline.map((ring) => ring.map(([x, y]) => [(x - region.x) * kx, (y - region.y) * ky] as const)));
    } else {
        if (!sameShape(from, reference)) throw new Stage3DError(`The mask is ${from.width}x${from.height} and the reference ${reference.width}x${reference.height}: another shape.`, "WRONG_SHAPE", "Make the mask from the reference, uncropped.");
        const k = from.width / reference.width;
        const cut = cutPicture(from, { x: Math.round(region.x * k), y: Math.round(region.y * k), width: Math.max(1, Math.round(region.width * k)), height: Math.max(1, Math.round(region.height * k)) });
        mask = maskFromPixels(size.width, size.height, resizePicture(cut, size.width, size.height).data);
    }
    if (region.width === reference.width && region.height === reference.height) {
        if (!mask.data.some(Boolean)) throw new Stage3DError("The mask marks nothing as the subject.", "INVALID_MASK", HOW);
        if (mask.data.every(Boolean)) throw new Stage3DError("The mask marks the whole picture as the subject.", "INVALID_MASK", HOW);
        if (onBorder(mask) > 0.9) throw new Stage3DError("The mask marks the picture's whole border as the subject, so it looks inverted.", "INVALID_MASK", HOW);
    }
    return mask;
}

function hiddenAt(hidden: StageHidden3D | undefined, { width, height }: PictureSize3D, size: PictureSize3D, region: Region3D = { x: 0, y: 0, width, height }): SubjectMask | null {
    if (!hidden?.length) return null;
    const kx = size.width / region.width, ky = size.height / region.height, out: SubjectMask = { ...size, data: new Uint8Array(size.width * size.height) };
    for (const part of hidden) {
        const ring = "width" in part ? [[part.x, part.y], [part.x + part.width, part.y], [part.x + part.width, part.y + part.height], [part.x, part.y + part.height]] as const : part;
        maskFromOutline(size.width, size.height, [ring.map(([x, y]) => [(x - region.x) * kx, (y - region.y) * ky] as const)]).data.forEach((v, i) => { if (v) out.data[i] = 1; });
    }
    return out;
}

/** The share of the picture's border a mask covers. */
function onBorder({ width, height, data }: SubjectMask): number {
    let on = 0;
    for (let x = 0; x < width; x++) on += (data[x] ? 1 : 0) + (data[(height - 1) * width + x] ? 1 : 0);
    for (let y = 0; y < height; y++) on += (data[y * width] ? 1 : 0) + (data[y * width + width - 1] ? 1 : 0);
    return on / (2 * (width + height));
}

/** Black where the subject is: it runs along most of the border, and the model fits what it leaves out far better. */
function refuseInverted(wanted: SubjectMask, model: SubjectMask): void {
    if (onBorder(wanted) < 0.5 || !model.data.some(Boolean)) return;
    const other = { ...wanted, data: wanted.data.map((v) => (v ? 0 : 1)) };
    if (overlapOf(other, model) > 2 * overlapOf(wanted, model)) throw new Stage3DError("The mask looks inverted: the model covers what it leaves out.", "INVALID_MASK", HOW);
}

function withOutline(ground: StagePicture3D, outline: Uint8Array): StagePicture3D {
    const out = { ...ground, data: new Uint8Array(ground.data) };
    outline.forEach((kind, i) => {
        if (kind === 1) out.data.set(INNER, i * 4);
    });
    outline.forEach((kind, i) => {
        if (kind === 2) fillRect(out, i % out.width, Math.floor(i / out.width), 2, 2, OUTER);
    });
    return out;
}

/** The reference in grey, what only one of the two covers in colour, and each difference's number where it is. */
function withDifference(ground: StagePicture3D, wanted: SubjectMask, model: SubjectMask, hidden: SubjectMask | null, { differences }: MaskComparison, region: Region3D, scale: number): StagePicture3D {
    const out = { ...ground, data: new Uint8Array(ground.data) };
    for (let i = 0; i < wanted.data.length; i++) {
        const k = i * 4;
        const grey = 60 + 0.6 * (ground.data[k] * 0.299 + ground.data[k + 1] * 0.587 + ground.data[k + 2] * 0.114);
        const tint = hidden?.data[i] ? ((i % out.width) + Math.floor(i / out.width)) % 10 < 3 ? HIDDEN : null : wanted.data[i] && !model.data[i] ? MISSING : model.data[i] && !wanted.data[i] ? EXTRA : null;
        for (let c = 0; c < 3; c++) out.data[k + c] = tint ? tint[c] * 0.8 + grey * 0.2 : grey;
    }
    differences.forEach((d, i) => {
        const px = (d.x - region.x) * scale, py = (d.y - region.y) * scale;
        if (px < 0 || py < 0 || px >= out.width || py >= out.height) return;
        const x = Math.min(out.width - 16, Math.max(2, Math.round(px) - 7)), y = Math.min(out.height - 20, Math.max(2, Math.round(py) - 9));
        fillRect(out, x - 2, y - 2, 16, 20, [0, 0, 0]);
        drawText(out, String(i + 1), x + 1, y + 1, { colour: [255, 255, 255] });
    });
    return out;
}
