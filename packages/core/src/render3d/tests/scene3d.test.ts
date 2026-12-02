import { describe, it, expect } from 'vitest';
import { Graphics3D } from '@/render3d/graphics3d';
import { Scene3D } from '@/render3d/scene3d';
import { Env, Fog, Mat, Post } from '@/render3d/builders';
import { Gpu, simKey3D } from '@/render3d/gpu';
import { simSteps3D } from '@/render3d/sims';

describe('Scene3D', () => {
    it('splices what a node draws into the scene at the current scope', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'a', transform: { position: [1, 0, 0] } });
        scene.draw(new Graphics3D().box().sphere());
        scene.end();

        expect(scene.ops().map((o) => o.kind)).toEqual(['push', 'mesh', 'mesh', 'pop']);
    });

    it('gives a drawable that states no shadow the shadow of the scope it is drawn in', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'a', transform: { shadow: 'receive' } });
        scene.draw(new Graphics3D().box().sphere({ shadow: false }).box({ position: [1, 0, 0] }));
        scene.begin({ id: 'b' });
        scene.draw(new Graphics3D().box());
        scene.end();
        scene.end();
        scene.draw(new Graphics3D().box());

        const shadows = scene.ops().flatMap((o) => (o.kind === 'mesh' ? [o.transform?.shadow] : []));
        // The scope's value; the op's own wins; position is kept; a scope that
        // states none and a draw outside any scope leave the op alone.
        expect(shadows).toEqual(['receive', false, 'receive', undefined, undefined]);
        expect(scene.ops().find((o) => o.kind === 'mesh' && o.transform?.position)).toBeDefined();
    });

    it('carries the node id as the group key — the renderer\'s identity slot', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'node-1', transform: { position: [0, 2, 0] } });
        scene.end();

        expect(scene.ops()[0]).toEqual({
            kind: 'push',
            transform: { position: [0, 2, 0], key: 'node-1' },
        });
    });

    it('carries the node’s time beside its key, for the shaders it draws', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'node-1', time: 1.5 });
        scene.end();

        expect(scene.ops()[0]).toEqual({ kind: 'push', transform: { key: 'node-1', time: 1.5 } });
    });

    it('takes a shader for its sky, its air and its post chain', () => {
        const source = 'fn sky(dir: vec3f) -> vec3f { return dir; }';
        const scene = new Scene3D().environment(Env.shader(source)).fog(Fog.volume(source)).post([Post.bloom(), Post.shader(source)]);
        expect(scene.environmentDescriptor()?.shader?.source).toBe(source);
        expect(scene.fogDescriptor()?.shader?.source).toBe(source);
        expect(scene.postEffects().map((effect) => effect.type)).toEqual(['bloom', 'shader']);
    });

    it('lists the simulations it reads once per node, with constant uniforms outside a clip', () => {
        const smoke = Gpu.sim({
            step: 0.5,
            textures: { dye: Gpu.grid([4, 4]) },
            uniforms: { heat: 2 },
            passes: [Gpu.kernel('@compute fn k() {}', { over: 'dye', uniforms: { gain: 3 } })],
            init: [Gpu.kernel('@compute fn k() {}', { over: 'dye', uniforms: { fill: 4 } })],
        });
        const baked = Gpu.program({
            textures: { out: Gpu.grid([4, 4]) },
            inputs: { textures: { dye: smoke.textures.dye } },
            passes: [Gpu.kernel('@compute fn k() {}', { over: 'out' })],
        });
        const read = Mat.shader('fn shade(in: SurfaceIn) -> vec4f { }', { textures: { dye: smoke.textures.dye, out: baked.textures.out } });
        const scene = new Scene3D();
        scene.begin({ id: 'a', time: 3 });
        scene.draw(new Graphics3D().box({ material: read }));
        scene.end();
        scene.environment(Env.shader('fn sky(dir: vec3f) -> vec3f { }', { textures: { dye: smoke.textures.dye } }));

        const track = { step: 0.5, values: [{ heat: 2, '0.gain': 3, 'init.0.fill': 4 }] };
        expect(scene.sims()).toEqual([
            { key: simKey3D('a', smoke), track },
            { key: simKey3D('', smoke), track },
        ]);
        expect(new Scene3D().draw(new Graphics3D().box()).sims()).toEqual([]);
    });

    it('counts a step within float error of taken as taken', () => {
        expect(simSteps3D(123 * (1 / 60), 1 / 60)).toBe(123);
        expect(simSteps3D(0.49, 0.5)).toBe(0);
        expect(simSteps3D(1.2, 0.5)).toBe(2);
        expect(simSteps3D(-1, 0.5)).toBe(0);
    });

    it('records lights as ops, so they nest with the tree', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'group' });
        scene.light({ type: 'directional', intensity: 2 });
        scene.end();

        expect(scene.ops().map((o) => o.kind)).toEqual(['push', 'light', 'pop']);
    });

    // A camera has a position, so it is placed in the hierarchy rather than set
    // as a scene-wide field — that is what lets one ride inside an animated rig.
    it('records the camera as an op and also reports the last one set', () => {
        const scene = new Scene3D();
        scene.begin({ id: 'rig', transform: { position: [0, 0, 10] } });
        scene.perspective({ fov: 45 });
        scene.end();

        expect(scene.ops().map((o) => o.kind)).toEqual(['push', 'camera', 'pop']);
        expect(scene.cameraDescriptor()).toEqual({ type: 'perspective', fov: 45 });
    });

    it('last writer wins for the scene-wide settings', () => {
        const scene = new Scene3D().perspective({ fov: 30 }).orthographic({ frustumHeight: 4 });
        expect(scene.cameraDescriptor()).toEqual({ type: 'orthographic', frustumHeight: 4 });

        // There is no background here any more — what is drawn behind a 3D scene
        // is the viewport's own 2D fill. The environment is the last-writer case.
        scene.environment({ preset: 'studio' }).environment({ src: '/dusk.hdr' });
        expect(scene.environmentDescriptor()).toEqual({ src: '/dusk.hdr' });
    });

    it('fog() coerces a bare Color, and its kind comes from which fields are set', () => {
        expect(new Scene3D().fog('#0b0d12').fogDescriptor()).toEqual({ color: '#0b0d12' });
        expect(new Scene3D().fog({ color: 'red', density: 0.1 }).fogDescriptor())
            .toEqual({ color: 'red', density: 0.1 });
        expect(new Scene3D().fog('red').fog(null).fogDescriptor()).toBeNull();
    });

    // `false` resolves to *null* rather than `{ enabled: false }`: there is one
    // question — are shadows on — and the renderer reads the absence, so an
    // "enabled: false" settings object would be a second way to say off.
    it('shadows() coerces booleans and settings alike', () => {
        expect(new Scene3D().shadows().shadowSettings()).toEqual({ enabled: true });
        expect(new Scene3D().shadows(true).shadowSettings()).toEqual({ enabled: true });
        expect(new Scene3D().shadows(false).shadowSettings()).toBeNull();
        expect(new Scene3D().shadows({ quality: 'high' }).shadowSettings())
            .toEqual({ enabled: true, quality: 'high' });
    });

    it('post() appends passes in order', () => {
        const scene = new Scene3D()
            .post({ type: 'bloom', strength: 0.4 })
            .post([{ type: 'ssao' }, { type: 'bloom' }]);

        expect(scene.postEffects().map((e) => e.type)).toEqual(['bloom', 'ssao', 'bloom']);
    });

    it('isEmpty is true until something drawable is recorded', () => {
        expect(new Scene3D().isEmpty()).toBe(true);
        // Settings and bare scoping still draw nothing.
        expect(new Scene3D().perspective().environment({ preset: 'studio' }).isEmpty()).toBe(true);
        const scoped = new Scene3D();
        scoped.begin({ id: 'a' });
        scoped.end();
        expect(scoped.isEmpty()).toBe(true);

        expect(new Scene3D().draw(new Graphics3D().box()).isEmpty()).toBe(false);
        expect(new Scene3D().light({ type: 'ambient' }).isEmpty()).toBe(false);
    });

    it('assertBalanced catches an unclosed scope', () => {
        const unclosed = new Scene3D();
        unclosed.begin({ id: 'a' });
        expect(() => unclosed.assertBalanced()).toThrow(/unclosed begin/);

        const extra = new Scene3D();
        extra.end();
        expect(() => extra.assertBalanced()).toThrow(/extra end/);

        const balanced = new Scene3D();
        balanced.begin({ id: 'a' });
        balanced.end();
        expect(() => balanced.assertBalanced()).not.toThrow();
    });

    it('assertBalanced reports how many scopes are open or surplus, in the exact message', () => {
        const unclosed = new Scene3D();
        unclosed.begin({ id: 'a' });
        unclosed.begin({ id: 'b' });
        unclosed.end();
        expect(() => unclosed.assertBalanced()).toThrow('Scene3D has 1 unclosed begin().');

        const extra = new Scene3D();
        extra.end();
        extra.end();
        expect(() => extra.assertBalanced()).toThrow('Scene3D has 2 extra end().');
    });

    it('a scene holding only a light is not empty, so it still takes a 3D pass', () => {
        const scene = new Scene3D().light({ type: 'hemisphere' });
        expect(scene.isEmpty()).toBe(false);
        expect(scene.ops().map((o) => o.kind)).toEqual(['light']);
    });
});
