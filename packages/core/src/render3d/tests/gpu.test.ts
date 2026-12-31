import { Solid } from '@/render3d/solid/solid';
import { describe, expect, it } from 'vitest';
import { Geo, Mat, Post, Tex } from '@/render3d/builders';
import { Buf, Gpu, isGpuBufferRef3D, isGpuTextureRef3D, programKey3D, simKey3D } from '@/render3d/gpu';
import { Graphics3D } from '@/render3d/graphics3d';
import { geometryBounds3D } from '@/render3d/bounds3d';
import { forEachProgram3D, forEachTexture3D, isTextureLike } from '@/render3d/walk';
import type { Material3D } from '@/render3d/material';
import { Scene3D } from '@/render3d/scene3d';

const STEP = '@compute @workgroup_size(64) fn step(@builtin(global_invocation_id) id: vec3u) { cells[id.x].height = u.rate; }';
const BAKE = '@compute @workgroup_size(8, 8) fn bake(@builtin(global_invocation_id) id: vec3u) { }';

const erode = (rate = 1, over: Partial<Parameters<typeof Gpu.program>[0]> = {}) => Gpu.program({
    types: 'struct Cell { height: f32, water: f32 }',
    buffers: { cells: Gpu.buffer({ type: 'Cell', count: 64 }) },
    textures: { relief: Gpu.grid([8, 8]) },
    uniforms: { rate },
    passes: [Gpu.kernel(STEP, { over: 'cells', repeat: 60 }), Gpu.kernel(BAKE, { over: 'relief' })],
    ...over,
});

const smoke = (buoyancy = 1) => Gpu.sim({
    step: 1 / 60, checkpoint: 2, seed: 7,
    textures: { dye: Gpu.grid([8, 8, 8], { format: 'r32float' }) },
    uniforms: { buoyancy },
    passes: [Gpu.kernel(BAKE, { over: 'dye', uniforms: { gain: 2 } })],
    init: [Gpu.kernel(BAKE, { over: [2, 2, 2] })],
});

describe('Gpu.program', () => {
    it('describes its specs, passes and uniforms, and hands out refs to what it owns', () => {
        const program = erode();
        expect(program).toMatchObject({
            gpu: 'program',
            types: 'struct Cell { height: f32, water: f32 }',
            bufferSpecs: { cells: { type: 'Cell', count: 64 } },
            textureSpecs: { relief: { size: [8, 8], format: 'rgba16float' } },
            inputs: {},
            uniforms: { rate: 1 },
            passes: [
                { kind: 'kernel', source: STEP, over: 'cells', repeat: 60 },
                { kind: 'kernel', source: BAKE, over: 'relief', repeat: 1 },
            ],
        });
        expect(program.buffers.cells).toEqual({ program, buffer: 'cells' });
        expect(program.textures.relief).toEqual({ program, texture: 'relief' });
        expect(isGpuBufferRef3D(program.buffers.cells)).toBe(true);
        expect(isGpuTextureRef3D(program.textures.relief)).toBe(true);
    });

    it('a ref is never taken for a texture descriptor', () => {
        expect(isTextureLike(erode().textures.relief)).toBe(false);
        expect(isTextureLike(Tex.shader('fn texel(in: TexelIn) -> vec4f {}', { width: 2, height: 2, wrapS: 'repeat' }))).toBe(false);
    });

    it('Gpu.sim adds its step, checkpoint, seed and first passes', () => {
        expect(smoke()).toMatchObject({
            gpu: 'sim', step: 1 / 60, checkpoint: 2, seed: 7,
            textureSpecs: { dye: { size: [8, 8, 8], format: 'r32float' } },
            passes: [{ kind: 'kernel', over: 'dye', uniforms: { gain: 2 } }],
            init: [{ kind: 'kernel', over: [2, 2, 2], repeat: 1 }],
        });
        expect(() => Gpu.sim({ step: 0, passes: [Gpu.kernel(BAKE, { over: [1, 1, 1] })] })).toThrow(/`step` must be seconds above 0/);
    });

    it('Tex.shader and Buf.compute are programs of one pass', () => {
        const texel = Tex.shader('fn texel(in: TexelIn) -> vec4f {}', { width: 4, height: 2, wrapS: 'repeat', textures: { wood: '/wood.png' } });
        expect(texel).toMatchObject({ texture: 'texels', wrapS: 'repeat' });
        expect(texel.program).toMatchObject({
            gpu: 'program',
            textureSpecs: { texels: { size: [4, 2], format: 'rgba16float' } },
            inputs: { textures: { wood: '/wood.png' } },
            passes: [{ kind: 'texel', over: 'texels' }],
        });

        const element = Buf.compute('fn element(i: u32, time: f32) -> Element {}', { count: 5, types: 'struct Element { p: vec3f }' });
        expect(element.buffer).toBe('elements');
        expect(element.program).toMatchObject({
            types: 'struct Element { p: vec3f }',
            bufferSpecs: { elements: { type: 'Element', count: 5 } },
            passes: [{ kind: 'element', over: 'elements' }],
        });
    });

    it('a draw names the program’s own grids', () => {
        const pass = Gpu.draw('@vertex fn v() {} @fragment fn f() {}', { count: 3, targets: ['relief'], blend: 'additive', topology: 'line-list' });
        expect(erode(1, { passes: [pass] }).passes).toEqual([
            { kind: 'draw', source: pass.source, count: 3, targets: ['relief'], blend: 'additive', topology: 'line-list' },
        ]);
        const lost = Gpu.draw('@vertex fn v() {}', { count: 3, targets: ['sky'] });
        expect(() => erode(1, { passes: [lost] })).toThrow(/target "sky" is none of its textures/);
    });

    it('refuses what it could not run, at the call', () => {
        const bake = Gpu.kernel(BAKE, { over: 'nothing' });
        expect(() => erode(1, { passes: [bake] })).toThrow(/runs over "nothing"/);
        expect(() => erode(1, { passes: [] })).toThrow(/at least one pass/);
        expect(() => erode(1, { inputs: { textures: { cells: '/a.png' } } })).toThrow(/"cells" twice/);
        expect(() => Gpu.buffer({ type: 'f32', count: 0 })).toThrow(/count must be a whole number above 0/);
        expect(() => Gpu.grid([4, 2.5])).toThrow(TypeError);
        expect(() => Gpu.kernel(STEP, { over: 'cells', repeat: 0 })).toThrow(/repeat/);
    });
});

describe('programKey3D', () => {
    it('is the structure: the same for two builds and for any uniform value', () => {
        expect(programKey3D(erode(1))).toBe(programKey3D(erode(2)));
        expect(programKey3D(smoke(1))).toBe(programKey3D(smoke(9)));
        expect(simKey3D('node', smoke())).toBe(`node|${programKey3D(smoke())}`);
    });

    it('moves with a source, a size, a step, a starting value, or what it reads', () => {
        const keys = [
            erode(),
            erode(1, { passes: [Gpu.kernel(STEP, { over: 'cells' })] }),
            erode(1, { textures: { relief: Gpu.grid([8, 16]) } }),
            erode(1, { buffers: { cells: Gpu.buffer({ type: 'Cell', count: 64, init: [1, 2] }) } }),
            erode(1, { buffers: { cells: Gpu.buffer({ type: 'Cell', count: 64, init: [1, 3] }) } }),
            erode(1, { inputs: { textures: { wood: '/wood.png' } } }),
            erode(1, { inputs: { textures: { dye: smoke().textures.dye } } }),
            smoke(),
        ].map(programKey3D);
        expect(new Set(keys).size).toBe(keys.length);
    });
});

describe('GPU geometry, particles and volumes', () => {
    const surf = Gpu.program({
        buffers: { verts: Gpu.buffer({ type: 'f32', count: 9 }), tris: Gpu.buffer({ type: 'u32', count: 3 }), args: Gpu.buffer({ type: 'u32', count: 5 }) },
        passes: [Gpu.kernel('@compute fn k() {}', { over: 'verts' })],
    });

    it('Geo.gpu draws a program’s buffers, with no bounds core could know', () => {
        const geometry = Geo.gpu({ vertices: surf.buffers.verts, indices: surf.buffers.tris, indirect: surf.buffers.args });
        expect(geometry).toEqual({ type: 'gpu', vertices: surf.buffers.verts, indices: surf.buffers.tris, indirect: surf.buffers.args });
        expect(geometryBounds3D(geometry)).toBeNull();
    });

    it('records particles on a unit quad unless given a geometry', () => {
        const material = Mat.shader('fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }');
        const [op] = new Graphics3D().particles({ count: 100, material, from: surf.buffers.verts, sort: 'depth', soft: 0.4 }).ops();
        expect(op).toMatchObject({
            kind: 'particles', count: 100, material, from: surf.buffers.verts, sort: 'depth', soft: 0.4,
            geometry: Solid.plane({ width: 1, height: 1 }),
        });
        expect(() => new Graphics3D().particles({ count: 1.5, material })).toThrow(/count/);
    });

    it('records a volume with its transform, and counts both as drawn', () => {
        const material = Mat.volume('fn medium(in: VolumeIn) -> Medium { return new_medium(in); }');
        const g3 = new Graphics3D().volume({ width: 8, height: 10, depth: 8, material, position: [0, 5, 0] });
        expect(g3.ops()).toEqual([{ kind: 'volume', width: 8, height: 10, depth: 8, material, transform: { position: [0, 5, 0] } }]);
        expect(new Scene3D().draw(g3).isEmpty()).toBe(false);
    });
});

describe('what a scene reads', () => {
    it('visits the images of every shader and of every program behind it', () => {
        const baked = Gpu.program({
            textures: { out: Gpu.grid([4, 4]) },
            inputs: { textures: { seed: '/seed.png' } },
            passes: [Gpu.kernel(BAKE, { over: 'out' })],
        });
        const twice = Gpu.program({
            textures: { out: Gpu.grid([4, 4]) },
            inputs: { textures: { first: baked.textures.out, grain: '/grain.png' } },
            passes: [Gpu.kernel(BAKE, { over: 'out' })],
        });
        const g3 = new Graphics3D().box({ material: Mat.shader('fn shade(in: SurfaceIn) -> vec4f {}', { textures: { wood: '/wood.png', a: twice.textures.out, b: twice.textures.out } }) });
        const seen: unknown[] = [];
        forEachTexture3D(g3, (texture) => seen.push(texture));
        expect(seen).toEqual(['/wood.png', '/seed.png', '/grain.png']);
    });

    it('ends on a program that reads itself', () => {
        const program = smoke() as { inputs: unknown } & ReturnType<typeof smoke>;
        (program as { inputs: object }).inputs = { textures: { self: program.textures.dye } };
        const visited: unknown[] = [];
        forEachProgram3D(
            new Graphics3D().box({ material: Mat.shader('fn shade(in: SurfaceIn) -> vec4f {}', { textures: { dye: program.textures.dye } }) }),
            (found) => visited.push(found),
        );
        expect(visited).toEqual([program]);
        expect(programKey3D(program)).toEqual(expect.any(String));
    });

    it('visits a program once per node that reads it, with that node’s time', () => {
        const program = smoke();
        const draw = () => new Graphics3D().volume({ material: Mat.volume('fn medium(in: VolumeIn) -> Medium {}', { textures: { dye: program.textures.dye } }) });
        const scene = new Scene3D();
        scene.elapsed = 9;
        scene.begin({ id: 'a', time: 1 });
        scene.draw(draw().volume({ material: Mat.volume('fn medium(in: VolumeIn) -> Medium {}', { textures: { dye: program.textures.dye } }) }));
        scene.end();
        scene.begin({ id: 'b', time: 2 });
        scene.draw(draw());
        scene.end();
        scene.draw(draw());
        const visited: unknown[] = [];
        forEachProgram3D(scene, (_program, node, time) => visited.push([node, time]));
        expect(visited).toEqual([['a', 1], ['b', 2], ['', 9]]);
    });
});

describe('Gpu.scene', () => {
    const shapes = (pass: Partial<Parameters<typeof Gpu.scene>[0]> = {}, grid = Gpu.grid('frame')) =>
        Gpu.program({ textures: { shapes: grid }, passes: [Gpu.scene({ into: 'shapes', ...pass })] });

    it('is a pass with what it draws and of what, into a grid as large as the picture', () => {
        const material = Mat.lit({ fill: 'white' });
        const program = shapes({ only: ['hero'], material });
        expect(program.passes).toEqual([{ kind: 'scene', into: 'shapes', only: ['hero'], material }]);
        expect(program.textureSpecs.shapes).toEqual({ size: 'frame', format: 'rgba16float' });
    });

    it('is refused where it can not draw', () => {
        expect(() => shapes({ into: 'forms' })).toThrow(/none of its textures/);
        expect(() => shapes({}, Gpu.grid([8, 8], { format: 'r32float' }))).toThrow(/rgba16float/);
        expect(() => shapes({}, Gpu.grid([8, 8, 8]))).toThrow(/two sides/);
        expect(() => shapes({ only: 'hero' as never })).toThrow(/list of nodes/);
        expect(() => Gpu.sim({ step: 1, textures: { shapes: Gpu.grid([8, 8]) }, passes: [Gpu.scene({ into: 'shapes' })] })).toThrow(/can't draw the scene/);
        expect(() => Gpu.sim({ step: 1, textures: { dye: Gpu.grid('frame') }, passes: [Gpu.kernel(BAKE, { over: 'dye' })] })).toThrow(/Give it a size/);
    });

    it('keeps its key while its material changes, and shows what that reads', () => {
        const baked = erode();
        const of = (fill: string) => shapes({ material: Mat.lit({ fill, maps: { roughness: '/rough.png' } }) });
        expect(programKey3D(of('red'))).toBe(programKey3D(of('blue')));
        expect(programKey3D(shapes({ only: ['a'] }))).not.toBe(programKey3D(shapes({ only: ['b'] })));
        const inked = (material: Material3D) => new Scene3D().post([Post.shader('fn post(in: PostIn) -> vec4f { return sample_shapes(in.uv); }', { textures: shapes({ material }).textures })]);
        const seen: unknown[] = [];
        forEachTexture3D(inked(Mat.lit({ maps: { roughness: '/rough.png' } })), (texture) => seen.push(texture));
        expect(seen).toEqual(['/rough.png']);
        const programs: unknown[] = [];
        forEachProgram3D(inked(Mat.shader('fn shade(in: SurfaceIn) -> vec4f {}', { textures: { relief: baked.textures.relief } })), (program) => programs.push(program));
        expect(programs).toHaveLength(2);
        expect(programs[1]).toBe(baked);
    });
});
