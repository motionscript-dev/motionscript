import fs from 'node:fs';
import path from 'node:path';
import { compareMasks, maskFromPixels, outlineOf, type MaskComparison, type SubjectMask } from '@motionscript/core';
import { encodePng, resizeImage } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import type { Rgba } from '../png.js';
import { withEngine } from '../session.js';
import { composeSheet, drawText, fillRect, SHEET_GAP, type Colour } from '../sheet.js';
import { describePart, readCamera, subjectNotes, subjectOf, withStage } from '../stage.js';
import { readPicture } from './camera.js';

const SHEET_WIDTH = 1500;
/** The long side outlines are compared at: a finer picture says no more of a silhouette. */
const COMPARED = 1600;
const OUTER: Colour = [255, 0, 170];
const INNER: Colour = [0, 235, 255];
const EXTRA: Colour = [255, 90, 40];
const MISSING: Colour = [50, 120, 255];

export async function compare(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    if (flags.reference === undefined) throw new CliError('compare needs the picture to compare with.', 'motionscript compare video.json --reference photo.jpg [--mask mask.png] [--camera points.camera.json]', 'INVALID_OPTION');
    const reference = readPicture(path.resolve(cwd, flags.reference));
    const { width, height } = reference;
    const given = flags.camera !== undefined ? readCamera(path.resolve(cwd, flags.camera)) : null;
    if (given?.size && !sameShape(given.size, reference)) {
        throw new CliError(`The camera was matched to a ${given.size.width}x${given.size.height} picture, and the reference is ${width}x${height}: another shape.`, 'Match the camera again on this picture (`motionscript camera`).', 'WRONG_SHAPE');
    }
    const fit = Math.min(1, COMPARED / Math.max(width, height));
    const compared = { width: Math.round(width * fit), height: Math.round(height * fit) };
    const wanted = flags.mask !== undefined ? readMask(path.resolve(cwd, flags.mask), reference, compared) : null;
    const scale = numberFlag(flags.scale, 'scale') ?? 1;
    const cols = Math.round(numberFlag(flags.cols, 'cols') ?? (wanted ? (width > height ? 2 : 4) : 3));

    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const subject = subjectOf(ctx, stage);
        const camera = given?.camera ?? stage.camera ?? undefined;
        const cell = Math.round(((SHEET_WIDTH - SHEET_GAP) / cols - SHEET_GAP) * scale);
        const panel = { width: cell, height: Math.max(1, Math.round((cell * height) / width)) };
        const hidden = flags.node !== undefined || flags.hide !== undefined;
        const render = await stage.render({ look: 'real', camera, ...panel, omit: hidden ? subject.omit : [], plain: false });
        const shape = { camera, omit: subject.omit, antialias: false };
        const lines = outlineOf({ ...panel, parts: (await stage.render({ look: 'parts', ...shape, ...panel })).data, normals: (await stage.render({ look: 'normals', ...shape, ...panel })).data });

        const small = resizeImage(reference, panel.width, panel.height);
        const plain: Rgba = { ...panel, data: new Uint8Array(small.data) };
        const frames: { image: Rgba; label: string }[] = [
            { image: plain, label: 'REFERENCE' },
            { image: render, label: 'RENDER' },
            { image: withOutline(plain, lines.outline), label: 'OUTLINE OVER REFERENCE' },
        ];
        let comparison: MaskComparison | null = null;
        if (wanted) {
            const { data } = await stage.render({ look: 'parts', ...shape, ...compared });
            comparison = compareMasks(wanted, outlineOf({ ...compared, parts: data, normals: data }).mask, { scale: width / compared.width });
            const there = readMask(path.resolve(cwd, flags.mask!), reference, panel);
            frames.push({ image: withDifference(plain, there, lines.mask, comparison, panel.width / width), label: `OVERLAP ${(comparison.overlap * 100).toFixed(1)}%  ORANGE EXTRA  BLUE MISSING` });
        }
        const { sheet, cells } = composeSheet(frames, cols);
        const file = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'compare', 'compare.png'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));

        const notes = subjectNotes(stage, subject);
        if (!given) notes.push('Seen from the stage\'s own camera. --camera takes one matched to the reference (`motionscript camera`).');
        if (!given && !sameShape(stage, reference)) notes.push('The stage\'s box is another shape than the reference, which shows more or less at the sides than the stage does.');
        if (!lines.mask.data.some(Boolean)) notes.push('The model does not show from this camera.');
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: {
                file,
                width: sheet.width,
                height: sheet.height,
                reference: { width, height },
                stage: stage.id,
                frame: stage.frame,
                camera,
                panels: ['reference', 'render', 'outline', 'difference'].slice(0, cells.length).map((name, i) => ({ name, ...cells[i] })),
                comparison,
                backdrops: subject.backdrops.map(describePart),
                notes,
                messages: session.messages,
            },
            text: [
                file,
                ...(comparison ? [
                    `Overlap ${(comparison.overlap * 100).toFixed(1)}% (intersection over union); ${(comparison.missing * 100).toFixed(1)}% of the subject is not covered, ${(comparison.extra * 100).toFixed(1)}% is drawn outside it.`,
                    ...comparison.advice.map((line) => `  ${line}`),
                ] : ['No overlap score: pass --mask with the subject white on black, or cut out.']),
                ...notes,
            ].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

/** To within 1%, which a resized copy of a picture is. */
function sameShape(a: { width: number; height: number }, b: { width: number; height: number }): boolean {
    return Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01;
}

function readMask(file: string, reference: { width: number; height: number }, size: { width: number; height: number }): SubjectMask {
    const picture = readPicture(file);
    if (!sameShape(picture, reference)) throw new CliError(`The mask is ${picture.width}x${picture.height} and the reference ${reference.width}x${reference.height}: another shape.`, 'Make the mask from the reference, uncropped.', 'WRONG_SHAPE');
    const { data } = resizeImage(picture, size.width, size.height);
    const mask = maskFromPixels(size.width, size.height, data);
    if (!mask.data.some(Boolean)) throw new CliError('The mask marks nothing as the subject.', 'Paint the subject white on black, or cut it out on a transparent ground.', 'INVALID_MASK');
    if (mask.data.every(Boolean)) throw new CliError('The mask marks the whole picture as the subject.', 'Paint the subject white on black, or cut it out on a transparent ground.', 'INVALID_MASK');
    return mask;
}

function withOutline(ground: Rgba, outline: Uint8Array): Rgba {
    const out: Rgba = { ...ground, data: new Uint8Array(ground.data) };
    outline.forEach((kind, i) => {
        if (kind === 1) out.data.set(INNER, i * 4);
    });
    outline.forEach((kind, i) => {
        if (kind === 2) fillRect(out, i % out.width, Math.floor(i / out.width), 2, 2, OUTER);
    });
    return out;
}

/** The reference in grey, what only one of the two covers in colour, and each difference's number where it is. */
function withDifference(ground: Rgba, wanted: SubjectMask, model: SubjectMask, { differences }: MaskComparison, scale: number): Rgba {
    const out: Rgba = { ...ground, data: new Uint8Array(ground.data) };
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
