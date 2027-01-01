import { afterAll, describe, expect, it } from 'vitest';
import { askedSurface, transformMatrix4, type BufferGeometry3D, type ProjectDocument } from '@motionscript/core';
import { component3d, Gpu, Graphics3D, Mat, Types, type GpuSurface3D } from '@motionscript/core/sdk';
import { createServerEngine } from '../index.js';
import { decodePng } from './server.fixtures.js';

/** Hills of `n` × `n` squares over 4 × 4, by their triangles. */
function hills(n: number, high = 0.5): BufferGeometry3D {
    const position: number[] = [], index: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const x = (i / n - 0.5) * 4, z = (j / n - 0.5) * 4;
        position.push(x, high * Math.sin(x * 2.1 + 0.3) * Math.cos(z * 1.7), z);
        if (i < n && j < n) { const a = j * (n + 1) + i; index.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    }
    return { type: 'buffer', position, index };
}

const SIDE = 32, COUNT = SIDE * SIDE;
const random = (k: number) => { const v = Math.sin(k * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
const points = Array.from({ length: COUNT }, (_, i) => [0, 1, 2].map((k) => (random(i * 3 + k) - 0.5) * (k === 1 ? 3 : 5)));
const SPOT = { position: [0.4, -0.3, 0.2], rotation: [20, 35, -15], scale: [1.2, 0.8, 1] } as const;
/** Fills the picture with a square per question: green where the answer is right. */
const board = (right: unknown) => new Graphics3D().plane({ width: 40, height: 40, material: Mat.shader(`fn shade(in: SurfaceIn) -> vec4f { let c = vec2u(clamp(in.screen * ${SIDE}.0, vec2f(0.0), vec2f(${SIDE - 1}.0))); return vec4f(mix(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), right[c.y * ${SIDE}u + c.x].x), 1.0); }`, { buffers: { right } as never }) });
const check = (key: string, surface: GpuSurface3D, expected: number[], body: string, step?: number) => component3d({
    key, state: {},
    render: (ctx) => {
        const o = {
            buffers: { asked: Gpu.buffer({ type: 'vec4f', count: COUNT * 2, init: expected }), right: Gpu.buffer({ type: 'vec4f', count: COUNT }) },
            inputs: { surfaces: { land: surface } },
            passes: [Gpu.kernel(`@compute @workgroup_size(64) fn go(@builtin(global_invocation_id) id: vec3u) { let i = id.x; let p = asked[i * 2u].xyz; let want = asked[i * 2u + 1u]; ${body} }`, { over: 'right' })],
        };
        ctx.draw(board((step ? Gpu.sim({ ...o, step }) : Gpu.program(o)).buffers.right));
    },
});

const LAND = hills(40);
const near = askedSurface(LAND, transformMatrix4(SPOT as never, null)), REACH = 0.9;
const ask = expected(false), inside = expected(true);
/** What core itself says is nearest: the second opinion. A ray to the border of a sheet may as well miss it. */
function expected(noBorder: boolean): number[] {
    const out: number[] = [], m = near.frame ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (const p of points) {
        const o = p.map((v, k) => v - m[12 + k]!), q = [0, 4, 8].map((c) => o[0]! * m[c]! + o[1]! * m[c + 1]! + o[2]! * m[c + 2]!);
        const hit = near.surface.near(q[0]!, q[1]!, q[2]!, REACH);
        const at = hit && [0, 1, 2].map((k) => m[k]! * hit.at[0]! + m[4 + k]! * hit.at[1]! + m[8 + k]! * hit.at[2]! + m[12 + k]!);
        const border = hit && (Math.abs(hit.at[0]!) > 2.399 || Math.abs(hit.at[2]!) > 1.999);
        out.push(p[0]!, p[1]!, p[2]!, 0, ...(at && !(noBorder && border) ? [...at, 1] : [0, 0, 0, 0]));
    }
    return out;
}
const NEAREST = 'let s = nearest_land(p, 0.9); let ok = s.hit == (want.w > 0.5) && (!s.hit || (distance(s.position, want.xyz) < 5e-4 && abs(s.distance - distance(p, want.xyz)) < 5e-6 && (s.distance < 1e-3 || (dot(p - s.position, s.normal) > 0.0) == s.front || abs(dot(normalize(p - s.position), s.normal)) < 0.4))); right[i] = vec4f(select(0.0, 1.0, ok));';
/** A ray to where a point of the surface is meets it, or something before it, and never what is behind. */
const TRACE = 'if (want.w < 0.5) { right[i] = vec4f(1.0); return; } let d = want.xyz - p; let s = trace_land(p, d * 3.0); let near = nearest_land(s.position, 0.01); right[i] = vec4f(select(0.0, 1.0, s.hit && s.distance <= length(d) + 2e-4 && s.distance >= length(d) - 2e-4 && near.hit && near.distance < 2e-4 && dot(d, s.normal) < 0.3 * length(d) == s.front));';

/** A marble that falls onto a tray and stays on it, however the tray moves and turns. */
const marble = component3d({
    key: 'marble', state: {},
    render: (ctx) => {
        const sim = Gpu.sim({
            step: 1 / 60, checkpoint: 0.25,
            buffers: { ball: Gpu.buffer({ type: 'vec4f', count: 2, init: [0.2, 0.8, 0.1, 0, 0, 0, 0, 0] }) },
            inputs: { surfaces: { tray: { node: 'tray' } } },
            passes: [Gpu.kernel('@compute @workgroup_size(1) fn go() { var v = ball[1].xyz + vec3f(0.0, -9.8, 0.0) * clock.dt; var p = ball[0].xyz + v * clock.dt; let s = nearest_tray(p, 0.25); if (s.hit) { let out = select(-1.0, 1.0, s.front) * (p - s.position) / max(s.distance, 1e-6); p = s.position + out * 0.25; v -= out * min(dot(v, out), 0.0); v *= 0.96; } ball[0] = vec4f(p, 1.0); ball[1] = vec4f(v, 0.0); }', { over: [1, 1, 1] })],
        });
        ctx.draw(new Graphics3D().sphere({ radius: 0.25, material: Mat.shader('fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position = in.position + ball[0].xyz; return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }', { buffers: { ball: sim.buffers.ball }, reach: 4 }) }));
    },
});
const SIM_LAND = hills(24, 0.2);
const tray = component3d({ key: 'tray', state: { size: Types.number(1) }, render: (ctx) => ctx.draw(new Graphics3D().mesh(SIM_LAND, { fill: '#00ff00', scale: 0.7 })) });

const NODES = [
    check('near', { geometry: LAND, ...SPOT }, ask, NEAREST), check('nearSim', { geometry: LAND, ...SPOT }, ask, NEAREST, 0.1),
    check('ray', { geometry: LAND, ...SPOT }, inside, TRACE), marble, tray,
];
function project(nodes: object[], commands: object[] = [], size = [64, 64], camera: object = { orbit: 90, elevation: 0 }): ProjectDocument {
    const [width, height] = size;
    const clip = {
        kind: 'composition', duration: 2, commands,
        nodes: [{ id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width, height, fill: '#000000', distance: 5, fov: 45, tone: null, shadows: false, ...camera } }, ...nodes.map((n, i) => ({ parentId: 'view', layerOrder: i, props: {}, ...n }))],
    };
    return { kind: 'project', name: 'p', fps: 30, viewport: { width, height }, theme: { colors: {} }, tracks: [{ id: 't', clip, duration: 2 }] } as unknown as ProjectDocument;
}
const engine = () => createServerEngine({ project: { nodes: NODES as never, shaders: {} } as never, softwareRender: process.platform === 'linux' });
const open: ReturnType<typeof createServerEngine>[] = [];
afterAll(async () => { for (const e of open) await e.close(); });
const fresh = () => { const e = engine(); open.push(e); return e; };
const raw = async (e: ReturnType<typeof engine>, document: ProjectDocument, frame: number) => Buffer.from((await e.renderImage({ document, frame, format: 'png' })).bytes).toString('base64');

const adapter = await (async () => {
    try {
        await raw(fresh(), project([{ id: 'tray', type: 'tray' }]), 0);
        return true;
    } catch (cause) {
        console.warn(`asked surface tests skipped: ${(cause as Error).message}`);
        return false;
    }
})();

describe.skipIf(!adapter)('a surface a kernel asks about', () => {
    /** Where a question was answered wrongly, by the red in the picture. */
    const wrong = async (type: string, frame = 0) => {
        const e = fresh(), document = project([{ id: 'it', type }]), { bytes } = await e.renderImage({ document, frame, format: 'png' });
        const { pixel } = decodePng(bytes);
        let red = 0, green = 0;
        for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const [r, g] = pixel(x, y); if (r! > 128) red++; if (g! > 128) green++; }
        return [red, green];
    };

    it('answers what core says is nearest, wherever it stands', async () => {
        expect(ask.filter((_, i) => i % 8 === 7 && ask[i] === 1).length).toBeGreaterThan(300);
        expect(await wrong('near')).toEqual([0, 64 * 64]);
        expect(await wrong('nearSim', 5)).toEqual([0, 64 * 64]);
    });

    it('is met by a ray where it is', async () => {
        expect(await wrong('ray')).toEqual([0, 64 * 64]);
    });

    const slide = { id: 'm', type: 'moveTo', targetId: 'tray', at: 0.4, duration: 1, args: { y: 0.6, x: 0.3 } }, tilt = { id: 'r', type: 'to', targetId: 'tray', at: 0.5, duration: 1, args: { rotationZ: 12 } };
    const doc = project([{ id: 'tray', type: 'tray' }, { id: 'ball', type: 'marble' }], [slide, tilt], [96, 64], { orbit: 20, elevation: 25 });

    it('moves under what is simulated on it, the same however a frame is reached', async () => {
        const cold = await raw(fresh(), doc, 40), played = fresh();
        for (let f = 0; f < 40; f += 1) await raw(played, doc, f);
        expect(await raw(played, doc, 40)).toBe(cold);
        const early = await raw(fresh(), doc, 17);
        expect(await raw(played, doc, 17)).toBe(early);
        expect(early).not.toBe(cold);
        const [{ issues }] = await fresh().layout({ document: doc, frames: [40] }) as unknown as [{ issues: unknown[] }];
        expect(issues).toEqual([]);
    }, 60_000);
});
