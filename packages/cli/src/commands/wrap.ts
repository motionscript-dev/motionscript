import fs from 'node:fs';
import path from 'node:path';
import { colourGlb, stageBrightness3D, Stage3DError, wrapStage3D, type StageBrightness3D, type StageBrightnessOptions3D, type StagePicture3D, type StageWrap3D } from '@motionscript/runtime';
import { encodeJpeg, encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { drawn } from '../drawn.js';
import { CliError, type Outcome } from '../output.js';
import { readPhotos } from '../photos.js';
import { withEngine, type EngineSession } from '../session.js';
import { momentOf, subjectFlags, withStage } from '../stage.js';
import { fileName } from './review.js';

const USAGE = 'motionscript wrap video.json --camera points.camera.json';

export async function wrap(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const names = (value: string | undefined) => value?.split(',').map((name) => name.trim()).filter(Boolean);
    const any = (n: number) => n >= 0;
    if (flags.camera === undefined) throw new CliError('wrap needs the solved cameras of the photos.', `${USAGE}: what \`camera\` wrote, each photo with its \`file\``, 'INVALID_OPTION');
    const options = {
        ...subjectFlags(ctx),
        photos: readPhotos(ctx, 'wrap', USAGE),
        only: names(flags.only),
        skip: names(flags.skip),
        size: numberFlag(flags.size, 'size', (n) => n >= 256 && n <= 8192),
        light: numberFlag(flags.light, 'light', (n) => n >= 0 && n <= 1),
        relief: numberFlag(flags.relief, 'relief', any),
        scale: numberFlag(flags.scale, 'scale'),
    };
    let tried = 1;
    return withEngine(ctx, (session) => withStage(ctx, session, async (stage) => {
        const { tiled, models, sheet, report, text } = await wrapStage3D(stage, options);
        const moment = flags.component === undefined ? await momentOf(session, stage) : null;
        const { publicDir, root } = session.project, name = fileName(flags.name ?? flags.component ?? flags.node ?? stage.id), dir = path.join(publicDir, 'wraps', name), folder = `wraps/${name}`;
        const out = path.resolve(cwd, flags.out ?? path.join(root, 'out', 'wrap', `${name}.png`)), files: string[] = [], lines = linesFor(folder, report);
        const write = (file: string, data: Uint8Array) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); files.push(file); };
        const jpeg = (picture: StagePicture3D) => encodeJpeg(picture.data, picture.width, picture.height, 93);
        write(out, encodePng(sheet.data, sheet.width, sheet.height));
        if (tiled) {
            write(path.join(dir, 'color.jpg'), jpeg(tiled.color));
            write(path.join(dir, 'map.png'), encodePng(tiled.map.data, tiled.map.width, tiled.map.height));
        }
        const both = models.filter(({ node }) => report.meshes.some((mesh) => mesh.model && mesh.node === node)).map(({ node }) => `${node} needs both, \`src\` and \`parts\`: some of its meshes have UVs in which every spot has its own place, and some have not.`);
        for (const { src, node, pictures } of models) {
            const from = path.join(publicDir, src), file = `${path.basename(src, path.extname(src))}.glb`;
            if (/^[a-z]+:/.test(src) || !fs.existsSync(from)) throw new CliError(`${src} is not a file of this project.`, 'Put the model file into the public folder', 'FILE_NOT_FOUND');
            const made = new Map([...new Set(pictures.values())].map((picture) => [picture, jpeg(picture)]));
            write(path.join(dir, file), colourGlb(fs.readFileSync(from), new Map([...pictures].map(([key, picture]) => [key, made.get(picture)!]))));
            lines.push(`src: "${folder}/${file}"  // ${node}, in place of "${src}"`);
        }
        return drawn(ctx, session, {
            json: { sheet: out, files: files.slice(1), lines, ...report, notes: [...report.notes, ...both], ...(moment && { time: moment.time, track: moment.track }) },
            text: [...files, ...(moment ? [`${moment.text}${tried > 1 ? ` Of the last frames of ${tried} shots, this one's light is nearest the photos'.` : ''}`] : []), ...text, ...(report.dim && moment ? ['`--at` names the moment whose light counts: `--at 0.5s`.'] : []), ...(flags.component !== undefined && report.brightness !== 1 ? ['`brightness` was measured in the light this command shows a component in. Without --component it is measured in the light of the document.'] : []), 'In the model, in place of what it has there (keep a prop of the component where a number came from one):', ...lines.map((line) => `  ${line}`), ...both].join('\n'),
        });
    }, async () => {
        const nearest = await nearestShot(session, flags.stage, options);
        tried = nearest.tried;
        return nearest.frame;
    }), { withoutDocument: flags.component !== undefined });
}

/** The last frame of the shot whose stage draws the model nearest as bright as the photos show it; the document's last one unless another is clearly nearer. */
async function nearestShot({ engine, document }: EngineSession, stage: string | undefined, options: StageBrightnessOptions3D): Promise<{ frame: number | null; tried: number }> {
    const { totalFrames, tracks } = await engine.timeline({ document });
    const frames = [...new Set([...tracks.filter(({ kind }) => kind !== 'audio').map(({ end }) => Math.min(end, totalFrames) - 1), totalFrames - 1])].filter((frame) => frame >= 0).sort((a, b) => b - a);
    if (frames.length < 2) return { frame: null, tried: 1 };
    const shots: ({ frame: number } & StageBrightness3D)[] = [];
    for (const frame of frames) {
        try {
            const found = await engine.withStage3D({ document, stage, frame }, (open) => stageBrightness3D(open, options));
            // Elsewhere the model would not be where the cameras look.
            if (found && (shots.length === 0 || standsAlike(found.bounds, shots[0].bounds))) shots.push({ frame, ...found });
        } catch (error) {
            // A shot without the stage or the model.
            if (!(error instanceof Stage3DError)) throw error;
        }
    }
    if (shots.length === 0) return { frame: null, tried: 1 };
    const off = ({ brightness }: StageBrightness3D) => Math.abs(Math.log(brightness)), best = shots.reduce((a, b) => (off(b) < off(a) - 0.1 ? b : a));
    return { frame: best.frame, tried: shots.length };
}

function standsAlike(a: StageBrightness3D['bounds'], b: StageBrightness3D['bounds']): boolean {
    const axes = ['x', 'y', 'z'] as const, size = Math.hypot(...axes.map((k) => b.max[k] - b.min[k]));
    return axes.every((k) => Math.abs(a.min[k] - b.min[k]) < 0.02 * size && Math.abs(a.max[k] - b.max[k]) < 0.02 * size);
}

/** What to write in the component. */
function linesFor(folder: string, { meshes, brightness }: StageWrap3D['report']): string[] {
    if (meshes.length === 0) return [];
    return [`const wrap = { color: "${folder}/color.jpg", map: "${folder}/map.png"${brightness === 1 ? '' : `, brightness: ${brightness}`} };`, ...meshes.map(({ node, model, parts: taken, left }) => {
        const made = ({ piece, material }: (typeof taken)[number]) => `Mat.wrapped({ ...wrap${[...(piece > 0 ? [['piece', piece] as const] : []), ...Object.entries(material)].map(([key, value]) => `, ${key}: ${written(value)}`).join('')} })`;
        const rest = taken.find(({ name }) => name === '');
        // A part that is as the rest needs no word of its own.
        const own = taken.filter((part) => part.name !== '' && !(rest && made(part) === made(rest) && part.computed.length === 0));
        const parts = [...own.map((part) => `${keyed(part.name)}: ${made(part)}`), ...(left.length > 0 ? [`/* ${left.join(', ')} as they are */`] : [])];
        const computed = taken.filter((part) => part.computed.length > 0).map(({ name }) => name || node);
        const notes = [
            ...(meshes.length > 1 || model ? [node] : []), ...(rest && left.length > 0 ? [`write ${left.join(', ')} out in full: there is no material below them to take from`] : []),
            ...(computed.length > 0 ? [`add the \`maps\` that ${computed.join(', ')} had`] : []),
        ];
        return `${[...(rest ? [`material: ${made(rest)}`] : []), ...(parts.length > 0 ? [`parts: { ${parts.join(', ')} }`] : [])].join(', ')}${notes.length > 0 ? `  // ${notes.join('; ')}` : ''}`;
    })];
}

const keyed = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

/** A value as code. */
function written(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(written).join(', ')}]`;
    if (typeof value === 'object' && value !== null) return `{ ${Object.entries(value).filter(([, v]) => v !== undefined).map(([key, v]) => `${keyed(key)}: ${written(v)}`).join(', ')} }`;
    return JSON.stringify(value);
}
