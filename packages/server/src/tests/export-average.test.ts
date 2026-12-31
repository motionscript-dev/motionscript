import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Post } from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { NativeSink } from '../native/sink.js';
import { BOOT_TIMEOUT_MS } from './server.fixtures.js';

const W = 120, H = 68, N = 2;

const document = (nodes: object[], k = 1, commands: object[] = [], duration = 0.1) => ({
    kind: 'project' as const, name: 'p', fps: 10, viewport: { width: W * k, height: H * k },
    tracks: [{ id: 't', duration, clip: { kind: 'composition', duration, commands, nodes: nodes.map((node, layerOrder) => ({ parentId: null, layerOrder, ...node })) } }],
});
const view = (props: object = {}, k = 1) => ({ id: 'view', type: 'canvas3d', props: { width: W * k, height: H * k, fill: '#000000', orbit: 25, elevation: 18, distance: 8, fov: 40, tone: null, environment: null, indirect: false, lights: [{ type: 'ambient', intensity: 1 }], ...props } });
const bars = (fill: string) => Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, type: 'box3d', parentId: 'view', props: { x: (i - 4) * 0.7, width: 0.05, height: 3, depth: 0.05, rotationZ: i * 4, fill } }));

const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
/** The light a picture of `W` by `H`, drawn `across` times as large, has more or less of than its `ground`. */
const light = (reds: number[], ground: number, across = 1) => Math.abs(reds.reduce((sum, v) => sum + linear(v) - linear(ground), 0)) / across ** 2;
const reds = (px: Uint8Array) => Array.from({ length: px.length / 4 }, (_, i) => px[i * 4]!);
/** The frame's own average: of stored values. */
const averaged = (px: Uint8Array) => {
    const at = (x: number, y: number) => px[(y * W * N + x) * 4]!;
    return Array.from({ length: W * H }, (_, i) => [i % W * N, Math.floor(i / W) * N] as const).map(([x, y]) => (at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1)) / 4);
};

describe('3D in an export that is drawn larger and averaged down', () => {
    let engine: MotionScriptServerEngine;
    let frames: Uint8Array[] = [];
    /** Leaves 3D to the frame's own average. */
    let plain = false;

    beforeAll(async () => {
        vi.spyOn(NativeSink.prototype, 'start').mockImplementation(async function (this: NativeSink) {
            if (plain) this['options'].context.oversample = 1;
        });
        vi.spyOn(NativeSink.prototype, 'addFrame').mockImplementation(async function (this: NativeSink) {
            frames.push(new Uint8Array(await this['options'].context.readPixels()));
        });
        vi.spyOn(NativeSink.prototype, 'finalize').mockImplementation(async () => new Uint8Array(1));
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        vi.restoreAllMocks();
        await engine?.close();
    });

    const exported = async (of: object, more: object = {}, left = false) => {
        frames = [];
        plain = left;
        await engine.renderVideo({ document: of, supersample: N, ...more } as never);
        return frames;
    };

    for (const [ground, fill] of [['#000000', '#ffffff'], ['#ffffff', '#101010']] as const) {
        it(`keeps the light of thin bars, ${fill} on ${ground}`, async () => {
            const back = ground === '#000000' ? 0 : 255, big = 4;
            const [drawn] = await exported(document([view({ fill: ground, width: W * big, height: H * big }), ...bars(fill)], big), { supersample: 1 });
            const exact = light(reds(drawn!), back, big);
            const [now] = await exported(document([view({ fill: ground }), ...bars(fill)]));
            const [left] = await exported(document([view({ fill: ground }), ...bars(fill)]), {}, true);
            expect(Math.abs(light(averaged(now!), back) / exact - 1)).toBeLessThan(0.03);
            expect(Math.abs(light(averaged(left!), back) / exact - 1)).toBeGreaterThan(0.05);
        });
    }

    it('keeps what a script makes of the ways things face, over the subframes of a sampled frame', async () => {
        const post = [Post.shader('fn post(in: PostIn) -> vec4f { return vec4f(select(vec3f(0.0), in.normal * 0.5 + 0.5, in.object != 0u), 1.0); }')], big = 4;
        const things = [{ id: 's', type: 'sphere3d', parentId: 'view', props: { x: -1.2, radius: 1 } }, { id: 'x', type: 'box3d', parentId: 'view', props: { x: 1.4, width: 1.4, height: 1.4, depth: 1.4, rotationZ: 20 } }];
        const turning = [{ id: 'm', type: 'to', targetId: 'view', at: 0, duration: 0.3, args: { orbit: 60 }, easing: { kind: 'linear' } }];
        const [drawn] = await exported(document([view({ post, width: W * big, height: H * big }), ...things], big), { supersample: 1, samples: 16 });
        const exact = light(reds(drawn!), 0, big);
        const [now] = await exported(document([view({ post }), ...things]), { samples: 16 });
        expect(exact).toBeGreaterThan(100);
        expect(Math.abs(light(averaged(now!), 0) / exact - 1)).toBeLessThan(0.02);
        const moving = document([view({ post }), ...things], 1, turning, 0.3), all = (await exported(moving, { samples: 4 })).slice();
        expect((await exported(moving, { samples: 4, frames: { start: 2, end: 3 } }))[0]).toEqual(all[2]);
    });

    it('leaves 2D as it is, over 3D too', async () => {
        const flat = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, type: 'rect', props: { x: (i - 2) * 20, width: 1 + i, height: 40, rotation: 7 * i, fill: '#ffffff' } }));
        expect((await exported(document(flat)))[0]).toEqual((await exported(document(flat), {}, true))[0]);
        // A picture of one colour averages to itself, and what is drawn on it is the frame's to average.
        const on = document([view({ fill: '#305080' }), ...flat]);
        expect((await exported(on))[0]).toEqual((await exported(on, {}, true))[0]);
    });

    it('is the same frame whatever was drawn before it, as the view moves on and between pixels', async () => {
        const moving = document([view({ width: 81, height: 40 }), ...bars('#ffffff')], 1, [{ id: 'm', type: 'to', targetId: 'view', at: 0, duration: 0.6, args: { x: 1.5 }, easing: { kind: 'linear' } }], 0.7);
        const all = (await exported(moving)).slice();
        expect(all).toHaveLength(7);
        for (const start of [0, 2, 3, 6]) expect((await exported(moving, { frames: { start, end: start + 1 } }))[0], `frame ${start}`).toEqual(all[start]);
    });
});
