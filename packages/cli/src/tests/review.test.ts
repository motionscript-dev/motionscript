import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyMatrix4, invert4, transformMatrix4 } from '@motionscript/core';
import { encodePng } from '@motionscript/server';
import { decodePng } from '../png.js';
import { probeEnvironment } from '@motionscript/server/doctor';
import { main } from '../cli.js';
import { pixelOf } from './png.js';

/** `review`, `camera`, `compare`, `form` and `wrap`, as an agent runs them. The pictures need a GPU adapter. */

const SOFTWARE = process.platform !== 'darwin' ? ['--software'] : [];
let dir: string;
let canRender = false;

async function run(...args: string[]): Promise<{ code: number; json: any; text: string }> {
    const lines: string[] = [];
    const code = await main([...args, '--cwd', dir, '--json'], { out: (t) => lines.push(t), err: () => {} }, { ...process.env, MOTIONSCRIPT_HOME: dir });
    return { code, json: JSON.parse(lines.join('')), text: lines.join('') };
}

const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));

/** A ground, and on it a 2 by 1 by 1 block and a tower 3 high to its right, seen square-on from the front. */
function stage(tower = 3) {
    const block = (id: string, size: number[], at: number[], order: number) => ({ id, type: 'box3d', parentId: 'stage', layerOrder: order, props: { width: size[0], height: size[1], depth: size[2], position: at, fill: '#cc4444' } });
    return {
        kind: 'project', name: 'p', fps: 30, viewport: { width: 400, height: 300 },
        tracks: [{
            id: 't', duration: 1, clip: {
                kind: 'composition', duration: 1, commands: [], nodes: [
                    { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 400, height: 300, orbit: 90, elevation: 0, distance: 12, fov: 30, target: [0, 1.5, 0] } },
                    block('ground', [30, 0.1, 30], [0, -0.05, 0], 0), block('block', [2, 1, 1], [-1, 0.5, 0], 1), block('tower', [1, tower, 1], [0.5, tower / 2, 0], 2),
                ],
            },
        }],
    };
}

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-review-'));
    canRender = (await probeEnvironment({ softwareRender: SOFTWARE.length > 0 })).stills;
    if (!canRender) console.warn('review and compare tests skipped: no GPU adapter');
    write('video.json', stage());
    write('short.json', stage(2));
}, 60_000);

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('review', () => {
    it('puts seven angles and a wireframe on one sheet, framed by the model and not its ground', async (context) => {
        if (!canRender) context.skip();
        const { code, json } = await run('review', ...SOFTWARE);
        expect(code).toBe(0);
        expect(json.views.map((v: { name: string }) => v.name)).toEqual(['front', 'back', 'left', 'right', 'top', 'bottom', 'three-quarter', 'wireframe']);
        expect(json.size).toEqual({ width: 3, height: 3, depth: 1 });
        expect(json.backdrops).toMatchObject([{ node: 'ground' }]);
        expect(json.width).toBe(1127);
        // The tower stands right of the middle from the front and left of it from behind; above the block there is only paper.
        const [front, back] = json.views;
        const up = (view: typeof front, x: number) => pixelOf(json.file, Math.round(view.x + view.w / 2 + x * json.pixelsPerUnit), Math.round(view.y + view.h / 2 - json.pixelsPerUnit));
        expect(up(front, 1)[0]).toBeLessThan(230);
        expect(up(front, -1)[0]).toBe(255);
        expect(up(back, -1)[0]).toBeLessThan(230);
        expect(up(back, 1)[0]).toBe(255);
    });

    it('writes the model\'s meshes as a GLB', async (context) => {
        if (!canRender) context.skip();
        const { json } = await run('review', '--glb', 'out/model.glb', ...SOFTWARE);
        expect(json.glb).toBe(path.join(dir, 'out/model.glb'));
        const bytes = fs.readFileSync(json.glb);
        const scene = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString()) as { nodes: { name: string }[] };
        expect(scene.nodes.map((n) => n.name)).toEqual(['block', 'tower']);
    });

    it('keeps to a node, and names the nodes there are when it is not one', async (context) => {
        if (!canRender) context.skip();
        const { json } = await run('review', '--node', 'tower', '--real', '--out', 'tower.png', ...SOFTWARE);
        expect(json).toMatchObject({ file: path.join(dir, 'tower.png'), look: 'real', size: { width: 1, height: 3, depth: 1 } });
        const wrong = await run('review', '--node', 'steeple', ...SOFTWARE);
        expect(wrong.code).toBe(1);
        expect(wrong.json.error).toMatchObject({ code: 'UNKNOWN_NODE' });
        expect(wrong.json.error.fix).toContain('tower');
    });

    it('reviews a component in a folder with no document', async (context) => {
        if (!canRender) context.skip();
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-review-empty-'));
        try {
            const lines: string[] = [];
            const code = await main(['review', '--component', 'box3d', '--cwd', empty, '--json', ...SOFTWARE], { out: (t) => lines.push(t), err: () => {} });
            expect(code).toBe(0);
            expect(fs.existsSync(JSON.parse(lines[0]).file)).toBe(true);
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
    });
});

describe('camera', () => {
    const truth = transformMatrix4({ position: { x: 4, y: 3, z: 9 }, rotation: { x: -14, y: 22, z: 0, order: 'YXZ' } }, null);
    const pixel = ([x, y, z]: number[]) => {
        const v = applyMatrix4(invert4(truth)!, { x, y, z });
        const f = 600 / Math.tan((40 * Math.PI) / 360);
        return [800 - (f * v.x) / v.z, 600 + (f * v.y) / v.z];
    };
    const at = [[-2, 0, 0.5], [0, 0, 0.5], [0, 1, 0.5], [-2, 1, 0.5], [1, 3, 0.5], [1, 3, -0.5], [1, 0, 0.5], [-2, 1, -0.5]];
    const points = at.map((p, i) => ({ name: `p${i}`, at: p, pixel: pixel(p) }));

    it('writes the camera, with each pair\'s error', async () => {
        write('points.json', { size: [1600, 1200], points, within: 0 });
        const { code, json } = await run('camera', 'points.json');
        expect(code).toBe(0);
        expect(json.file).toBe(path.join(dir, 'points.camera.json'));
        const [solved] = json.cameras;
        expect(solved.position.x).toBeCloseTo(4, 0);
        expect(Math.abs(solved.fov - 40)).toBeLessThan(solved.within.fov);
        expect(json.error.mean).toBeLessThan(0.5);
        expect(JSON.parse(fs.readFileSync(json.file, 'utf8')).cameras).toEqual(json.cameras);
    });

    it('solves several photos whose files say their sizes, and names those from where it writes', async () => {
        fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
        for (const name of ['front', 'side']) fs.writeFileSync(path.join(dir, 'photos', `${name}.png`), encodePng(new Uint8Array(160 * 120 * 4).fill(255), 160, 120));
        const small = ([x, y]: number[]) => [x / 10, y / 10];
        write('photos/two.json', { photos: [{ name: 'front', file: 'front.png' }, { name: 'side', file: 'side.png' }], within: 0, points: points.map(({ pixel: p, ...point }) => ({ ...point, pixels: { front: small(p), side: small(p) } })) });
        const { json } = await run('camera', 'photos/two.json', '--out', 'two.camera.json');
        expect(json.photos).toMatchObject([{ name: 'front', file: path.join('photos', 'front.png'), width: 160, height: 120 }, { name: 'side' }]);
        expect(json.cameras).toHaveLength(2);
    });

    it('names the pairs that do not fit', async () => {
        const swapped = points.map((p) => ({ ...p }));
        [swapped[0].pixel, swapped[4].pixel] = [swapped[4].pixel, swapped[0].pixel];
        write('swapped.json', { size: { width: 1600, height: 1200 }, points: swapped, within: 0 });
        const { json } = await run('camera', 'swapped.json');
        expect(json.swapped).toEqual([{ photo: 'photo', names: ['p0', 'p4'] }]);
    });

    it('enlarges a part of a photo under its own pixels, with the marks made in it', async () => {
        const shade = new Uint8Array(160 * 120 * 4).fill(255);
        for (let i = 0; i < shade.length; i += 4) shade[i] = shade[i + 1] = shade[i + 2] = 90;
        fs.writeFileSync(path.join(dir, 'plain.png'), encodePng(shade, 160, 120));
        const bare = await run('camera', 'plain.png', '--region', '40,30,60,40');
        expect(bare.json).toMatchObject({ file: path.join(dir, 'out', 'look', 'plain.png'), region: { x: 40, y: 30, width: 60, height: 40 } });
        expect(bare.json.zoom).toBeGreaterThan(5);
        const before = fs.readFileSync(bare.json.file);
        const several = await run('camera', 'plain.png', '--region', 'left ear:40,30,60,40 0,0,20,20; tail:100,50,30,40', '--out', 'parts.png');
        expect(several.json.parts.map(({ name, region: { x, y } }: { name: string; region: { x: number; y: number } }) => [name, x, y])).toEqual([['left ear', 40, 30], ['2', 0, 0], ['tail', 100, 50]]);
        for (const wrong of ['1,2,3', 'ear:1,2,3,4 tail', '1,2,3,4,5']) expect((await run('camera', 'plain.png', '--region', wrong)).json.error.code).toBe('INVALID_OPTION');

        write('marks.json', { photos: [{ name: 'front', file: 'plain.png' }, { name: 'side', file: 'plain.png' }], points: [{ name: 'ear', pixels: { front: [70, 50] } }] });
        const marked = await run('camera', 'marks.json', '--photo', 'front', '--region', '40,30,60,40');
        expect(fs.readFileSync(marked.json.file).equals(before)).toBe(false);
        expect((await run('camera', 'marks.json', '--photo', 'back')).json.error.code).toBe('INVALID_OPTION');
    });

    it('refines a rough outline on the photo, and draws it over it', async () => {
        // A light square of 60 on dark, traced 4 px too large.
        const data = new Uint8Array(160 * 120 * 4).fill(255);
        for (let i = 0; i < 160 * 120; i++) { const x = i % 160, y = Math.floor(i / 160), v = x >= 50 && x < 110 && y >= 30 && y < 90 ? 210 : 60; data.set([v, v, v], i * 4); }
        fs.writeFileSync(path.join(dir, 'square.png'), encodePng(data, 160, 120));
        const rough = [[[46, 26], [114, 26], [114, 94], [46, 94]]];
        const file = { file: 'square.png', within: 0, rough, points: points.map((point) => ({ ...point, pixel: point.pixel.map((v) => v / 10) })) };
        write('rough.json', file);
        const { json } = await run('camera', 'rough.json');
        const [{ outline: [ring], rough: left }] = json.photos;
        const ends = (axis: number) => [Math.min(...ring.map((p: number[]) => p[axis])), Math.max(...ring.map((p: number[]) => p[axis]))];
        [...ends(0), ...ends(1)].forEach((v, i) => expect(Math.abs(v - [50, 110, 30, 90][i])).toBeLessThan(1.5));
        expect(left).toBeUndefined();
        const seen = await run('camera', 'rough.json', '--region', '40,20,80,80'), bare = await run('camera', 'square.png', '--region', '40,20,80,80', '--out', 'bare.png');
        expect(fs.readFileSync(seen.json.file).equals(fs.readFileSync(bare.json.file))).toBe(false);
        write('both.json', { ...file, outline: rough });
        expect((await run('camera', 'both.json')).json.error.code).toBe('INVALID_MASK');
    });

    it('refuses a file that is a list', async () => {
        write('list.json', points);
        const { code, json } = await run('camera', 'list.json');
        expect(code).toBe(1);
        expect(json.error.message).toContain('not a JSON object');
    });

    it.each([
        ['NO_SIZE', { points }, []],
        ['INVALID_POINT', { size: [10, 10], points: [{ pixel: [1], at: [0, 0, 0] }] }, []],
        ['TOO_FEW_POINTS', { size: [1600, 1200], points: points.slice(0, 3) }, []],
        ['INVALID_POINT', { size: [100, 100], points }, []],
        ['INVALID_OPTION', { size: [1600, 1200], points }, ['--fov', '200']],
    ])('refuses with %s, and says what to do', async (code, file, flags) => {
        write('bad.json', file);
        const { code: exit, json } = await run('camera', 'bad.json', ...flags);
        expect(exit).toBe(1);
        expect(json.error.code).toBe(code);
    });
});

describe('compare', () => {
    /** The stage's own picture as a mask: 300 px high at 12 units and 30 degrees, 46.65 px a unit at the faces' depth. */
    function mask(tower: number): string {
        const unit = 150 / (11.5 * Math.tan(Math.PI / 12));
        const data = new Uint8Array(400 * 300 * 4);
        for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
            const u = (x + 0.5 - 200) / unit, v = 1.5 - (y + 0.5 - 150) / unit;
            const on = (u > -2 && u < 0 && v > 0 && v < 1) || (u > 0 && u < 1 && v > 0 && v < tower);
            data.set([on ? 255 : 0, on ? 255 : 0, on ? 255 : 0, 255], (y * 400 + x) * 4);
        }
        const file = path.join(dir, `mask-${tower}.png`);
        fs.writeFileSync(file, encodePng(data, 400, 300));
        return file;
    }

    it('scores a model against its own outline as nearly whole, and says of a shorter one which part to change', async (context) => {
        if (!canRender) context.skip();
        const reference = mask(3);
        const same = await run('compare', '--reference', reference, '--mask', reference, ...SOFTWARE);
        expect(same.code).toBe(0);
        const [photo] = same.json.photos;
        expect(photo.comparison.overlap).toBeGreaterThan(0.97);
        expect(same.json).toMatchObject({ files: [path.join(dir, 'out', 'compare', 'mask-3.png')], frame: 29, track: 't' });
        expect(photo.panels.map((p: { name: string }) => p.name)).toEqual(['reference', 'render', 'outline', 'difference']);
        // The camera sees the block's top, which the mask leaves out: 2 of 142 px.
        expect(same.json.differences.every((d: { distance: number }) => d.distance < 0.06)).toBe(true);
        // The sheet shows the subject and a margin, and not the empty rest.
        expect(photo.region.width).toBeLessThan(250);
        const short = await run('compare', 'short.json', '--reference', reference, '--mask', reference, ...SOFTWARE);
        // 4 of the 5 square units.
        expect(short.json.photos[0].comparison.overlap).toBeGreaterThan(0.76);
        expect(short.json.photos[0].comparison.overlap).toBeLessThan(0.82);
        const [first] = short.json.differences;
        expect(first).toMatchObject({ node: 'tower', kind: 'missing', photos: [{ number: 1 }] });
        expect(first.distance).toBeGreaterThan(0.8);
        expect(first.distance).toBeLessThan(1.15);
        expect(first.by[1]).toBeGreaterThan(0.8);
        expect(first.text).toContain('too low');
    });

    it('moves a camera that is a little off to where the model fits, and leaves a wrong model wrong', async (context) => {
        if (!canRender) context.skip();
        const reference = mask(3);
        write('off.json', { orbit: 93, elevation: 1.5, distance: 12.5, target: [0.12, 1.42, 0], fov: 30 });
        const { json } = await run('compare', '--reference', reference, '--mask', reference, '--camera', 'off.json', ...SOFTWARE);
        const { moved, comparison } = json.photos[0];
        expect(moved.before).toBeLessThan(0.9);
        expect(moved.after).toBeGreaterThan(0.93);
        expect(comparison.overlap).toBe(moved.after);
        const kept = await run('compare', '--reference', reference, '--mask', reference, '--camera', 'off.json', '--no-fit', ...SOFTWARE);
        expect(kept.json.photos[0]).toMatchObject({ moved: null, comparison: { overlap: moved.before } });
        const short = await run('compare', 'short.json', '--reference', reference, '--mask', reference, '--camera', 'off.json', ...SOFTWARE);
        expect(short.json.photos[0].comparison.overlap).toBeLessThan(0.85);
        expect(short.json.differences[0]).toMatchObject({ node: 'tower', kind: 'missing' });
    }, 30_000);

    it('takes the photos of a camera file, and makes one list of them', async (context) => {
        if (!canRender) context.skip();
        mask(3);
        const camera = { type: 'perspective', position: { x: 0, y: 1.5, z: 12 }, target: { x: 0, y: 1.5, z: 0 }, fov: 30 };
        const names = ['one', 'two'];
        write('two.camera.json', {
            photos: names.map((name) => ({ name, file: 'mask-3.png', mask: 'mask-3.png' })),
            cameras: names.map((photo) => ({ photo, size: { width: 400, height: 300 }, camera, within: { direction: 2, distance: 0.5 }, stage: { distance: 12 } })),
        });
        const { code, json } = await run('compare', 'short.json', '--camera', 'two.camera.json', '--region', 'all', ...SOFTWARE);
        expect(json.error).toBeUndefined();
        expect(code).toBe(0);
        expect(json.files.map((file: string) => path.basename(file))).toEqual(['one.png', 'two.png']);
        expect(json.photos[0].region).toEqual({ x: 0, y: 0, width: 400, height: 300 });
        expect(json.differences[0].photos.map((p: { photo: string }) => p.photo)).toEqual(['one', 'two']);
        const one = await run('compare', 'short.json', '--camera', 'two.camera.json', '--photo', 'two', ...SOFTWARE);
        expect(one.json.photos.map((p: { name: string }) => p.name)).toEqual(['two']);
    }, 30_000);

    it('takes a camera by a stage\'s props, and shows no score without a mask', async (context) => {
        if (!canRender) context.skip();
        write('front.json', { orbit: 60, elevation: 10, distance: 14, target: [0, 1, 0], fov: 30 });
        const { json } = await run('compare', '--reference', mask(3), '--camera', 'front.json', '--node', 'tower', ...SOFTWARE);
        expect(json.photos[0].comparison).toBeNull();
        expect(json.photos[0].camera).toMatchObject({ type: 'perspective', distance: 14 });
        expect(json.photos[0].panels).toHaveLength(3);
    });

    it('takes the subject traced as an outline', async (context) => {
        if (!canRender) context.skip();
        const unit = 150 / (11.5 * Math.tan(Math.PI / 12)), at = (x: number, y: number) => [200 + x * unit, 150 - (y - 1.5) * unit];
        write('outline.json', { outline: [[at(-2, 0), at(1, 0), at(1, 3), at(0, 3), at(0, 1), at(-2, 1)]] });
        const { json } = await run('compare', '--reference', mask(3), '--mask', 'outline.json', ...SOFTWARE);
        expect(json.photos[0].comparison.overlap).toBeGreaterThan(0.97);
        write('open.json', { outline: [[1, 2], [3, 4]] });
        expect((await run('compare', '--reference', mask(3), '--mask', 'open.json')).json.error.code).toBe('INVALID_MASK');
    });

    it('judges nothing where a photo says that something hides the subject', async (context) => {
        if (!canRender) context.skip();
        const reference = mask(3), unit = 150 / (11.5 * Math.tan(Math.PI / 12)), top = 150 - 1.6 * unit;
        const right = [200, top, 1.2 * unit, 1.1 * unit];
        write('hidden.camera.json', { photos: [{ name: 'one', file: 'mask-3.png', mask: 'mask-3.png', hidden: [right] }], cameras: [{ photo: 'one', size: { width: 400, height: 300 }, camera: { type: 'perspective', position: { x: 0, y: 1.5, z: 12 }, target: { x: 0, y: 1.5, z: 0 }, fov: 30 }, within: { direction: 2, distance: 0.5 }, stage: { distance: 12 } }] });
        // The tower that is a unit short is short where nobody can see.
        const short = await run('compare', 'short.json', '--camera', 'hidden.camera.json', '--out', 'behind', ...SOFTWARE);
        expect(short.json.files).toEqual([path.join(dir, 'behind', 'one.png')]);
        expect(short.json.photos[0].comparison.overlap).toBeGreaterThan(0.95);
        expect(short.json.differences.filter((d: { distance: number }) => d.distance > 0.1)).toEqual([]);
        const refusal = async (...args: string[]) => (await run('compare', '--reference', reference, ...args)).json.error;
        write('in-front.json', { outline: [[[1, 2], [3, 4], [5, 9]]], hidden: [[1, 2, 3]] });
        expect(await refusal('--mask', 'in-front.json')).toMatchObject({ code: 'INVALID_MASK', message: expect.stringContaining('`hidden`') });
        expect(await refusal('--out', 'sheet.png')).toMatchObject({ code: 'INVALID_OPTION', fix: expect.stringContaining('folder') });
    });

    it('refuses what cannot be right', async (context) => {
        write('wide.camera.json', { size: { width: 1600, height: 900 }, camera: { type: 'perspective', position: { x: 0, y: 0, z: 5 }, fov: 40 } });
        const reference = mask(3), { json } = await run('compare', '--reference', reference, '--camera', 'wide.camera.json');
        expect(json.error.code).toBe('WRONG_SHAPE');
        const refusal = async (...args: string[]) => (await run('compare', ...args)).json.error.code;
        expect(await refusal()).toBe('INVALID_OPTION');
        expect(await refusal('--reference', 'gone.png')).toBe('NO_FILE');
        expect(await refusal('--reference', reference, '--region', '900,900,20,20')).toBe('INVALID_OPTION');
        fs.writeFileSync(path.join(dir, 'dot.png'), encodePng(new Uint8Array([255, 255, 255, 255]), 1, 1));
        expect(await refusal('--reference', 'dot.png')).toBe('INVALID_PICTURE');
        const flipped = new Uint8Array(400 * 300 * 4);
        for (let i = 0; i < 400 * 300; i++) { const v = i % 400 > 107 && i % 400 < 247 && i > 400 * 80 && i < 400 * 220 ? 0 : 255; flipped.set([v, v, v, 255], i * 4); }
        fs.writeFileSync(path.join(dir, 'flipped.png'), encodePng(flipped, 400, 300));
        expect(await refusal('--reference', reference, '--mask', 'flipped.png')).toBe('INVALID_MASK');
        if (!canRender) context.skip();
        expect((await run('compare', '--reference', reference, '--hide', 'block,tower,ground', ...SOFTWARE)).json.error).toMatchObject({ code: 'NOTHING_TO_SHOW', message: expect.stringContaining('`hide`') });
        expect(await refusal('--reference', reference, '--at', '99s', ...SOFTWARE)).toBe('INVALID_OPTION');
    });
});

describe('form', () => {
    /** A block 2 wide, 2 high and 1 deep, dark on light, square-on from the front and from its right side. */
    function photos(second = { x: 12, y: 0, z: 0 }): void {
        const taken = (name: string, half: number, position: object) => {
            const data = new Uint8Array(400 * 300 * 4);
            for (let i = 0; i < 400 * 300; i++) data.set(Math.abs((i % 400) - 199.5) < half && Math.abs(Math.floor(i / 400) - 149.5) < 50 ? [90, 70, 60, 255] : [220, 220, 215, 255], i * 4);
            fs.writeFileSync(path.join(dir, `${name}.png`), encodePng(data, 400, 300));
            const edge = half + 3;
            return { photo: { name, file: `${name}.png`, outline: [[[200 - edge, 97], [200 + edge, 97], [200 + edge, 203], [200 - edge, 203]]] }, camera: { photo: name, size: { width: 400, height: 300 }, camera: { type: 'perspective', position, lookAt: { x: 0, y: 0, z: 0 }, fov: 28 }, within: { direction: 0.1, distance: 0.01 }, stage: { distance: 12 } } };
        };
        const both = [taken('front', 50, { x: 0, y: 0, z: 12 }), taken('side', 25, second)];
        write('block.camera.json', { photos: both.map((b) => b.photo), cameras: both.map((b) => b.camera) });
    }

    it('gives the body of what stands too far apart to measure, a model file and the cameras it belongs to', async (context) => {
        photos();
        const { json } = await run('form', '--camera', 'block.camera.json', '--triangles', '4000');
        expect(json.error).toBeUndefined();
        expect(json).toMatchObject({ compared: false, measured: 0, rest: 'guess', src: 'forms/block.glb', model: path.join(dir, 'public/forms/block.glb'), cameras: path.join(dir, 'block.form.camera.json') });
        expect(json.bounds.max[0] - json.bounds.min[0]).toBeCloseTo(2, 0);
        expect(json.bounds.max[2] - json.bounds.min[2]).toBeCloseTo(1, 0);
        expect(fs.existsSync(json.sheet)).toBe(true);
        const written = JSON.parse(fs.readFileSync(json.cameras, 'utf8'));
        // Drawn 3 px too wide, and moved to the edge.
        expect(Math.max(...written.photos[0].outline[0].map(([x]: number[]) => x))).toBeLessThan(252);
        if (!canRender) context.skip();
        // `wrap` takes both as they are.
        write('formed.json', { ...stage(), tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: [
            { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 400, height: 300, orbit: 90, elevation: 0, distance: 12, fov: 30 } },
            { id: 'block', type: 'model3d', parentId: 'stage', layerOrder: 0, props: { src: json.src } },
        ] } }] });
        const wrapped = (await run('wrap', 'formed.json', '--camera', 'block.form.camera.json', '--name', 'formed', ...SOFTWARE)).json;
        expect(wrapped.error).toBeUndefined();
        expect(wrapped.lines).toEqual([expect.stringContaining('src: "wraps/formed/block.glb"')]);
    }, 120_000);

    it('begins with a component', async (context) => {
        if (!canRender) context.skip();
        photos();
        fs.mkdirSync(path.join(dir, 'components', 'brick'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'components', 'brick', 'node.tsx'), `import { component3d, Graphics3D, Mat, Solid } from "@motionscript/sdk/v2";
const brick = Solid.box({ width: 2.1, height: 2.1, depth: 1.1 });
export default component3d({ key: "brick", render: (ctx) => { ctx.draw(new Graphics3D().shape(brick, { material: Mat.lit({ fill: "#ffffff" }) })); } });
`);
        const { json } = await run('form', '--camera', 'block.camera.json', '--start', 'brick', '--body', '--triangles', '4000', ...SOFTWARE);
        expect(json.error).toBeUndefined();
        expect(json.rest).toBe('start');
        expect(json.photos.every((p: { overlap: number }) => p.overlap > 0.95)).toBe(true);
    }, 120_000);

    it('says what it needs', async () => {
        expect((await run('form')).json.error).toMatchObject({ code: 'INVALID_OPTION', message: expect.stringContaining('cameras') });
        photos();
        expect((await run('form', '--camera', 'block.camera.json', '--start', 'gone.glb')).json.error.code).toBe('NO_FILE');
        expect((await run('form', '--camera', 'block.camera.json', '--triangles', '3')).json.error.code).toBe('INVALID_OPTION');
    });
});

describe('wrap', () => {
    const camera = { type: 'perspective', position: { x: 0, y: 0, z: 12 }, target: { x: 0, y: 0, z: 0 }, fov: 30 };
    /** `node` alone, square-on from the front, in light from everywhere. */
    const alone = (node: object) => ({
        kind: 'project', formatVersion: 4, name: 'w', fps: 30, viewport: { width: 400, height: 300 },
        tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: [
            { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 400, height: 300, orbit: 90, elevation: 0, distance: 12, fov: 30, lights: [{ type: 'ambient', intensity: 1 }] } },
            { id: 'thing', parentId: 'stage', layerOrder: 0, ...node },
        ] } }],
    });
    const component = (material: string) => {
        fs.mkdirSync(path.join(dir, 'components', 'slab'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'components', 'slab', 'node.tsx'), `import { component3d, Graphics3D, Mat, Solid } from "@motionscript/sdk/v2";
const slab = Solid.box({ width: 3, height: 2, depth: 1 });
${material}
export default component3d({ key: "slab", render: (ctx) => { ctx.draw(new Graphics3D().shape(slab, look)); } });
`);
    };
    /** Blue on the left of its middle, yellow on the right. */
    function photo(): void {
        const data = new Uint8Array(400 * 300 * 4), mask = new Uint8Array(400 * 300 * 4);
        for (let i = 0; i < 400 * 300; i++) {
            data.set(i % 400 < 200 ? [30, 60, 200, 255] : [220, 200, 40, 255], i * 4);
            const y = Math.floor(i / 400), on = i % 400 > 100 && i % 400 < 300 && y > 50 && y < 250 ? 255 : 0;
            mask.set([on, on, on, 255], i * 4);
        }
        fs.writeFileSync(path.join(dir, 'two.png'), encodePng(data, 400, 300));
        fs.writeFileSync(path.join(dir, 'around.png'), encodePng(mask, 400, 300));
        write('two.camera.json', { photos: [{ name: 'front', file: 'two.png', mask: 'around.png' }], cameras: [{ photo: 'front', size: { width: 400, height: 300 }, camera, within: { direction: 0.1, distance: 0.01 }, stage: { distance: 12 } }] });
    }
    const isBlue = ([r, , b]: number[]) => b > r * 1.5, isYellow = ([r, , b]: number[]) => r > b * 1.5;

    it('lays photos on a solid, with the lines that show them', async (context) => {
        if (!canRender) context.skip();
        photo();
        component('const look = { material: Mat.lit({ fill: "#ffffff" }) };');
        write('slab.json', alone({ type: 'slab', props: {} }));
        const { json } = await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', ...SOFTWARE);
        expect(json.error).toBeUndefined();
        expect(json.files).toEqual(['color.jpg', 'map.png'].map((file) => path.join(dir, 'public', 'wraps', 'stage', file)));
        expect(fs.existsSync(json.sheet)).toBe(true);
        // One of the six sides, 6 of 22.
        expect(json.unseen).toBeGreaterThan(0.7);
        expect(json.unseen).toBeLessThan(0.8);
        component(`${json.lines[0]}\nconst look = { ${json.lines[1]} };`);
        const { json: drawn } = await run('still', 'slab.json', '--at', '0s', '--scale', '1', ...SOFTWARE);
        const file = drawn.stills[0].file;
        expect(isBlue(pixelOf(file, 170, 150))).toBe(true);
        expect(isYellow(pixelOf(file, 230, 150))).toBe(true);
        expect((await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--skip', 'thing', ...SOFTWARE)).json.error.code).toBe('NOTHING_TO_SHOW');
        expect((await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--only', 'knob', ...SOFTWARE)).json.error.code).toBe('UNKNOWN_NODE');
    }, 60_000);

    it('keeps what the photos do not show of each part, and leaves out what mirrors', async (context) => {
        if (!canRender) context.skip();
        photo();
        component(`const look = { material: { roughness: 0.7 }, parts: {
    lamp: { emission: "#ff4000", emissionStrength: 2, maps: { normal: { noise: "fbm", scale: 20 } }, relief: { normal: 0.02 } },
    pane: { fill: "#101418", roughness: 0.04 }, velvet: { sheen: 1 }, own: { maps: { normal: { width: 1, height: 1, data: new Uint8Array([128, 128, 255, 255]) }, size: 1 } },
} };`);
        const file = path.join(dir, 'components', 'slab', 'node.tsx');
        const box = (part: string, x: number) => `Solid.box({ width: 0.6, height: 2, depth: 1, position: [${x}, 0, 0]${part && `, part: "${part}"`} })`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/const slab = .*/, `const slab = Solid.group(${['', 'lamp', 'pane', 'velvet', 'own'].map((part, i) => box(part, i * 0.6 - 1.2)).join(', ')});`));
        write('slab.json', { ...alone({ type: 'slab', props: {} }) });
        const { json } = await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', ...SOFTWARE), text = json.lines.join('\n');
        expect(json.error).toBeUndefined();
        expect(text).toContain('lamp: Mat.wrapped({ ...wrap, roughness: 0.7, emission: "#ff4000", emissionStrength: 2, maps: { normal: { noise: "fbm", scale: 20 } }, relief: { normal: 0.02 } })');
        expect(text).toMatch(/pane.* as they are/);
        expect(text).toContain('add the `maps` that own had');
        expect(json.notes.join('\n')).toMatch(/pane.*mirror/);
        expect(json.notes.join('\n')).toMatch(/velvet had `sheen`/);
    }, 60_000);

    it('makes the model as bright in the light of its stage as in the photos', async (context) => {
        if (!canRender) context.skip();
        photo();
        component('const look = { material: Mat.lit({ fill: "#ffffff", roughness: 1 }) };');
        const brightness = async (intensity: number) => {
            const scene = alone({ type: 'slab', props: {} });
            Object.assign(scene.tracks[0].clip.nodes[0].props!, { environment: { type: 'none' }, lights: [{ type: 'ambient', intensity }] });
            write('slab.json', scene);
            return (await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', ...SOFTWARE)).json.brightness;
        };
        const [dim, bright] = [await brightness(0.8), await brightness(1.6)];
        expect(dim / bright).toBeGreaterThan(1.8);
        expect(dim / bright).toBeLessThan(2.2);
        expect(await brightness(0.05)).toBe(1);
    }, 90_000);

    it('takes the shot whose light is nearest the photos, unless --at names one', async (context) => {
        if (!canRender) context.skip();
        photo();
        component('const look = { material: Mat.lit({ fill: "#8080a0", roughness: 1 }) };');
        const shot = (id: string, startAt: number, intensity: number) => {
            const [track] = alone({ type: 'slab', props: {} }).tracks;
            Object.assign(track.clip.nodes[0].props!, { environment: { type: 'none' }, lights: [{ type: 'ambient', intensity }] });
            return { ...track, id, startAt };
        };
        write('slab.json', { ...alone({}), tracks: [shot('day', 0, 1), shot('evening', 1, 0.05)] });
        const { json } = await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', ...SOFTWARE);
        expect(json).toMatchObject({ track: 'day', frame: 29, dim: false });
        const dusk = await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', '--at', 'last', ...SOFTWARE);
        expect(dusk.json).toMatchObject({ track: 'evening', brightness: 1, dim: true });
    }, 90_000);

    it('leaves the relief of the whole off the parts that say none of their own', async (context) => {
        if (!canRender) context.skip();
        photo();
        component('const look = { roughness: 0.8, maps: { normal: { noise: "fbm", scale: 20 } }, relief: { normal: 0.02 }, parts: { nail: { roughness: 0.5 }, sole: { roughness: 0.6, relief: { normal: 0.01 } } } };');
        const file = path.join(dir, 'components', 'slab', 'node.tsx');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/const slab = .*/, 'const slab = Solid.group(...["skin", "nail", "sole"].map((part, i) => Solid.box({ width: 1, height: 2, depth: 1, position: [i - 1, 0, 0], part })));'));
        write('slab.json', alone({ type: 'slab', props: {} }));
        const { json } = await run('wrap', 'slab.json', '--camera', 'two.camera.json', '--light', '0', ...SOFTWARE), text = json.lines.join('\n');
        expect(text).toMatch(/skin: Mat\.wrapped\(\{ \.\.\.wrap, roughness: 0\.8, maps: .*? relief: \{ normal: 0\.02 \} \}\)/);
        expect(text).toContain('nail: Mat.wrapped({ ...wrap, roughness: 0.5 })');
        expect(text).toMatch(/sole: Mat\.wrapped\(\{ \.\.\.wrap, roughness: 0\.6, maps: .*? relief: \{ normal: 0\.01 \} \}\)/);
        expect(json.notes.join('\n')).toMatch(/^nail had the maps/m);
    }, 60_000);

    it('gives photos the relief a lit material has', async (context) => {
        if (!canRender) context.skip();
        const one = (rgb: string) => `{ width: 1, height: 1, data: new Uint8Array([${rgb}, 255]) }`;
        const bump = '{ width: 2, height: 2, data: new Uint8Array([200, 128, 220, 255, 56, 128, 220, 255, 128, 200, 220, 255, 128, 56, 220, 255]) }';
        const drawn = async (material: string) => {
            component(`const look = { material: ${material} };`);
            const scene = alone({ type: 'slab', props: { rotation: [20, 30, 0] } });
            Object.assign(scene.tracks[0].clip.nodes[0].props!, { lights: [{ type: 'directional', intensity: 1, position: [3, 4, 5] }] });
            write('slab.json', scene);
            return decodePng(fs.readFileSync((await run('still', 'slab.json', '--at', '0s', '--scale', '1', ...SOFTWARE)).json.stills[0].file)).data;
        };
        const off = (a: ArrayLike<number>, b: ArrayLike<number>) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]); return sum / a.length; };
        const plain = await drawn('Mat.lit({ fill: "#9a8e85", roughness: 0.6 })');
        for (const maps of [`maps: { normal: ${bump}, size: [0.7, 0.5], rotation: 20, projection: "object" }`, 'maps: { normal: { noise: "ridged", scale: 5, octaves: 1 } }, relief: { normal: 0.1 }']) {
            const lit = await drawn(`Mat.lit({ fill: "#9a8e85", roughness: 0.6, ${maps} })`), wrapped = await drawn(`Mat.wrapped({ color: ${one('154, 142, 133')}, map: ${one('0, 0, 0')}, roughness: 0.6, ${maps} })`);
            expect(off(lit, plain)).toBeGreaterThan(0.3);
            expect(off(wrapped, lit)).toBeLessThan(off(lit, plain) / 3);
        }
    }, 90_000);

    it('lays photos into the places a model file has of its own', async (context) => {
        if (!canRender) context.skip();
        photo();
        write('ball.json', alone({ type: 'sphere3d', props: { radius: 1.5, fill: '#888888' } }));
        fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
        await run('review', 'ball.json', '--glb', 'public/ball.glb', ...SOFTWARE);
        write('model.json', alone({ type: 'model3d', props: { src: 'ball.glb' } }));
        const { json } = await run('wrap', 'model.json', '--camera', 'two.camera.json', '--light', '0', '--name', 'ball', ...SOFTWARE);
        expect(json.error).toBeUndefined();
        expect(json.files).toEqual([path.join(dir, 'public', 'wraps', 'ball', 'ball.glb')]);
        expect(json.lines).toEqual([expect.stringContaining('src: "wraps/ball/ball.glb"')]);
        write('laid.json', alone({ type: 'model3d', props: { src: 'wraps/ball/ball.glb' } }));
        const { json: drawn } = await run('still', 'laid.json', '--at', '0s', '--scale', '1', ...SOFTWARE);
        const file = drawn.stills[0].file;
        expect(isBlue(pixelOf(file, 170, 150))).toBe(true);
        expect(isYellow(pixelOf(file, 230, 150))).toBe(true);
    }, 60_000);

    /** Two spheres in a model file, its JSON changed by `change`, for `wrap` to lay the photo on. */
    const pair = async (change: (json: any) => void) => {
        photo();
        const scene = alone({ type: 'sphere3d', props: { radius: 0.9, fill: '#888888', position: [-1, 0, 0] } }), nodes = scene.tracks[0].clip.nodes;
        nodes.push({ ...nodes[1], id: 'other', props: { radius: 0.9, fill: '#888888', position: [1, 0, 0] } } as never);
        write('pair.json', scene);
        await run('review', 'pair.json', '--glb', 'public/pair.glb', ...SOFTWARE);
        const file = path.join(dir, 'public', 'pair.glb'), bytes = fs.readFileSync(file), end = 20 + bytes.readUInt32LE(12), json = JSON.parse(bytes.subarray(20, end).toString());
        change(json);
        const text = Buffer.from(JSON.stringify(json)), padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]), out = Buffer.concat([bytes.subarray(0, 20), padded, bytes.subarray(end)]);
        out.writeUInt32LE(out.length, 8);
        out.writeUInt32LE(padded.length, 12);
        fs.writeFileSync(file, out);
        write('model.json', alone({ type: 'model3d', props: { src: 'pair.glb' } }));
        return ['wrap', 'model.json', '--camera', 'two.camera.json', '--light', '0', '--name', 'pair', ...SOFTWARE];
    };
    const spheres = (json: any) => json.nodes.filter((node: any) => node.mesh !== undefined);

    it('colours every mesh of a file that shares its name and the places of its picture with others', async (context) => {
        if (!canRender) context.skip();
        const wrap = await pair((json) => {
            expect(spheres(json)).toHaveLength(2);
            for (const node of spheres(json)) node.name = 'stone';
        });
        expect((await run(...wrap)).json.lines).toEqual([expect.stringContaining('src: "wraps/pair/pair.glb"')]);
        write('laid.json', alone({ type: 'model3d', props: { src: 'wraps/pair/pair.glb' } }));
        const drawn = (await run('still', 'laid.json', '--at', '0s', '--scale', '1', ...SOFTWARE)).json.stills[0].file;
        expect(isBlue(pixelOf(drawn, 155, 150))).toBe(true);
        expect(isYellow(pixelOf(drawn, 245, 150))).toBe(true);
    }, 60_000);

    it('says when a model needs two lines, and names what bones move', async (context) => {
        if (!canRender) context.skip();
        const mixed = await pair((json) => {
            for (const [i, node] of spheres(json).entries()) node.name = `stone${i}`;
            const second = spheres(json)[1], bare = structuredClone(json.meshes[second.mesh]);
            delete bare.primitives[0].attributes.TEXCOORD_0;
            second.mesh = json.meshes.push(bare) - 1;
        });
        const both = await run(...mixed);
        expect(both.json.lines).toEqual(expect.arrayContaining([expect.stringContaining('src: "wraps/pair/pair.glb"'), expect.stringContaining('parts:')]));
        expect(both.json.notes).toEqual(expect.arrayContaining([expect.stringContaining('needs both, `src` and `parts`')]));

        const boned = await pair((json) => {
            const [first, second] = spheres(json);
            first.name = second.name = 'stone';
            json.nodes.push({ name: 'bone' });
            json.scenes[0].nodes.push(json.nodes.length - 1);
            json.skins = [{ joints: [json.nodes.length - 1] }];
            second.skin = 0;
        });
        expect((await run(...boned)).json.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Left as they are: stone: what bones move/)]));
    }, 90_000);

    it('says what it needs', async () => {
        expect((await run('wrap')).json.error).toMatchObject({ code: 'INVALID_OPTION', message: expect.stringContaining('cameras') });
        photo();
        expect((await run('wrap', '--camera', 'two.camera.json', '--light', '3')).json.error.code).toBe('INVALID_OPTION');
    });
});
