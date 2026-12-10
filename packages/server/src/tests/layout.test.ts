import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../server-engine.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const SOFTWARE = process.platform !== 'darwin';

/** On the default 1920 by 1080 stage: a box left of centre and up, and a box that slides off the right edge. Text is measured in the CLI's tests, which have a font to set it in. */
function scene() {
    return {
        kind: 'composition' as const,
        nodes: [
            { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: '#000000' } },
            { id: 'box', type: 'rect', parentId: null, layerOrder: 1, props: { x: -500, y: 300, width: 200, height: 100, fill: '#ff0000' } },
            { id: 'slider', type: 'rect', parentId: null, layerOrder: 2, props: { x: 0, y: 0, width: 100, height: 100, fill: '#00ff00' } },
        ],
        commands: [{ id: 'slide', type: 'moveTo', targetId: 'slider', at: 0, duration: 1, args: { x: 1000 } }],
    };
}

describe('frames and layout', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: SOFTWARE });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
    });

    it('reports the timeline in frames', async () => {
        const timeline = await engine.timeline({ document: scene() });
        expect(timeline).toMatchObject({ width: 1920, height: 1080, tracks: [{ start: 0 }] });
        expect(timeline.totalFrames).toBe(timeline.fps);
        expect(timeline.tracks[0].end).toBe(timeline.fps);
    });

    it('renders several frames from one session, in order', async () => {
        const images = await engine.renderImages({ document: scene(), frames: [0, 10, 0], scale: 0.25, format: 'png' });
        expect(images.map((i) => i.frame)).toEqual([0, 10, 0]);
        // The slider starts at the centre (240, 135) and has left it by frame 10.
        expect(decodePng(images[0].bytes).pixel(240, 135)[1]).toBe(255);
        expect(decodePng(images[2].bytes).pixel(240, 135)[1]).toBe(255);
        expect(decodePng(images[1].bytes).pixel(240, 135)[1]).toBe(0);
    });

    it('measures nodes in output pixels, origin top left, y down', async () => {
        const timeline = await engine.timeline({ document: scene() });
        const [start, end] = await engine.layout({ document: scene(), frames: [0, timeline.totalFrames] });
        const box = start.nodes.find((n) => n.id === 'box')!;
        expect(box.path).toBe('0');
        expect(box.x).toBeCloseTo(360);
        expect(box.y).toBeCloseTo(190);
        expect(box.width).toBeCloseTo(200);
        expect(box.height).toBeCloseTo(100);
        expect(start.nodes.find((n) => n.id === 'slider')!.x).toBeCloseTo(910);
        expect(end.nodes.find((n) => n.id === 'slider')!.x).toBeCloseTo(1910);
    });
});
