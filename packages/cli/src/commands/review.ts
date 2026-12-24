import fs from 'node:fs';
import path from 'node:path';
import { outlineOf, partsBounds3D, partsOutline3D, reviewCameras3D, REVIEW_ANGLES_3D, type Box3 } from '@motionscript/core';
import { encodePng, resizeImage, type ServerPicture } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
import { blank, composeSheet, drawText, SHEET_GAP } from '../sheet.js';
import { describePart, round, sizeOf, subjectNotes, subjectOf, withStage } from '../stage.js';

const COLUMNS = 4;
const SHEET_WIDTH = 1500;
const OVERSAMPLE = 2;
/** What each flat view faces, so a side is never taken for its mirror. */
const LABELS: Record<string, string> = { front: 'FRONT (FROM +Z)', back: 'BACK (FROM -Z)', left: 'LEFT (FROM -X)', right: 'RIGHT (FROM +X)', top: 'TOP (FRONT IS DOWN)', 'three-quarter': 'THREE-QUARTER' };

/** `--target 0,1,0`. */
function pointFlag(value: string | undefined): [number, number, number] | undefined {
    if (value === undefined) return undefined;
    const point = value.split(',').map(Number);
    if (point.length !== 3 || !point.every(Number.isFinite)) throw new CliError(`--target must be three numbers like 0,1.5,0 (got ${JSON.stringify(value)}).`, undefined, 'INVALID_OPTION');
    return point as [number, number, number];
}

export async function review(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const point = pointFlag(flags.target);
    const span = numberFlag(flags.span, 'span');
    const scale = numberFlag(flags.scale, 'scale') ?? 1;
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const subject = subjectOf(ctx, stage);
        const box = closeUp(subject.bounds, point, span);
        const [w, h, d] = sizeOf(box);
        // As flat as it goes without the flat views losing size: they are as wide as the widest side either way.
        const aspect = Math.min(1.6, Math.max(1, Math.max(w, d) / Math.max(h, d, 1e-6)));
        const width = Math.round(((SHEET_WIDTH - SHEET_GAP) / COLUMNS - SHEET_GAP) * scale);
        const height = Math.round(width / aspect);
        const cameras = reviewCameras3D(box, width / height, partsBounds3D(subject.parts)!, point || span ? undefined : partsOutline3D(subject.parts));
        const look = flags.real ? 'real' as const : 'clay' as const;
        const picture = async (name: typeof REVIEW_ANGLES_3D[number], as: 'real' | 'clay' | 'wireframe') => {
            const view = { camera: cameras[name], width: width * OVERSAMPLE, height: height * OVERSAMPLE, omit: subject.omit };
            const drawn = await stage.render({ ...view, look: as, plain: true });
            // One clay over everything hides where a window meets its wall, so each edge is drawn in.
            if (as === 'clay') {
                const flat = { ...view, antialias: false };
                darken(drawn, outlineOf({ ...view, parts: (await stage.render({ ...flat, look: 'parts' })).data, normals: (await stage.render({ ...flat, look: 'normals' })).data }).outline);
            }
            const small = resizeImage(drawn, width, height);
            return { width, height, data: new Uint8Array(small.data) };
        };

        const frames = [];
        for (const name of REVIEW_ANGLES_3D) frames.push({ name: name as string, label: LABELS[name], image: await picture(name, look) });
        frames.push({ name: 'wireframe', label: 'WIREFRAME', image: await picture('three-quarter', 'wireframe') });

        const front = cameras.front as { frustumHeight: number };
        const size = sizeOf(subject.bounds);
        const card = blank(width, height, [36, 36, 41]);
        const lines = [
            flags.node ?? flags.component ?? stage.id,
            '',
            `W ${size[0]}  (X)`, `H ${size[1]}  (Y)`, `D ${size[2]}  (Z)`,
            '',
            `${subject.parts.length} OBJECT${subject.parts.length === 1 ? '' : 'S'}`,
            ...(subject.backdrops.length > 0 ? [`${subject.backdrops.length} BACKDROP${subject.backdrops.length === 1 ? '' : 'S'} HIDDEN`] : []),
            ...(point || span ? ['CLOSE-UP'] : []),
        ];
        lines.forEach((line, i) => drawText(card, line, 14, 14 + i * 22, { width: width - 28 }));
        const { sheet, cells } = composeSheet([...frames, { image: card, label: `FRAME ${stage.frame}` }], COLUMNS);

        const file = path.resolve(cwd, flags.out ?? path.join(session.project.root, 'out', 'review', `${fileName(flags.node ?? flags.component ?? stage.id)}.png`));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, encodePng(sheet.data, sheet.width, sheet.height));
        const notes = subjectNotes(stage, subject);
        const glb = flags.glb === undefined ? undefined : path.resolve(cwd, flags.glb);
        if (glb) {
            const model = stage.glb({ omit: subject.omit });
            fs.mkdirSync(path.dirname(glb), { recursive: true });
            fs.writeFileSync(glb, model.bytes);
            if (model.left.length > 0) notes.push(`Not in ${path.basename(glb)}: ${model.left.join(', ')}.`);
        }
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: {
                file,
                ...(glb && { glb }),
                width: sheet.width,
                height: sheet.height,
                stage: stage.id,
                frame: stage.frame,
                look,
                size: { width: size[0], height: size[1], depth: size[2] },
                bounds: { min: Object.values(subject.bounds.min).map((v) => round(v)), max: Object.values(subject.bounds.max).map((v) => round(v)) },
                /** Of the five flat views. */
                pixelsPerUnit: round(height / front.frustumHeight),
                views: frames.map(({ name }, i) => ({ name, ...cells[i], camera: cameras[(name === 'wireframe' ? 'three-quarter' : name) as keyof typeof cameras] })),
                nodes: nodesOf(subject.parts),
                backdrops: subject.backdrops.map(describePart),
                notes,
                messages: session.messages,
            },
            text: [
                file,
                ...(glb ? [glb] : []),
                `${size[0]} wide (x), ${size[1]} high (y), ${size[2]} deep (z), ${subject.parts.length} object${subject.parts.length === 1 ? '' : 's'}, frame ${stage.frame}.`,
                ...notes,
            ].join('\n'),
        };
    }), { withoutDocument: flags.component !== undefined });
}

function darken(picture: ServerPicture, outline: Uint8Array): void {
    outline.forEach((kind, i) => {
        if (kind > 0) for (let c = 0; c < 3; c++) picture.data[i * 4 + c] *= 0.4;
    });
}

/** `span` units around `point`, or what of the whole there is to see. */
function closeUp(box: Box3, point: [number, number, number] | undefined, span: number | undefined): Box3 {
    if (!point && span === undefined) return box;
    const [x, y, z] = point ?? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
    const half = span !== undefined ? [span / 2, span / 2, span / 2] : sizeOf(box).map((v) => v / 2);
    return { min: { x: x - half[0], y: y - half[1], z: z - half[2] }, max: { x: x + half[0], y: y + half[1], z: z + half[2] } };
}

/** Each node that draws, with the box of what it and the nodes inside it draw. */
function nodesOf(parts: Parameters<typeof partsBounds3D>[0]) {
    return [...new Set(parts.flatMap((part) => part.nodes))].map((id) => {
        const own = parts.filter((part) => part.nodes.includes(id));
        const box = partsBounds3D(own);
        return { id, parts: own.length, size: box && sizeOf(box), centre: box && (['x', 'y', 'z'] as const).map((k) => round((box.min[k] + box.max[k]) / 2)) };
    });
}

export function fileName(name: string): string {
    return name.replace(/[^a-z0-9.-]+/gi, '_') || 'stage';
}
