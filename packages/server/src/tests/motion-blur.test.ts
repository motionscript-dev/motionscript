import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const WIDTH = 160, HEIGHT = 90;
type Row = [id: string, type: string, props: object, parentId?: string];

/** Frame 5 of a second in which `moves` happen. */
const project = (scene: object, rows: Row[], moves: Record<string, object>) => ({
    kind: 'project' as const, name: 'p', fps: 10, viewport: { width: WIDTH, height: HEIGHT },
    tracks: [{ id: 't', duration: 1, clip: {
        kind: 'composition', duration: 1,
        nodes: [['', 'canvas2d', { fill: '#000000', ...scene }] as Row, ...rows].map(([id, type, props, parentId = null], layerOrder) => ({ id, type, props, parentId, layerOrder })),
        commands: Object.entries(moves).map(([targetId, args], i) => ({ id: `c${i}`, type: 'to', targetId, at: 0, duration: 1, easing: { kind: 'linear' }, args })),
    } }],
});
const view = { width: WIDTH, height: HEIGHT, orbit: 90, elevation: 0, distance: 10, fov: 40, environment: null, indirect: false, shadows: false, lights: [{ type: 'ambient', intensity: 1 }] };
const box = (id: string, props: object): Row => [id, 'box3d', { width: 1, height: 1, depth: 1, fill: '#ffffff', ...props }, 'v'];

describe('motionBlur', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(() => engine?.close());

    /** The light of each pixel, 0 to 1. */
    const light = async (scene: object, rows: Row[], moves: Record<string, object>) => {
        const { bytes } = await engine.renderImage({ document: project(scene, rows, moves), frame: 5 } as never);
        const { pixel } = decodePng(bytes);
        const at = (x: number, y: number) => { const v = pixel(x, y)[0]! / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return {
            row: (y: number) => Array.from({ length: WIDTH }, (_, x) => at(x, y)),
            all: Array.from({ length: WIDTH * HEIGHT }, (_, i) => at(i % WIDTH, Math.floor(i / WIDTH))),
        };
    };
    const partly = (row: number[]) => row.filter((v) => v > 0.04 && v < 0.75).length;
    const apart = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

    const flat: [Row[], Record<string, object>] = [[['a', 'rect', { width: 20, height: 20, fill: '#ffffff', x: -100, y: 0 }]], { a: { x: 100 } }];
    const passing: [Row[], Record<string, object>] = [[['v', 'canvas3d', view], box('a', { x: -5, y: 1 }), box('b', { x: 1, y: -1 })], { a: { x: 5 } }];
    const panned: [Row[], Record<string, object>] = [[['v', 'canvas3d', { ...view, target: [-5, 0, 0] }], box('b', { y: -1 })], { v: { target: [5, 0, 0] } }];

    for (const [name, [rows, moves], y] of [['a rect', flat, 45], ['a box', passing, 33], ['a box a camera passes', panned, 60]] as const) {
        it(`smears ${name} in one pass much as sixteen draws would`, async () => {
            const [sharp, fast, exact] = [await light({}, rows, moves), await light({ motionBlur: 360 }, rows, moves), await light({ motionBlur: 360, samples: 16 }, rows, moves)];
            expect(partly(sharp.row(y))).toBeLessThanOrEqual(3);
            expect(partly(fast.row(y))).toBeGreaterThan(12);
            expect(apart(fast.all, exact.all)).toBeLessThan(apart(sharp.all, exact.all) / 4);
        });
    }

    it('leaves what stands still as it is', async () => {
        const [rows, moves] = passing;
        const [sharp, fast] = [await light({}, rows, moves), await light({ motionBlur: 360 }, rows, moves)];
        expect(apart(fast.row(60), sharp.row(60))).toBeLessThan(0.005);
    });

    it('leaves see-through things that stand still as they are, over what is behind the canvas', async () => {
        const rows: Row[] = [['back', 'rect', { width: WIDTH, height: HEIGHT, fill: '#8a8a8a' }], ...passing[0].slice(0, 2), box('b', { x: 1, y: -1, fill: '#00000066' })];
        const [sharp, fast] = [await light({}, rows, passing[1]), await light({ motionBlur: 360 }, rows, passing[1])];
        expect(apart(fast.row(33), sharp.row(33))).toBeGreaterThan(0.01);
        expect(apart(fast.row(60), sharp.row(60))).toBeLessThan(0.002);
    });

    it('is an object\'s own where it has one, at any number of samples', async () => {
        const [[v, a, b], moves] = passing;
        const own = (motionBlur: number): Row => [a![0], a![1], { ...a![2], motionBlur }, a![3]];
        for (const samples of [1, 4]) {
            expect(partly((await light({ motionBlur: 360, samples }, [v!, own(0), b!], moves)).row(33))).toBeLessThanOrEqual(3);
            expect(partly((await light({ samples }, [v!, own(360), b!], moves)).row(33))).toBeGreaterThan(12);
        }
    });

    it('is the same for what an author wrote as for ours: a surface, a mask, and a tone curve over what is behind the canvas', async () => {
        const back: Row = ['back', 'rect', { width: WIDTH, height: HEIGHT, fill: '#8a8a8a' }];
        const drawn = (stage: object, material: object): Row[] => [back, ['v', 'canvas3d', { ...view, ...stage }], box('a', { x: -5, y: 1, material }), box('b', { x: 1, y: -1 })];
        const surface = { type: 'surface', source: 'fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }' };
        const layered = { layers: [{ mask: { type: 'shader', source: 'fn mask(in: SurfaceIn) -> f32 { return 1.0; }' }, material: { fill: '#ffffff' } }] };
        const tone = { type: 'shader', source: 'fn tone(in: ToneIn) -> vec3f { return new_tone(in); }' };
        const ours = await light({ motionBlur: 360 }, drawn({}, {}), passing[1]);
        expect(partly(ours.row(33).map((v) => Math.abs(v - 0.254)))).toBeGreaterThan(12);
        for (const [stage, material] of [[{}, surface], [{}, layered], [{ tone }, {}]] as const) {
            expect(apart((await light({ motionBlur: 360 }, drawn(stage, material), passing[1])).all, ours.all)).toBeLessThan(0.002);
        }
    });

    // The box passes behind the eye, so the picture has it from rays alone.
    const mirrored = (mirror: Row): Row[] => [['v', 'canvas3d', { ...view, tone: { mapping: null }, post: [{ type: 'ssr', rays: true }] }], mirror, box('a', { x: -9, y: 1.5, z: 13, width: 6, height: 6 })];
    const metal = { fill: '#ffffff', metalness: 1, roughness: 0 };
    for (const [name, mirror] of [
        ['a flat mirror', ['m', 'box3d', { width: 12, height: 7, depth: 0.1, ...metal }, 'v']],
        ['a ball', ['m', 'sphere3d', { radius: 3, ...metal }, 'v']],
        ['a satin wall', ['m', 'box3d', { width: 12, height: 7, depth: 0.1, ...metal, roughness: 0.15 }, 'v']],
    ] as [string, Row][]) {
        it(`smears what ${name} shows of a thing that passes much as sixteen draws would`, async () => {
            const rows = mirrored(mirror), moves = { a: { x: 15 } };
            const [sharp, fast, exact] = [await light({}, rows, moves), await light({ motionBlur: 360 }, rows, moves), await light({ motionBlur: 360, samples: 16 }, rows, moves)];
            expect(apart(sharp.all, exact.all)).toBeGreaterThan(0.001);
            expect(apart(fast.all, exact.all)).toBeLessThan(apart(sharp.all, exact.all) / 2);
        });
    }

    it('leaves what a mirror shows as it is where that stands still', async () => {
        const rows = [...mirrored(['m', 'box3d', { width: 12, height: 7, depth: 0.1, ...metal }, 'v']).slice(0, 2), box('a', { x: 1, z: 13, width: 2, height: 2, fill: '#ffffff' }), box('b', { x: 40, z: 13 })], moves = { b: { x: 50 } };
        expect(apart((await light({ motionBlur: 360 }, rows, moves)).all, (await light({}, rows, moves)).all)).toBeLessThan(0.0005);
    });
});
