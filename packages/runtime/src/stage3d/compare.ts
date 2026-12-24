import { compareMasks, maskFromOutline, maskFromPixels, outlineOf, type CameraData3D, type MaskComparison, type SubjectMask } from "@motionscript/core";
import type { GivenCamera3D, PictureSize3D } from "./camera";
import { Stage3DError } from "./error";
import { composeSheet, drawText, fillRect, resizePicture, SHEET_GAP, type Colour, type SheetCell } from "./sheet";
import type { Stage3D, StagePicture3D } from "./stage";
import { describePart3D, stageSubject3D, subjectNotes3D, type StageSubjectOptions3D } from "./subject";

const SHEET_WIDTH = 1500;
/** The long side outlines are compared at: a finer picture says no more of a silhouette. */
const COMPARED = 1600;
const OUTER: Colour = [255, 0, 170];
const INNER: Colour = [0, 235, 255];
const EXTRA: Colour = [255, 90, 40];
const MISSING: Colour = [50, 120, 255];

/** The subject in the reference: a picture with it white on black or cut out, or closed lines traced around it in the reference's pixels. */
export type StageMask3D = StagePicture3D | { outline: readonly (readonly (readonly [number, number])[])[] };

export interface StageCompareOptions3D extends StageSubjectOptions3D {
    reference: StagePicture3D;
    mask?: StageMask3D;
    /** Defaults to the stage's own. */
    camera?: GivenCamera3D;
    /** Of the sheet, 1500 px wide at 1. */
    scale?: number;
    columns?: number;
}

export interface StageComparison3D {
    sheet: StagePicture3D;
    report: {
        reference: PictureSize3D;
        stage: string;
        frame: number;
        camera: CameraData3D | undefined;
        panels: ({ name: string } & SheetCell)[];
        /** `null` without a mask. */
        comparison: MaskComparison | null;
        backdrops: ReturnType<typeof describePart3D>[];
        notes: string[];
    };
    /** The same in a few lines. */
    text: string[];
}

/** What is wrong with `options` whatever the stage draws, before one is opened. Throws a {@link Stage3DError}. */
export function checkCompareOptions3D({ reference, mask, camera }: Pick<StageCompareOptions3D, "reference" | "mask" | "camera">): void {
    if (camera?.size && !sameShape(camera.size, reference)) {
        throw new Stage3DError(`The camera was matched to a ${camera.size.width}x${camera.size.height} picture, and the reference is ${reference.width}x${reference.height}: another shape.`, "WRONG_SHAPE", "Match the camera again on this picture.");
    }
    if (mask) maskAt(mask, reference, comparedSize(reference));
}

/** A reference beside the stage seen from the same camera, and the model's outline over it; with a mask, how well the two agree and what to change. */
export async function compareStage3D(stage: Stage3D, options: StageCompareOptions3D): Promise<StageComparison3D> {
    const { reference, mask, camera: given, scale = 1 } = options;
    checkCompareOptions3D({ reference, camera: given });
    const { width, height } = reference;
    const compared = comparedSize(reference);
    const wanted = mask && maskAt(mask, reference, compared);
    const columns = options.columns ?? (wanted ? (width > height ? 2 : 4) : 3);
    const subject = stageSubject3D(stage, options);
    const camera = given?.camera ?? stage.camera ?? undefined;
    const cell = Math.round(((SHEET_WIDTH - SHEET_GAP) / columns - SHEET_GAP) * scale);
    const panel = { width: cell, height: Math.max(1, Math.round((cell * height) / width)) };
    const hidden = Boolean(options.nodes?.length || options.hide?.length);
    const render = await stage.render({ look: "real", camera, ...panel, omit: hidden ? subject.omit : [], plain: false });
    const shape = { camera, omit: subject.omit, antialias: false };
    const lines = outlineOf({ ...panel, parts: (await stage.render({ look: "parts", ...shape, ...panel })).data, normals: (await stage.render({ look: "normals", ...shape, ...panel })).data });

    const plain = resizePicture(reference, panel.width, panel.height);
    const frames = [
        { image: plain, label: "REFERENCE" },
        { image: render, label: "RENDER" },
        { image: withOutline(plain, lines.outline), label: "OUTLINE OVER REFERENCE" },
    ];
    let comparison: MaskComparison | null = null;
    if (wanted) {
        const { data } = await stage.render({ look: "parts", ...shape, ...compared });
        comparison = compareMasks(wanted, outlineOf({ ...compared, parts: data, normals: data }).mask, { scale: width / compared.width });
        frames.push({ image: withDifference(plain, maskAt(mask, reference, panel), lines.mask, comparison, panel.width / width), label: `OVERLAP ${(comparison.overlap * 100).toFixed(1)}%  ORANGE EXTRA  BLUE MISSING` });
    }
    const { sheet, cells } = composeSheet(frames, columns);

    const notes = subjectNotes3D(stage, subject);
    if (!given) notes.push("Seen from the stage's own camera, not from one matched to the reference.");
    if (!given && !sameShape(stage, reference)) notes.push("The stage's box is another shape than the reference, which shows more or less at the sides than the stage does.");
    if (!lines.mask.data.some(Boolean)) notes.push("The model does not show from this camera.");
    const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
    return {
        sheet,
        report: {
            reference: { width, height },
            stage: stage.id,
            frame: stage.frame,
            camera,
            panels: cells.map((at, i) => ({ name: ["reference", "render", "outline", "difference"][i], ...at })),
            comparison,
            backdrops: subject.backdrops.map(describePart3D),
            notes,
        },
        text: [
            ...(comparison ? [
                `Overlap ${percent(comparison.overlap)} (intersection over union); ${percent(comparison.missing)} of the subject is not covered, ${percent(comparison.extra)} is drawn outside it.`,
                ...comparison.advice.map((line) => `  ${line}`),
            ] : ["No overlap score: that takes a mask, the subject white on black, cut out, or traced."]),
            ...notes,
        ],
    };
}

function comparedSize({ width, height }: PictureSize3D): PictureSize3D {
    const fit = Math.min(1, COMPARED / Math.max(width, height));
    return { width: Math.round(width * fit), height: Math.round(height * fit) };
}

/** To within 1%, which a resized copy of a picture is. */
function sameShape(a: PictureSize3D, b: PictureSize3D): boolean {
    return Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01;
}

function maskAt(from: StageMask3D, reference: PictureSize3D, size: PictureSize3D): SubjectMask {
    const how = "Give the subject white on black, or cut out on a transparent ground, or traced as closed lines of pixels.";
    let mask: SubjectMask;
    if ("outline" in from) {
        const kx = size.width / reference.width, ky = size.height / reference.height;
        mask = maskFromOutline(size.width, size.height, from.outline.map((ring) => ring.map(([x, y]) => [x * kx, y * ky] as const)));
    } else {
        if (!sameShape(from, reference)) throw new Stage3DError(`The mask is ${from.width}x${from.height} and the reference ${reference.width}x${reference.height}: another shape.`, "WRONG_SHAPE", "Make the mask from the reference, uncropped.");
        mask = maskFromPixels(size.width, size.height, resizePicture(from, size.width, size.height).data);
    }
    if (!mask.data.some(Boolean)) throw new Stage3DError("The mask marks nothing as the subject.", "INVALID_MASK", how);
    if (mask.data.every(Boolean)) throw new Stage3DError("The mask marks the whole picture as the subject.", "INVALID_MASK", how);
    return mask;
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
function withDifference(ground: StagePicture3D, wanted: SubjectMask, model: SubjectMask, { differences }: MaskComparison, scale: number): StagePicture3D {
    const out = { ...ground, data: new Uint8Array(ground.data) };
    for (let i = 0; i < wanted.data.length; i++) {
        const k = i * 4;
        const grey = 60 + 0.6 * (ground.data[k] * 0.299 + ground.data[k + 1] * 0.587 + ground.data[k + 2] * 0.114);
        const tint = wanted.data[i] && !model.data[i] ? MISSING : model.data[i] && !wanted.data[i] ? EXTRA : null;
        for (let c = 0; c < 3; c++) out.data[k + c] = tint ? tint[c] * 0.8 + grey * 0.2 : grey;
    }
    differences.forEach((d, i) => {
        const x = Math.min(out.width - 16, Math.max(2, Math.round(d.x * scale) - 7)), y = Math.min(out.height - 20, Math.max(2, Math.round(d.y * scale) - 9));
        fillRect(out, x - 2, y - 2, 16, 20, [0, 0, 0]);
        drawText(out, String(i + 1), x + 1, y + 1, { colour: [255, 255, 255] });
    });
    return out;
}
