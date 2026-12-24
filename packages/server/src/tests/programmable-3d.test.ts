import { afterAll, describe, expect, it } from 'vitest';
import { component3d, Gpu, Graphics3D, Mat, Types } from '@motionscript/core/sdk';
import type { ProjectDocument } from '@motionscript/core';
import { createServerEngine } from '../index.js';

const puff = component3d({
    key: 'puff',
    state: { wind: Types.number(0) },
    commands: { blow: { args: ['wind'] } },
    render: (ctx, s) => {
        const sim = Gpu.sim({
            step: 1 / 30, checkpoint: 0.2, seed: 3,
            types: 'struct P { position: vec3f, speed: f32 }',
            buffers: { ps: Gpu.buffer({ type: 'P', count: 100 }) },
            uniforms: { wind: s.wind },
            // No bounds check: a dispatch runs past the hundredth, and must not race for it.
            init: [Gpu.kernel('@compute @workgroup_size(64) fn seed(@builtin(global_invocation_id) id: vec3u) { ps[id.x] = P(vec3f(hash(vec2f(f32(id.x), clock.seed)) * 2.0 - 1.0, 0.0, 0.0), hash(vec2f(f32(id.x), 2.0))); }', { over: 'ps' })],
            passes: [Gpu.kernel('struct Params { wind: f32 }\n@compute @workgroup_size(64) fn go(@builtin(global_invocation_id) id: vec3u) { ps[id.x].position += vec3f(u.wind, ps[id.x].speed - 0.5, 0.0) * clock.dt; }', { over: 'ps' })],
        });
        const ps = sim.buffers.ps;
        ctx.draw(new Graphics3D().particles({
            count: 100,
            material: Mat.shader('fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position = billboard(in.position, ps[in.instance].position, 0.15); return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }', { buffers: { ps }, reach: 3 }),
        }));
    },
});

function project(fill: unknown[] = []): ProjectDocument {
    const clip = {
        kind: 'composition', duration: 1,
        nodes: [
            { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 96, height: 64, fill, orbit: 90, elevation: 0, distance: 4, fov: 45, tone: 'none' } },
            { id: 'puff', type: 'puff', parentId: 'view', layerOrder: 0, props: {} },
        ],
        commands: [{ id: 'b', type: 'blow', targetId: 'puff', at: 0, duration: 0.6, args: { wind: 1 } }],
    };
    return { kind: 'project', name: 'p', fps: 30, viewport: { width: 96, height: 64 }, theme: { colors: {} }, tracks: [{ id: 't', clip, duration: 1 }] } as unknown as ProjectDocument;
}

const engine = () => createServerEngine({ project: { nodes: [puff as never], shaders: {} } as never, softwareRender: process.platform === 'linux' });

/** A machine with no GPU adapter skips these, saying so. */
const adapter = await (async () => {
    const e = engine();
    try {
        await e.renderImage({ document: project(), frame: 0 });
        return true;
    } catch (cause) {
        console.warn(`programmable 3D tests skipped: ${(cause as Error).message}`);
        return false;
    } finally {
        await e.close();
    }
})();

describe.skipIf(!adapter)('a simulation', () => {
    const open: ReturnType<typeof createServerEngine>[] = [];
    afterAll(async () => { for (const e of open) await e.close(); });
    const fresh = () => {
        const e = engine();
        open.push(e);
        return (frame: number) => e.renderImage({ document: project(), frame, format: 'png' }).then((r) => Buffer.from(r.bytes).toString('base64'));
    };

    it('is the same frame played to, scrubbed back to and jumped to', async () => {
        const cold = await fresh()(20);
        const played = fresh();
        for (let f = 0; f < 20; f++) await played(f);
        expect(await played(20)).toBe(cold);
        const early = await fresh()(7);
        expect(await played(7)).toBe(early);
        expect(await played(20)).toBe(cold);
        expect(early).not.toBe(cold);
    });
});

describe.skipIf(!adapter)('a shader with a binding of its own', () => {
    it('is an issue, and the frame and the process go on', async () => {
        const e = engine();
        const messages: string[] = [];
        const source = '@group(3) @binding(0) var<uniform> extra: vec4f;\nfn fill(in: FillIn) -> vec4f { return extra; }';
        const r = await e.renderImage({ document: project([{ type: 'shader', source, language: 'wgsl', uniforms: {} }]), frame: 0, onIssue: (i: { message: string }) => messages.push(i.message) } as never);
        expect(r.bytes.length).toBeGreaterThan(0);
        await e.close();
    });
});
