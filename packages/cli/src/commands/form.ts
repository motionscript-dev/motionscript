import fs from 'node:fs';
import path from 'node:path';
import { formOfPhotos3D } from '@motionscript/runtime';
import { encodePng } from '@motionscript/server';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { readPhotos } from '../photos.js';
import { resolveProject } from '../project.js';
import { withEngine } from '../session.js';
import { readJson, withStage } from '../stage.js';
import { fileName } from './review.js';

const USAGE = 'motionscript form --camera points.camera.json';

export async function form(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    if (flags.camera === undefined) throw new CliError('form needs the solved cameras of the photos.', `${USAGE}: what \`camera\` wrote, each photo with its \`file\` and \`outline\``, 'INVALID_OPTION');
    const source = path.resolve(cwd, flags.camera), json = readJson(source), photos = readPhotos(ctx, 'form', USAGE);
    const triangles = numberFlag(flags.triangles, 'triangles', (n) => Number.isInteger(n) && n >= 1000 && n <= 2_000_000);
    const scale = numberFlag(flags.scale, 'scale'), start = flags.start === undefined ? undefined : await startOf(ctx, flags.start);
    const detail = flags.detail === undefined ? undefined : boxOf(flags.detail);
    const { root, publicDir } = resolveProject(cwd, undefined, true), name = fileName(flags.name ?? path.basename(source).replace(/(\.camera)?\.json$/i, '')), began = performance.now();
    const made = await formOfPhotos3D({
        photos, start, detail, scale, triangles, body: Boolean(flags.body), marks: marksOf(json),
        onStep: (what, done) => ctx.io.err(`form: ${String(Math.round(done * 100)).padStart(3)}% after ${Math.round((performance.now() - began) / 1000)} s: ${what}`),
    });
    const model = path.join(publicDir, 'forms', `${name}.glb`), sheet = path.resolve(cwd, flags.out ?? path.join(root, 'out', 'form', `${name}.png`)), cameras = path.join(path.dirname(source), `${name}.form.camera.json`);
    const write = (file: string, data: Uint8Array | string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
    write(sheet, encodePng(made.sheet.data, made.sheet.width, made.sheet.height));
    write(model, made.glb(encodePng(made.relief.data, made.relief.width, made.relief.height), name));
    write(cameras, `${JSON.stringify(corrected(json, made.cameras), null, 2)}\n`);
    const src = `forms/${name}.glb`;
    return {
        json: { sheet, model, cameras, src, ...made.report },
        text: [
            sheet, model, cameras, ...made.text,
            `Show it with a model3d node, src: "${src}".`,
            `The cameras belong to it as corrected: go on with --camera ${path.relative(cwd, cameras) || cameras}, in \`compare\` and to lay the photos on it with \`wrap\`.`,
        ].join('\n'),
    };
}

/** Two opposite corners, in whichever order. */
function boxOf(text: string): { min: [number, number, number]; max: [number, number, number] } {
    const n = text.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
    if (n.length !== 6 || n.some((v) => !Number.isFinite(v)) || [0, 1, 2].some((c) => n[c] === n[c + 3])) throw new CliError(`--detail ${text} is not a box.`, 'Give two opposite corners of a box around the part, in the units of the cameras: --detail x0,y0,z0,x1,y1,z1', 'INVALID_OPTION');
    const of = (pick: (a: number, b: number) => number) => [0, 1, 2].map((c) => pick(n[c], n[c + 3])) as [number, number, number];
    return { min: of(Math.min), max: of(Math.max) };
}

/** A .glb file, or what a 3D component draws. */
async function startOf(ctx: Context, start: string): Promise<Uint8Array> {
    const file = path.resolve(ctx.inv.cwd, start);
    if (/\.glb$/i.test(start)) {
        if (!fs.existsSync(file)) throw new CliError(`${file} does not exist.`, undefined, 'NO_FILE');
        return fs.readFileSync(file);
    }
    if (/[./\\]/.test(start)) throw new CliError(`--start ${start} is neither a .glb file nor the key of a component.`, 'Name one of the two: --start bust or --start bust.glb', 'INVALID_OPTION');
    const inner: Context = { ...ctx, inv: { ...ctx.inv, positionals: [], flags: { cwd: ctx.inv.flags.cwd, software: ctx.inv.flags.software, component: start } } };
    return withEngine(inner, (session) => withStage(inner, session, async (stage) => stage.glb({ omit: stage.backdrops }).bytes), { withoutDocument: true });
}

interface Point { at?: { x: number; y: number; z: number }; marks?: { photo: string; pixel: [number, number]; wrong?: boolean }[] }

function marksOf(json: Record<string, unknown>) {
    return ((Array.isArray(json.points) ? json.points : []) as Point[]).flatMap(({ at, marks = [] }) => {
        const fit = marks.filter((mark) => !mark.wrong);
        return at && typeof at.x === 'number' && fit.length > 1 ? [{ at, pixels: Object.fromEntries(fit.map(({ photo, pixel }) => [photo, pixel])) }] : [];
    });
}

/** The cameras file with the cameras and outlines the form belongs to. */
function corrected(json: Record<string, unknown>, cameras: Awaited<ReturnType<typeof formOfPhotos3D>>['cameras']): Record<string, unknown> {
    const of = (photo: string) => cameras.find((camera) => camera.photo === photo);
    return {
        photos: (json.photos as { name: string }[]).filter(({ name }) => of(name)).map((photo) => ({ ...photo, ...(of(photo.name)!.outline && { outline: of(photo.name)!.outline }) })),
        cameras: (json.cameras as { photo: string }[]).filter(({ photo }) => of(photo)).map((camera) => ({ ...camera, camera: of(camera.photo)!.camera })),
    };
}
