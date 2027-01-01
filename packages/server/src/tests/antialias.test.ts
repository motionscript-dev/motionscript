import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { NativeSink } from '../native/sink.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const W = 160, H = 88;
const FILLS = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff'];

const document = (stage: object = {}, commands: object[] = [], more: object[] = []) => ({
    kind: 'project' as const, name: 'p', fps: 10, viewport: { width: W, height: H },
    tracks: [{ id: 't', duration: 0.3, clip: { kind: 'composition', duration: 0.3, commands, nodes: [
        { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: W, height: H, fill: '#000000', orbit: 25, elevation: 18, distance: 7, fov: 40, tone: null, environment: null, ground: false, lighting: { type: 'unlit' }, antialias: false, ...stage } },
        ...FILLS.map((fill, i) => ({ id: `b${i}`, type: 'box3d', parentId: 'view', layerOrder: i, props: { x: (i - 2) * 0.9, width: 0.06 + i * 0.2, height: 2.6, depth: 0.3, rotationZ: 7 + i * 9, fill } })),
        ...more,
    ] } }],
});

interface Picture { width: number; height: number; data: Uint8Array }
const colours = ({ data }: Picture) => {
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4) seen.add(`#${[data[i]!, data[i + 1]!, data[i + 2]!].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
    return [...seen].sort();
};
const PLAIN = ['#000000', ...FILLS].sort();

/** The picture every `n` by `n` pixels of `of` are averaged into, where each of them is of one colour. */
function written(of: Picture, n: number): Picture {
    const width = of.width / n, height = of.height / n, data = new Uint8Array(width * height * 4);
    const pixel = (x: number, y: number) => of.data.subarray((y * of.width + x) * 4, (y * of.width + x) * 4 + 4);
    for (let y = 0; y < of.height; y++) for (let x = 0; x < of.width; x++) {
        const first = pixel(x - (x % n), y - (y % n));
        if (pixel(x, y).some((v, k) => v !== first[k])) throw new Error(`The pixel ${Math.floor(x / n)}, ${Math.floor(y / n)} is a blend.`);
        data.set(first, (Math.floor(y / n) * width + Math.floor(x / n)) * 4);
    }
    return { width, height, data };
}

describe('a 3D stage without antialiasing', () => {
    let engine: MotionScriptServerEngine;
    let frames: Picture[] = [];

    beforeAll(async () => {
        vi.spyOn(NativeSink.prototype, 'start').mockImplementation(async () => undefined);
        vi.spyOn(NativeSink.prototype, 'addFrame').mockImplementation(async function (this: NativeSink) {
            const { context, output } = this['options'];
            const data = new Uint8Array(await context.readPixels()), n = Math.sqrt(data.length / 4 / (output.width * output.height));
            frames.push({ width: output.width * n, height: output.height * n, data });
        });
        vi.spyOn(NativeSink.prototype, 'finalize').mockImplementation(async () => new Uint8Array(1));
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        vi.restoreAllMocks();
        await engine?.close();
    });

    const exported = async (of: object, more: object) => {
        frames = [];
        await engine.renderVideo({ document: of, ...more } as never);
        return frames;
    };
    const still = async (of: object, scale: number, more: object = {}): Promise<Picture> => {
        const { width, height, pixel } = decodePng((await engine.renderImage({ document: of, scale, ...more } as never)).bytes);
        return { width, height, data: Uint8Array.from(Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width))).flat()) };
    };

    for (const scale of [1, 0.5]) {
        it(`shows one place a pixel in a still and an export alike, at ${scale} of its size`, async () => {
            const seen = await still(document(), scale);
            expect(colours(seen)).toEqual(PLAIN);
            expect(written((await exported(document(), { scale, supersample: 1 }))[0]!, 1)).toEqual(seen);
            expect(written((await exported(document(), { scale }))[0]!, 2)).toEqual(seen);
            expect(written((await exported(document(), { scale, supersample: 3 }))[0]!, 3)).toEqual(seen);
        });
    }

    it('blends the edges where it is on, as it is unset', async () => {
        const on = await still(document({ antialias: true }), 1);
        expect(colours(on).length).toBeGreaterThan(20);
        expect(await still(document({ antialias: undefined }), 1)).toEqual(on);
    });

    it('does so between pixels, as it moves, and over the samples of a frame', async () => {
        const moving = document({ width: 101, height: 57, x: 0.3, y: -0.7 }, [{ id: 'm', type: 'to', targetId: 'view', at: 0, duration: 0.3, args: { x: 3.1 }, easing: { kind: 'linear' } }]);
        const once = (await exported(moving, { supersample: 1 })).slice(), larger = (await exported(moving, { supersample: 2 })).slice();
        expect(once).toHaveLength(3);
        /** All but the stage's own edge, which is the frame's to draw. */
        const inside = ({ width, height, data }: Picture): Picture => {
            const n = width / W, out = [];
            for (let y = 20 * n; y < 70 * n; y++) out.push(...data.subarray((y * width + 34 * n) * 4, (y * width + 126 * n) * 4));
            return { width: 92 * n, height: 50 * n, data: Uint8Array.from(out) };
        };
        once.forEach((frame, i) => {
            expect(PLAIN).toEqual(expect.arrayContaining(colours(inside(frame))));
            expect(written(inside(larger[i]!), 2), `frame ${i}`).toEqual(inside(frame));
        });
        const sampled = (await exported(document(), { samples: 4 }))[0]!;
        expect(colours(sampled)).toEqual(PLAIN);
    });

    it('keeps larger pixels hard, as wide in every picture', async () => {
        const large = document({ maxPixelRatio: 0.25 }), seen = await still(large, 1);
        expect(colours(seen)).toEqual(PLAIN);
        written(seen, 4);
        expect(written((await exported(large, { supersample: 2 }))[0]!, 2)).toEqual(seen);
        expect(written(seen, 2)).toEqual(await still(large, 0.5));
    });

    it('keeps to it in a layer and a turned one, through effects and with lines around things', async () => {
        const post = [{ type: 'shader', source: 'fn post(in: PostIn) -> vec4f { return in.color; }' }, { type: 'outline', color: '#ffffff', thickness: 1 }];
        const of = document({ post, effects: [{ type: 'invert' }] });
        const seen = await still(of, 1);
        expect(colours(seen)).toEqual(['#000000', '#0000ff', '#00ff00', '#00ffff', '#ff00ff', '#ffff00', '#ffffff']);
        // A layer rounds a full colour by a level at most.
        const layered = (await exported(of, { supersample: 2 }))[0]!;
        const full = layered.data.map((v) => (v <= 1 ? 0 : v >= 254 ? 255 : v));
        expect(written({ ...layered, data: full }, 2)).toEqual(seen);
        const turned = document({ width: 400, height: 300, rotation: 20, scaleX: 1.2 });
        expect(PLAIN).toEqual(expect.arrayContaining(colours(written((await exported(turned, { supersample: 2 }))[0]!, 2))));
    });
});
