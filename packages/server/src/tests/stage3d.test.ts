import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { component3d, Graphics3D, Solid } from '@motionscript/core/sdk';
import { reviewStage3D } from '@motionscript/runtime';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const post = component3d({ key: 'post', render: (ctx) => { ctx.draw(new Graphics3D().box({ width: 1, height: 2, depth: 0.5, position: [0, 1, 0], fill: '#ff0000' })); } });
const arch = component3d({
    key: 'arch',
    render: (ctx) => {
        const door = Solid.box({ width: 1, height: 3, depth: 2, part: 'reveal' }).named('door');
        const wall = Solid.box({ width: 3, height: 2, depth: 0.5, part: 'wall' }).subtract(Solid.box({ width: 9, height: 1, depth: 9, position: [0, 1, 0] }), door);
        ctx.draw(new Graphics3D().mesh(wall, { fill: '#ff0000', parts: { reveal: { fill: '#0000ff', lighting: { type: 'unlit' } } } }));
        ctx.draw(new Graphics3D().mesh(wall.subtract(Solid.torus({ radius: 1, segments: 'many' as never }).named('knob')), { parts: { handle: { fill: 'red' } } }));
    },
});
/** 32 x 32 pixels, `of` where on it from its first row. */
const picture = (of: (x: number, y: number) => number[], more = {}) => ({ width: 32, height: 32, data: Array.from({ length: 1024 }, (_, i) => [...of((i % 32) / 32, Math.floor(i / 32) / 32), 255]).flat(), ...more });
const way = (x: number, y: number) => [Math.round(127 + 127 * Math.cos(x + 0.3)), Math.round(127 + 127 * Math.sin(y + 0.3)), 220];
const pictured = component3d({
    key: 'pictured',
    render: (ctx) => {
        const block = Solid.box({ width: 1.8, height: 1.8, depth: 1, position: [0, 1, 0], part: 'block' }).subtract(Solid.cylinder({ radius: 0.5, height: 3, position: [0, 1, 0], rotation: [90, 0, 0], part: 'hole' })).bevel(0.08);
        ctx.draw(new Graphics3D().mesh(block, {
            roughness: 0.6,
            material: { maps: { color: picture((x, y) => (x < 0.5 && y < 0.3 ? [200, 30, 20] : [230, 220, 190]), { colorSpace: 'srgb' }), normal: picture((x, y) => [Math.round(127 + 60 * Math.sin(x * 6.28)), y < 0.4 ? 190 : 110, 220]), roughness: picture((x) => [0, x < 0.5 ? 90 : 255, 0]), size: [0.5, 0.4], rotation: 25 } },
            parts: { hole: { metalness: 1, roughness: 0.35, maps: { color: undefined, normal: undefined, roughness: undefined }, brushed: { amount: 0.9, angle: 30, map: picture(way) } } },
        }));
        ctx.draw(new Graphics3D().box({ width: 0.4, height: 0.4, depth: 0.4, position: [0, 1, 0], metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.9, angle: 30 } } }));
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
                    { id, type: 'canvas3d', parentId: null, layerOrder: i, props: { width: 200, height: 100, orbit: 90, elevation: 0, distance: 6, fov: 45, target: [0, 1, 0] } },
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
        engine = createServerEngine({ project: { nodes: [post as never, arch as never, pictured as never] }, assetsDir: KIT, manifest: { image: {}, video: {}, audio: {}, font: {}, file: { 'kit.glb': { src: 'kit.glb' } } } as never, softwareRender: process.platform !== 'darwin' });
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

    it('leaves the ground where the clip began, whatever sinks through it', async () => {
        const moving = document(['view'], { type: 'sphere3d', props: { radius: 0.4, x: 1.2, y: 1, fill: '#ff0000' } });
        const clip = moving.tracks[0].clip as unknown as { nodes: { id: string; props: object }[]; commands: object[] };
        Object.assign(clip.nodes[0].props, { elevation: 20, distance: 8 });
        clip.nodes.push({ id: 'still', type: 'box3d', parentId: 'view', layerOrder: 1, props: { x: -1.2, y: 0.5, fill: '#ff0000' } } as never);
        clip.commands = [{ id: 'c', type: 'to', targetId: 'view-model', at: 0, duration: 1, args: { y: -1.5 } }];
        /** The left half: the box that stays, and its shadow. */
        const left = async (frame: number) => {
            const all = pixels((await engine.renderImage({ document: moving, frame })).bytes);
            return all.filter((_, i) => i % 200 < 80).flat();
        };
        const first = await left(0);
        for (const frame of [12, 20, 29]) {
            const now = await left(frame);
            expect(Math.max(...now.map((v, i) => Math.abs(v - first[i]!))), `frame ${frame}`).toBeLessThan(6);
        }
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

    it('goes on drawing when another engine is closed', async () => {
        const other = createServerEngine({ project: { nodes: [post as never] }, softwareRender: process.platform !== 'darwin' });
        await other.renderImage({ document: document() });
        await other.close();
        const [frame] = await engine.layout({ document: document(), frames: [0] });
        expect(frame.issues).toEqual([]);
    }, BOOT_TIMEOUT_MS);

    it('gives another program the pictures too, laid as they are here', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-glb-'));
        const size = { width: 200, height: 200 };
        const camera = { type: 'perspective', target: [0, 1, 0], orbit: 40, elevation: 25, distance: 5, fov: 35 } as const;
        const reader = createServerEngine({ project: { nodes: [] }, assetsDir: dir, manifest: { image: {}, video: {}, audio: {}, font: {}, file: { 'it.glb': { src: 'it.glb' } } } as never, softwareRender: process.platform !== 'darwin' });
        try {
            const here = await engine.withStage3D({ document: document(['view'], { type: 'pictured', props: {} }) }, async (stage) => {
                const { bytes, left } = stage.glb();
                expect(left).toEqual([]);
                fs.writeFileSync(path.join(dir, 'it.glb'), bytes);
                return stage.render({ look: 'real', camera, ...size });
            });
            await reader.start();
            const there = await reader.withStage3D({ document: document(['view'], { type: 'model3d', props: { src: 'it.glb' } }) }, (stage) => stage.render({ look: 'real', camera, ...size }));
            const off = here.data.map((v, i) => Math.abs(v - there.data[i]!));
            expect(new Set(here.data).size).toBeGreaterThan(100);
            expect(off.reduce((a, b) => a + b, 0) / off.length).toBeLessThan(0.3);
        } finally {
            await reader.close();
            fs.rmSync(dir, { recursive: true });
        }
    }, BOOT_TIMEOUT_MS);

    it('says what is wrong with a solid where a frame is measured, once', async () => {
        const [first, second] = await engine.layout({ document: document(['view'], { type: 'arch', props: {} }), frames: [0, 1] });
        expect(first.issues).toHaveLength(1);
        expect(first.issues[0]).toMatchObject({ kind: 'data', nodeId: 'view-model', lacks: 'object', message: expect.stringMatching(/^A solid is missing from the picture: subtract > cut 3: knob \(torus\), segments: `segments`/) });
        expect(second.issues).toEqual([]);
    });

    it('says of a model that could not be made that it was not, not that it has no size', async () => {
        const mesh = (step: object) => ({ type: 'mesh3d', props: { geometry: { type: 'solid', v: 1, root: 'a', nodes: { a: step } } } });
        const review = (child: { type: string; props: object }) => engine.withStage3D({ document: document(['view'], child) }, (stage) => reviewStage3D(stage));
        await expect(review(mesh({ op: 'box', width: -1 }))).rejects.toThrow('the solid of "view-model" could not be made from its steps');
        await expect(review(mesh({ op: 'torus', radius: 1, segments: 'many' }))).rejects.toThrow('could not be made');
        // One of its two solids is there, and the picture is framed by that one.
        const { report, text } = await review({ type: 'arch', props: {} });
        expect(report.size).toEqual({ width: 3, height: 1.5, depth: 0.5 });
        expect(text.join('\n')).toContain('Not drawn: the solid of "view-model" could not be made from its steps.');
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
        const nodes = (step: object) => ({ type: 'mesh3d', props: { material: { lighting: { type: 'unlit' } }, fill: '#ffffff', position: [0, 1, 0], geometry: { type: 'solid', v: 1, root: 'a', nodes: { a: step } } } });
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
            const seen = pixels((await engine.renderImage({ document: document(['view'], { type, props: { material: { lighting: { type: 'unlit' } }, fill: '#ff0000', geometry: square, parts: { half: { fill: '#0000ff' } }, ...props } }) })).bytes);
            return { red: seen.filter(([r, , b]) => r > 80 && r > 2 * b).length, blue: seen.filter(([r, , b]) => b > 80 && b > 2 * r).length };
        };
        const one = await colours('mesh3d', {});
        expect(one.red).toBeGreaterThan(200);
        expect(Math.abs(one.red - one.blue)).toBeLessThan(60);
        expect(await colours('instances3d', { instances: [{}] })).toEqual(one);
    });

    it('shows the plain fill of a canvas through coloured glass as it shows a wall', async () => {
        const at = async (glass: object, view: object, ...behind: object[]) => {
            const drawn = document(['view'], { type: 'box3d', props: { width: 2, height: 2, depth: 0.4, position: [0, 1, 0], roughness: 0, material: { ior: 1.01, glass } } });
            const { nodes } = drawn.tracks[0].clip as { nodes: { props: object }[] };
            Object.assign(nodes[0].props, { lights: [], ...view });
            nodes.push(...behind as never[]);
            const issues = (await engine.layout({ document: drawn as never, frames: [0] }))[0]!.issues;
            return { colour: decodePng((await engine.renderImage({ document: drawn })).bytes).pixel(100, 50), issues: issues.map((i) => i.message) };
        };
        const wall = { id: 'wall', type: 'plane3d', parentId: 'view', layerOrder: 1, props: { width: 40, height: 40, position: [0, 0, -3], fill: '#d9d6d0', material: { lighting: { type: 'unlit' }, toneMapped: false } } };
        for (const tone of [undefined, 'neutral', 'none']) {
            for (const glass of [{ tint: '#e0a050' }, { tint: '#e0a050', thickness: 0.4 }, { tint: '#808080' }]) {
                const { colour, issues } = await at(glass, { tone, fill: ['#000000', '#d9d6d0'] });
                const beside = (await at(glass, { tone }, wall)).colour;
                expect(issues).toEqual([]);
                expect(Math.max(...colour.map((v, i) => Math.abs(v - beside[i]!))), JSON.stringify([tone, glass, colour, beside])).toBeLessThan(10);
            }
        }
        // Clear glass changes nothing, and the exposure is the scene's.
        expect((await at({}, { fill: '#d9d6d0' })).colour).toEqual([217, 214, 208, 255]);
        const plain = (await at({ tint: '#e0a050' }, { fill: '#d9d6d0', tone: { type: 'linear' } })).colour;
        const exposed = (await at({ tint: '#e0a050' }, { fill: '#d9d6d0', tone: { type: 'linear' }, exposure: 1 })).colour;
        expect(Math.max(...plain.map((v, i) => Math.abs(v - exposed[i]!)))).toBeLessThan(3);

        const gradient = { type: 'linear-gradient', colors: ['#d9d6d0', '#808080'] };
        expect((await at({ tint: '#e0a050' }, { fill: gradient })).issues).toEqual([expect.stringMatching(/^Glass colours what the scene has behind it/)]);
        expect((await at({}, { fill: gradient })).issues).toEqual([]);
        expect((await at({ tint: '#e0a050' }, {})).issues).toEqual([]);
    });

    it('opens a project engine 1 lit, whatever of it is gone, and draws its solids', async () => {
        const gone = {
            zoom: 5, fogNear: 1, fogFar: 9, fog: '#abcdef', environment: { preset: 'studio' }, tone: { type: 'aces' }, exposure: -3, shadows: true,
            post: [{ type: 'dof', focus: 4 }, { type: 'bloom', params: {} }],
            lights: [{ type: 'directional', intensity: 2.4, shadow: { softness: 2 } }, { type: 'hemisphere' }, { type: 'point', decay: 2 }, { type: 'area' }, { type: 'spot', params: {} }, { type: 'sun', shadow: { bias: 1 } }, null],
        };
        const mesh = { wireframe: true, unlit: true, toon: 3, transmission: 1, normalMap: 'n.png', faces: [{ fill: 'red' }], layers: 4, material: { type: 'physical', color: 'red', params: {} }, geometry: { type: 'box' } };
        const old = document(['view'], { type: 'box3d', props: { position: [0, 1, 0], fill: '#ff0000', ...mesh } });
        Object.assign(old.tracks[0].clip.nodes[0].props, gone);
        Object.assign(old, { formatVersion: 3 });
        const { issues } = await engine.timeline({ document: old });
        expect(issues.length).toBeGreaterThan(20);
        expect(issues.filter(({ message }) => /new scale/.test(message))).toHaveLength(1);
        const red = pixels((await engine.renderImage({ document: old })).bytes).filter(([r, g, b]) => r > 100 && r > 1.5 * g && r > 1.5 * b);
        expect(red.length).toBeGreaterThan(300);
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
