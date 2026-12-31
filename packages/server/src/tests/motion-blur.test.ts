import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { component3d, Graphics3D, Types, type LineStroke3D } from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const WIDTH = 160, HEIGHT = 90;
type Row = [id: string, type: string, props: object, parentId?: string];

/** A second in which `moves` happen, drawn at its frame 5. */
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

/** A line two metres up and two down. */
const rope = component3d({
    key: 'rope',
    state: { stroke: Types.custom<LineStroke3D>({}) },
    render: (ctx, s) => ctx.draw(new Graphics3D().line({ points: [[0, -2, 0], [0, 2, 0]], stroke: { fill: '#ffffff', ...s.stroke } })),
});

describe('motionBlur', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [rope as never] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(() => engine?.close());

    /** The light of each pixel, 0 to 1. */
    const light = async (scene: object, rows: Row[], moves: Record<string, object>, frame = 5) => {
        const { bytes } = await engine.renderImage({ document: project(scene, rows, moves), frame } as never);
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

    it('tells a post pass how far each pixel moved, with nothing blurred', async () => {
        const [rows, moves] = passing;
        const told = (source: string, blur?: object) => light(blur ?? {}, [['v', 'canvas3d', { ...view, post: [{ type: 'shader', source: `fn post(in: PostIn) -> vec4f { ${source} }` }] }], ...rows.slice(1)], moves);
        // A metre in a frame, of the 12.3 the picture is wide where the box's front is.
        const across = 'vec4f(vec3f(abs(in.motion.x - 0.0813) * 100.0 + abs(in.motion.y) * 100.0), 1.0)';
        const [there, there2, blurred] = [await told(`return ${across};`), await told('return vec4f(vec3f(length(scene_motion(in.uv)) * 10.0), 1.0);'), await told(`return ${across};`, { motionBlur: 360 })];
        // The box that moves stands at the middle by now; the other, and nothing at all, went nowhere.
        expect(there.row(33)[80]).toBeLessThan(0.1);
        expect(there2.row(33)[80]).toBeGreaterThan(0.6);
        expect([there2.row(60)[93], there2.row(5)[5]]).toEqual([0, 0]);
        expect(blurred.row(33)[80]).toBeLessThan(0.1);
        // A camera that moves takes all along.
        const [, panning] = panned;
        const all = await light({}, [['v', 'canvas3d', { ...view, target: [-5, 0, 0], post: [{ type: 'shader', source: 'fn post(in: PostIn) -> vec4f { return vec4f(vec3f(-in.motion.x * 10.0), 1.0); }' }] }], box('b', { y: -1 })], panning);
        expect(all.row(60)[80]).toBeGreaterThan(0.6);
    });

    it('leaves a scene on a clock as sharp as it stands, and smears what a free camera passes', async () => {
        const stepped = ([[[id, type, props], ...rest], moves]: [Row[], Record<string, object>], clock: object | null): [Row[], Record<string, object>] => [[[id, type, { ...props, clock }], ...rest], moves];
        const clock = { fps: 5 };
        const [held, blurred, sampled, at] = [
            await light({}, ...stepped(passing, clock)), await light({ motionBlur: 360 }, ...stepped(passing, clock)),
            await light({ motionBlur: 360, samples: 4 }, ...stepped(passing, clock)), await light({}, ...stepped(passing, null), 4),
        ];
        for (const [name, picture] of Object.entries({ held, blurred, sampled })) expect(apart(picture.all, at.all), name).toBeLessThan(0.002);
        // On the step itself, too, where it has just moved.
        const [step, stepBlurred] = [await light({}, ...stepped(passing, clock), 6), await light({ motionBlur: 360 }, ...stepped(passing, clock), 6)];
        expect(apart(step.all, stepBlurred.all)).toBeLessThan(0.002);
        expect(apart(step.all, held.all)).toBeGreaterThan(0.01);

        const [free, along] = [await light({ motionBlur: 360 }, ...stepped(panned, clock)), await light({ motionBlur: 360 }, ...stepped(panned, { ...clock, camera: true }))];
        expect(partly(free.row(60))).toBeGreaterThan(12);
        expect(partly(along.row(60))).toBeLessThanOrEqual(3);
    });

    it('holds a line on a clock, while a free camera keeps turning it to face it', async () => {
        const moving = (stroke: object): [Row[], Record<string, object>] => [[['v', 'canvas3d', view], ['a', 'rope', { stroke, x: -5 }, 'v']], { a: { x: 5 } }];
        const on = ([[[id, type, props], ...rest], moves]: [Row[], Record<string, object>], more: object, camera?: object): [Row[], Record<string, object>] => [[[id, type, { ...props, ...more }], ...rest], camera ? { v: camera } : moves];
        for (const stroke of [{ weight: 6, weightUnit: 'px' }, { weight: 0.5, weightUnit: 'm' }]) {
            const clock = { fps: 5 }, said = JSON.stringify(stroke);
            const [held, blurred, at, loose] = [await light({}, ...on(moving(stroke), { clock })), await light({ motionBlur: 360 }, ...on(moving(stroke), { clock })), await light({}, ...moving(stroke), 4), await light({}, ...moving(stroke))];
            expect(Math.max(...at.row(45)), said).toBeGreaterThan(0.9);
            expect([apart(held.all, at.all), apart(blurred.all, at.all)].every((v) => v < 0.002), said).toBe(true);
            expect(apart(loose.all, at.all), said).toBeGreaterThan(0.01);
            // Halfway around, a line seen from any side is as wide as from the front.
            const [turned, front] = [await light({}, ...on(moving(stroke), { clock }, { orbit: 270 })), await light({}, ...on(moving(stroke), { clock, orbit: 180 }, { fov: 40 }))];
            expect(apart(turned.all, front.all), said).toBeLessThan(0.002);
        }
    });

    it('leaves no trail of a thin thing on what is far behind it as the camera turns', async () => {
        const posts = Array.from({ length: 5 }, (_, i) => box(`p${i}`, { x: i * 2 - 4, width: 0.4, height: 3, depth: 0.4 }));
        const rows: Row[] = [['v', 'canvas3d', { ...view, orbit: 70 }], ...posts], turn = { v: { orbit: 130 } };
        const [sharp, fast, exact] = [await light({}, rows, turn), await light({ motionBlur: 360 }, rows, turn), await light({ motionBlur: 360, samples: 16 }, rows, turn)];
        expect(apart(fast.all, exact.all)).toBeLessThan(apart(sharp.all, exact.all));
    });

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
