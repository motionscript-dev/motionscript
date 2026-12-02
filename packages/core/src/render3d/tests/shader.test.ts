import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { component3d } from '@/components/factory/component3d';
import { Types } from '@/components/factory/types';
import { Env, Fog, Mat, Post, Tex } from '@/render3d/builders';
import { Buf, Gpu } from '@/render3d/gpu';
import { Graphics3D } from '@/render3d/graphics3d';
import { Scene3D } from '@/render3d/scene3d';

const SURFACE = 'struct Params { amount: f32, tint: vec4f, on: f32 }\nfn surface(in: SurfaceIn) -> Surface { return new_surface(in); }';
const WGSL = { language: 'wgsl', contract: 1 };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => { }); });
afterEach(() => { warn.mockRestore(); });

describe('shader builders', () => {
    it('Mat.shader with a source is a WGSL surface, its material fields beside what it reads', () => {
        const foam = Tex.shader('fn texel(in: TexelIn) -> vec4f { return vec4f(1.0); }', { width: 8, height: 8 });
        const drops = Buf.compute('struct Element { p: vec3f }\nfn element(i: u32, time: f32) -> Element { }', { count: 4 });
        expect(Mat.shader(SURFACE, {
            uniforms: { amount: 0.4, tint: [1, 0, 0, 1], on: true },
            textures: { foam, wood: '/wood.png' },
            buffers: { drops },
            mirror: true, reach: 2, faces: 'both', opacity: 0.5,
        })).toEqual({
            type: 'surface', source: SURFACE, ...WGSL,
            uniforms: { amount: 0.4, on: 1, tint: [1, 0, 0, 1] },
            textures: { foam, wood: '/wood.png' },
            buffers: { drops },
            mirror: true, reach: 2, faces: 'both', opacity: 0.5,
        });
        expect(Mat.shader(SURFACE)).toEqual({ type: 'surface', source: SURFACE, ...WGSL });
    });

    it('Mat.shader with an object is still the old GLSL descriptor, as given', () => {
        expect(Mat.shader({ vertex: 'v', fragment: 'f', uniforms: { uTime: 1 } }))
            .toEqual({ type: 'shader', vertex: 'v', fragment: 'f', uniforms: { uTime: 1 } });
    });

    it('builds a volume, a sky, an air and a post pass around the same source', () => {
        const source = 'struct Params { density: f32 }\nfn medium(in: VolumeIn) -> Medium { return new_medium(in); }';
        const shader = { source, ...WGSL, uniforms: { density: 3 } };
        const inputs = { uniforms: { density: 3 } };
        expect(Mat.volume(source, { ...inputs, steps: 32 })).toEqual({ type: 'volume', ...shader, steps: 32 });
        expect(Env.shader(source, { ...inputs, intensity: 2, background: true })).toEqual({ shader, intensity: 2, background: true });
        expect(Fog.volume(source, { ...inputs, steps: 24, reach: 90 })).toEqual({ shader, steps: 24, reach: 90 });
        expect(Post.shader(source, inputs)).toEqual({ type: 'shader', ...shader });
    });

    it('builds what is not a shader as today’s plain settings', () => {
        expect(Env.studio({ intensity: 0.5 })).toEqual({ preset: 'studio', intensity: 0.5 });
        expect(Fog.linear({ color: 'white', near: 2, far: 9 })).toEqual({ color: 'white', near: 2, far: 9 });
        expect(Fog.exp({ density: 0.1 })).toEqual({ density: 0.1 });
        expect(Post.bloom({ threshold: 1, strength: 0.6 })).toEqual({ type: 'bloom', threshold: 1, strength: 0.6 });
    });

    it('leaves its options alone', () => {
        const options = Object.freeze({ uniforms: Object.freeze({ amount: 1 }), textures: Object.freeze({ wood: '/wood.png' }) });
        expect(Mat.shader(SURFACE, options)).toEqual(Mat.shader(SURFACE, options));
    });

    it('refuses a name WGSL could not read, naming it', () => {
        expect(() => Mat.shader(SURFACE, { uniforms: { u_amount: 1 } })).toThrow(/Mat\.shader: uniform "u_amount"/);
        expect(() => Mat.shader(SURFACE, { textures: { Foam: '/foam.png' } })).toThrow(/Mat\.shader: texture "Foam"/);
        expect(() => Post.shader(SURFACE, { uniforms: { '2d': 1 } })).toThrow(TypeError);
        expect(() => Tex.shader(SURFACE, { width: 4, height: 4, textures: { 'a-b': '/a.png' } })).toThrow(/Tex\.shader: texture "a-b"/);
        expect(() => Gpu.kernel('@compute fn k() {}', { over: 'cells', uniforms: { Big: 1 } })).toThrow(/Gpu\.kernel: uniform "Big"/);
    });

    it('refuses a ninth texture, and a shader with no source', () => {
        const textures = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`t${i}`, '/a.png']));
        expect(() => Mat.shader(SURFACE, { textures })).toThrow(/names 9 textures.*at most 8/);
        expect(() => Mat.volume('  ')).toThrow(/Mat\.volume needs its WGSL source/);
    });

    it('takes a component’s whole state, and of it what a shader can read', () => {
        const Water = component3d({
            key: 'testWater',
            state: { amount: Types.number(0.3), tint: Types.color('#ff0000') },
            render: (ctx, s) => ctx.draw(new Graphics3D().box({ material: Mat.shader(SURFACE, { uniforms: { ...s } }) })),
        });
        const scene = new Scene3D();
        new Water().render(scene);
        const op = scene.ops().find((o) => o.kind === 'mesh');
        expect(op?.kind === 'mesh' && op.material).toMatchObject({ uniforms: { amount: 0.3, tint: [1, 0, 0, 1], visible: 1 } });
        expect(warn).not.toHaveBeenCalled();
    });

    it('reports a uniform it cannot bind once, by name, and only when the source reads it', () => {
        const state = { amount: 'lots', rotationOrder: 'XYZ', quaternion: { x: 0 }, lookAt: undefined, x: 1 } as Record<string, unknown>;
        for (let frame = 0; frame < 3; frame++) {
            expect(Mat.shader(SURFACE, { uniforms: state }).uniforms).toEqual({ x: 1 });
        }
        expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([expect.stringContaining('uniform "amount"')]);
    });
});
