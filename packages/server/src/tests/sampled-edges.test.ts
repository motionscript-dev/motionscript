import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const WIDTH = 32, HEIGHT = 18;
const softBox = { type: 'softBox', position: [-1.5, 0.8, 0], target: [0, 0.3, 0], width: 1, height: 1 };

const document = (nodes: object[]) => ({
    kind: 'project' as const, name: 'p', fps: 30, viewport: { width: WIDTH, height: HEIGHT },
    tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: nodes.map((node, layerOrder) => ({ parentId: null, layerOrder, ...node })) } }],
});
const page = document([{ id: 'page', type: 'rect', props: { width: WIDTH, height: HEIGHT, fill: '#b9b9b9' } }]);
// Glass over the whole frame: its blur reads past every edge, and is wide enough to be blurred at a lower resolution.
const glass = document([
    { id: 'page', type: 'rect', props: { width: WIDTH, height: HEIGHT, fill: '#b9b9b9' } },
    { id: 'glass', type: 'rect', props: { width: WIDTH, height: HEIGHT, fill: '#ffffff01', effects: [{ type: 'blur', radius: 24, mode: 'backdrop' }] } },
]);
// A stage with a casting soft box, whose wall glows alike all over and reaches past its edges.
const stage = document([
    { id: 'view', type: 'canvas3d', props: { width: WIDTH, height: HEIGHT, fill: '#000000', distance: 4, elevation: 0, environment: { type: 'none' }, indirect: false, lights: [softBox] } },
    { id: 'wall', type: 'box3d', parentId: 'view', props: { width: 60, height: 60, depth: 0.1, position: [0, 0, -3], fill: '#000000', emission: '#b9b9b9', roughness: 1 } },
]);

describe('the edge of a sampled picture', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(() => engine?.close());

    for (const [name, of, counts] of [['page', page, [2, 3, 16]], ['blurred backdrop', glass, [undefined]], ['stage', stage, [16, undefined]]] as const) for (const samples of counts) {
        it(`is as bright as its middle: a plain ${name}, ${samples ?? 'its own'} samples`, async () => {
            const { bytes } = await engine.renderImage({ document: of, ...(samples && { sampling: { samples } }) } as never);
            const { pixel } = decodePng(bytes);
            const middle = pixel(WIDTH / 2, 3)[0]!;
            expect(middle).toBeGreaterThan(100);
            const off: string[] = [];
            for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
                if ((x === 0 || y === 0 || x === WIDTH - 1 || y === HEIGHT - 1) && Math.abs(pixel(x, y)[0]! - middle) > 1) off.push(`${x},${y}: ${pixel(x, y)[0]}`);
            }
            expect(off, `beside ${middle}`).toEqual([]);
        });
    }
});
