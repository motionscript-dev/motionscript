import { outlineOf, partsBounds3D, partsOutline3D, reviewCameras3D, REVIEW_ANGLES_3D, type Box3, type CameraData3D, type ReviewAngle3D, type ScenePart3D } from "@motionscript/core";
import { blank, composeSheet, drawText, resizePicture, type SheetCell } from "./sheet";
import type { Stage3D, StagePicture3D } from "./stage";
import { describePart3D, round, sizeOf3D, stageSubject3D, subjectNotes3D, type StageSubjectOptions3D } from "./subject";

const COLUMNS = 3;
/** Of a view, at a `scale` of 1. */
const VIEW_WIDTH = 365;
const OVERSAMPLE = 2;
/** What each flat view faces, so a side is never taken for its mirror. */
const LABELS: Record<ReviewAngle3D, string> = { front: "FRONT (FROM +Z)", back: "BACK (FROM -Z)", left: "LEFT (FROM -X)", right: "RIGHT (FROM +X)", top: "TOP (FRONT IS DOWN)", bottom: "BOTTOM (FRONT IS UP)", "three-quarter": "THREE-QUARTER" };

export interface StageReviewOptions3D extends StageSubjectOptions3D {
    /** `real` for the model's own materials and light in place of clay. */
    look?: "clay" | "real";
    /** A point to look closely at, and how many units around it. */
    target?: readonly [number, number, number];
    span?: number;
    /** Of the sheet, about 1130 px wide at 1. */
    scale?: number;
    /** On the card with the sizes; the stage's id unless given. */
    title?: string;
}

export interface StageReview3D {
    sheet: StagePicture3D;
    report: {
        stage: string;
        frame: number;
        look: "clay" | "real";
        size: { width: number; height: number; depth: number };
        bounds: { min: number[]; max: number[] };
        /** Of the six flat views. */
        pixelsPerUnit: number;
        views: ({ name: string; camera: CameraData3D } & SheetCell)[];
        nodes: { id: string; parts: number; size: number[] | null; centre: number[] | null }[];
        backdrops: ReturnType<typeof describePart3D>[];
        notes: string[];
    };
    /** The same in a few lines. */
    text: string[];
    /** The parts left out of it, by `op`. */
    omit: number[];
}

/** A model from all six sides, at an angle and as a wireframe, on one sheet with its sizes. */
export async function reviewStage3D(stage: Stage3D, options: StageReviewOptions3D = {}): Promise<StageReview3D> {
    const { look = "clay", target, span, scale = 1, title = stage.id } = options;
    const subject = stageSubject3D(stage, options);
    const box = closeUp(subject.bounds, target, span);
    const [w, h, d] = sizeOf3D(box);
    // As flat as it goes without the flat views losing size: they are as wide as the widest side either way.
    const aspect = Math.min(1.6, Math.max(1, Math.max(w, d) / Math.max(h, d, 1e-6)));
    const width = Math.round(VIEW_WIDTH * scale);
    const height = Math.round(width / aspect);
    const cameras = reviewCameras3D(box, width / height, partsBounds3D(subject.parts)!, target || span ? undefined : partsOutline3D(subject.parts));
    const picture = async (name: ReviewAngle3D, as: "real" | "clay" | "wireframe") => {
        const view = { camera: cameras[name], width: width * OVERSAMPLE, height: height * OVERSAMPLE, omit: subject.omit };
        const drawn = await stage.render({ ...view, look: as, plain: true });
        // One clay over everything hides where a window meets its wall, so each edge is drawn in.
        if (as === "clay") {
            const flat = { ...view, antialias: false };
            darken(drawn, outlineOf({ ...view, parts: (await stage.render({ ...flat, look: "parts" })).data, normals: (await stage.render({ ...flat, look: "normals" })).data }).outline);
        }
        return resizePicture(drawn, width, height);
    };

    const frames = [];
    for (const name of REVIEW_ANGLES_3D) frames.push({ name: name as string, label: LABELS[name], image: await picture(name, look) });
    frames.push({ name: "wireframe", label: "WIREFRAME", image: await picture("three-quarter", "wireframe") });

    const size = sizeOf3D(subject.bounds);
    const { parts, backdrops } = subject;
    const card = blank(width, height, [36, 36, 41]);
    const lines = [
        title,
        "",
        `W ${size[0]}  (X)`, `H ${size[1]}  (Y)`, `D ${size[2]}  (Z)`,
        "",
        `${parts.length} OBJECT${parts.length === 1 ? "" : "S"}`,
        ...(backdrops.length > 0 ? [`${backdrops.length} BACKDROP${backdrops.length === 1 ? "" : "S"} HIDDEN`] : []),
        ...(target || span ? ["CLOSE-UP"] : []),
    ];
    lines.forEach((line, i) => drawText(card, line, 14, 14 + i * 22, { width: width - 28 }));
    const { sheet, cells } = composeSheet([...frames, { image: card, label: `FRAME ${stage.frame}` }], COLUMNS);
    const notes = subjectNotes3D(stage, subject);
    const corner = (at: Box3["min"]) => [at.x, at.y, at.z].map((v) => round(v));
    return {
        sheet,
        omit: subject.omit,
        report: {
            stage: stage.id,
            frame: stage.frame,
            look,
            size: { width: size[0], height: size[1], depth: size[2] },
            bounds: { min: corner(subject.bounds.min), max: corner(subject.bounds.max) },
            pixelsPerUnit: round(height / (cameras.front as { frustumHeight: number }).frustumHeight),
            views: frames.map(({ name }, i) => ({ name, ...cells[i], camera: cameras[(name === "wireframe" ? "three-quarter" : name) as ReviewAngle3D] })),
            nodes: nodesOf(parts),
            backdrops: backdrops.map(describePart3D),
            notes,
        },
        text: [`${size[0]} wide (x), ${size[1]} high (y), ${size[2]} deep (z), ${parts.length} object${parts.length === 1 ? "" : "s"}, frame ${stage.frame}.`, ...notes],
    };
}

function darken(picture: StagePicture3D, outline: Uint8Array): void {
    outline.forEach((kind, i) => {
        if (kind > 0) for (let c = 0; c < 3; c++) picture.data[i * 4 + c] *= 0.4;
    });
}

/** `span` units around `point`, or what of the whole there is to see. */
function closeUp(box: Box3, point: readonly [number, number, number] | undefined, span: number | undefined): Box3 {
    if (!point && span === undefined) return box;
    const [x, y, z] = point ?? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
    const half = span !== undefined ? [span / 2, span / 2, span / 2] : sizeOf3D(box).map((v) => v / 2);
    return { min: { x: x - half[0], y: y - half[1], z: z - half[2] }, max: { x: x + half[0], y: y + half[1], z: z + half[2] } };
}

/** Each node that draws, with the box of what it and the nodes inside it draw. */
function nodesOf(parts: readonly ScenePart3D[]): StageReview3D["report"]["nodes"] {
    return [...new Set(parts.flatMap((part) => part.nodes))].map((id) => {
        const own = parts.filter((part) => part.nodes.includes(id));
        const box = partsBounds3D(own);
        return { id, parts: own.length, size: box && sizeOf3D(box), centre: box && (["x", "y", "z"] as const).map((k) => round((box.min[k] + box.max[k]) / 2)) };
    });
}
