import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { component3d, Graphics3D, Solid } from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const post = component3d({ key: 'post', render: (ctx) => { ctx.draw(new Graphics3D().box({ width: 1, height: 2, depth: 0.5, position: [0, 1, 0], fill: '#ff0000' })); } });
const arch = component3d({
    key: 'arch',
    render: (ctx) => {
        const door = Solid.box({ width: 1, height: 3, depth: 2, part: 'reveal' }).named('door');
        const wall = Solid.box({ width: 3, height: 2, depth: 0.5, part: 'wall' }).subtract(Solid.box({ width: 9, height: 1, depth: 9, position: [0, 1, 0] }), door);
        ctx.draw(new Graphics3D().shape(wall, { fill: '#ff0000', parts: { reveal: { fill: '#0000ff', shading: 'unlit' } } }));
        ctx.draw(new Graphics3D().shape(wall.subtract(Solid.torus({ radius: 1, segments: 'many' as never }).named('knob')), { parts: { handle: { fill: 'red' } } }));
    },
});
const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/public');

function document(stages = ['view'], child: { type: string; props: object } = { type: 'post', props: {} }) {
    return {
        kind: 'project' as const, name: 'p', fps: 30, viewport: { width: 200, height: 100 },
        tracks: [{
            id: 't', duration: 1, clip: {
                kind: 'composition', duration: 1, commands: [],
                nodes: stages.flatMap((id, i) => [
                    { id, type: 'canvas3d', parentId: null, layerOrder: i, props: { width: 200, height: 100, orbit: 90, elevation: 0, zoom: 6, target: [0, 1, 0] } },
                    { id: `${id}-model`, type: child.type, parentId: id, layerOrder: 0, props: child.props },
                ]),
            },
        }],
    };
}

function pixels(bytes: Uint8Array): [number, number, number, number][] {
    const { width, height, pixel } = decodePng(bytes);
    return Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width)));
}

describe('withStage3D', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [post as never, arch as never] }, assetsDir: KIT, manifest: { image: {}, video: {}, audio: {}, font: {}, file: { 'kit.glb': { src: 'kit.glb' } } } as never, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(() => engine?.close());

    it('measures a stage and draws it again from another camera', async () => {
        const seen = await engine.withStage3D({ document: document() }, async (stage) => {
            expect(stage).toMatchObject({ id: 'view', width: 200, height: 100, frame: 29, totalFrames: 30, backdrops: [] });
            expect(stage.parts.map((p) => p.nodes)).toEqual([['view-model']]);
            expect(stage.bounds).toEqual({ min: { x: -0.5, y: 0, z: -0.25 }, max: { x: 0.5, y: 2, z: 0.25 } });
            const widths = [];
            for (const orbit of [0, 90]) {
                const { data } = await stage.render({ look: 'parts', width: 120, height: 120, antialias: false, camera: { type: 'orthographic', target: [0, 1, 0], orbit, elevation: 0, distance: 10, frustumHeight: 3 } });
                const row = Array.from({ length: 120 }, (_, x) => data[(60 * 120 + x) * 4 + 2]);
                widths.push(row.filter((blue) => blue > 0).length);
            }
            return widths;
        });
        // 40 px a unit: 1 wide from the front, 0.5 deep from the side.
        expect(seen).toEqual([40, 20]);
    });

    it('leaves the engine drawing the document as before', async () => {
        const before = await engine.renderImage({ document: document() });
        await engine.withStage3D({ document: document() }, (stage) => stage.render({ look: 'clay', width: 333, height: 90 }));
        const after = await engine.renderImage({ document: document() });
        expect(Buffer.compare(before.bytes, after.bytes)).toBe(0);
    });

    it('draws the real look from the stage\'s own camera as the document does', async () => {
        const picture = await engine.withStage3D({ document: document() }, (stage) => stage.render({ look: 'real', width: 200, height: 100 }));
        const at = (50 * 200 + 100) * 4;
        expect(picture.data[at]).toBeGreaterThan(80);
        expect(picture.data[at + 1]).toBeLessThan(picture.data[at] / 2);
    });

    it('stands a component on a stage of its own', async () => {
        const id = await engine.withStage3D({ component: 'post' }, async (stage) => stage.parts[0].nodes[0]);
        expect(id).toBe('post');
        await expect(engine.withStage3D({ component: 'nope' }, async () => 0)).rejects.toThrow(/no node type "nope"/);
    });

    it('measures and repaints a model file', async () => {
        await engine.withStage3D({ document: document(['view'], { type: 'model3d', props: { src: 'kit.glb' } }) }, async (stage) => {
            // From the box at x -3 to the wedge at 3.6, half a unit each way; as high as the rigged arm, which stands at x 2.
            expect(stage.bounds!.min.x).toBeCloseTo(-3.5, 5);
            expect(stage.bounds!.max.x).toBeCloseTo(4.1, 5);
            expect(stage.bounds!.max.y).toBeCloseTo(3, 5);
            const { data } = await stage.render({ look: 'parts', width: 200, height: 100, antialias: false });
            const colours = new Map<string, number>();
            for (let i = 0; i < data.length; i += 4) {
                const colour = data.subarray(i, i + 3).join();
                if (colour !== '0,0,0') colours.set(colour, (colours.get(colour) ?? 0) + 1);
            }
            // One part in one colour, but for the cut-outs, whose picture is their shape.
            const drawn = [...colours.values()];
            expect(Math.max(...drawn) / drawn.reduce((a, b) => a + b)).toBeGreaterThan(0.8);
        });
    });

    it('measures a solid as it was cut, draws it in clay, and gives its parts to another program', async () => {
        await engine.withStage3D({ component: 'arch' }, async (stage) => {
            expect(stage.parts[0].bounds).toEqual({ min: { x: -1.5, y: -1, z: -0.25 }, max: { x: 1.5, y: 0.5, z: 0.25 } });
            const { data } = await stage.render({ look: 'clay', width: 200, height: 100 });
            for (let i = 0; i < data.length; i += 4) expect(data[i + 2] - data[i]).toBeLessThan(40);
            const { bytes, left } = stage.glb();
            const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true)))) as { nodes: object[]; materials: object[]; meshes: { primitives: object[] }[] };
            expect(left).toEqual(['a solid that could not be built']);
            expect(json.nodes).toMatchObject([{ name: 'arch', mesh: 0 }]);
            expect(json.meshes[0].primitives).toHaveLength(2);
            expect(json.materials).toMatchObject([{ name: 'wall', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }, { name: 'reveal', extensions: { KHR_materials_unlit: {} } }]);
        });
    });

    it('says what is wrong with a solid where a frame is measured, once', async () => {
        const [first, second] = await engine.layout({ document: document(['view'], { type: 'arch', props: {} }), frames: [0, 1] });
        expect(first.issues).toHaveLength(1);
        expect(first.issues[0]).toMatchObject({ kind: 'data', nodeId: 'view-model', message: expect.stringMatching(/^A solid is left out: subtract > cut 3: knob \(torus\), segments: `segments`/) });
        expect(second.issues).toEqual([]);
    });

    it('has what only shows once the GPU draws in a layout and in a still', async () => {
        const mirror = document(['view'], { type: 'sphere3d', props: { material: { mirror: {} } } });
        const [first, again] = await engine.layout({ document: mirror, frames: [0, 1] });
        expect(first.issues.map((i) => i.message)).toEqual([expect.stringContaining('`mirror` needs a flat mesh')]);
        expect(again.issues).toEqual([]);
        const said = vi.spyOn(console, 'warn').mockImplementation(() => { });
        await engine.renderImage({ document: mirror });
        expect(said.mock.calls.flat().join()).toContain('`mirror` needs a flat mesh');
        said.mockRestore();
    });

    it('fills an outline that crosses itself, and a stored shape that leaves out its sizes', async () => {
        const nodes = (step: object) => ({ type: 'mesh3d', props: { material: { shading: 'unlit' }, fill: '#ffffff', position: [0, 1, 0], geometry: { type: 'solid', v: 1, root: 'a', nodes: { a: step } } } });
        const white = async (step: object) => {
            const doc = document(['view'], nodes(step));
            expect((await engine.layout({ document: doc, frames: [0] }))[0].issues).toEqual([]);
            return pixels((await engine.renderImage({ document: doc })).bytes).filter(([r]) => r > 200).length;
        };
        const star = Array.from({ length: 5 }, (_, i) => [Math.cos((i * 4 * Math.PI) / 5), Math.sin((i * 4 * Math.PI) / 5)]);
        expect(await white({ op: 'extrude', path: star, depth: 0.2 })).toBeGreaterThan(300);
        expect(await white({ op: 'box', width: 2 })).toBe(await white({ op: 'box', width: 2, height: 1, depth: 1 }));
        expect(await white({ op: 'sphere' })).toBeGreaterThan(300);
    });

    it('paints what no part covers, and the parts of copies', async () => {
        const square = { type: 'buffer', position: [-1, 0, 0, 1, 0, 0, 1, 2, 0, -1, 2, 0], index: [0, 1, 2, 0, 2, 3], parts: [{ name: 'half', start: 0, count: 3 }] };
        const colours = async (type: string, props: object) => {
            const seen = pixels((await engine.renderImage({ document: document(['view'], { type, props: { material: { shading: 'unlit' }, fill: '#ff0000', geometry: square, parts: { half: { fill: '#0000ff' } }, ...props } }) })).bytes);
            return { red: seen.filter(([r, , b]) => r > 80 && r > 2 * b).length, blue: seen.filter(([r, , b]) => b > 80 && b > 2 * r).length };
        };
        const one = await colours('mesh3d', {});
        expect(one.red).toBeGreaterThan(200);
        expect(Math.abs(one.red - one.blue)).toBeLessThan(60);
        expect(await colours('instances3d', { instances: [{}] })).toEqual(one);
    });

    it('lets the event loop turn between stills, which is when their memory is freed', async () => {
        let turns = 0;
        const timer = setInterval(() => turns++, 0);
        // As a caller that awaits nothing else.
        for (let i = 0; i < 20; i++) await engine.renderImage({ document: document() });
        clearInterval(timer);
        expect(turns).toBeGreaterThan(10);
    });

    it('asks which stage when there are several, and says when there is none', async () => {
        const two = document(['left', 'right']);
        await expect(engine.withStage3D({ document: two }, async () => 0)).rejects.toThrow(/2 3D stages: "left", "right"/);
        expect(await engine.withStage3D({ document: two, stage: 'right' }, async (stage) => stage.id)).toBe('right');
        await expect(engine.withStage3D({ document: document([]) }, async () => 0)).rejects.toThrow(/no 3D stage/);
    });

    it('passes on what the work throws, and goes on rendering', async () => {
        await expect(engine.withStage3D({ document: document() }, async () => { throw new Error('mine'); })).rejects.toThrow('mine');
        expect((await engine.renderImage({ document: document() })).totalFrames).toBe(30);
    });
});
