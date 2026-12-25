import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

const document = (shadow: boolean, shadows: 'low' | 'medium' = 'medium') => ({
    kind: 'project' as const, name: 'p', fps: 30, viewport: { width: 240, height: 100 },
    tracks: [{
        id: 't', duration: 1, clip: {
            kind: 'composition', duration: 1, commands: [],
            nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 120, height: 100, x: -60, distance: 4, elevation: 25, shadows, environment: { type: 'none' }, lights: [{ type: 'softBox', position: [-1.5, 0.8, 0], target: [0, 0.3, 0], width: 1, height: 1, shadow }] } },
                { id: 'floor', type: 'box3d', parentId: 'view', layerOrder: 0, props: { width: 8, height: 0.1, depth: 8, position: [0, -0.05, 0] } },
                { id: 'block', type: 'box3d', parentId: 'view', layerOrder: 1, props: { width: 0.3, height: 0.9, depth: 0.3, position: [0, 0.45, 0] } },
                { id: 'dot', type: 'circle', parentId: null, layerOrder: 1, props: { width: 60.5, height: 41.3, x: 60, fill: '#ff8040', rotation: 13 } },
            ],
        },
    }],
});

describe('a still of a stage with a soft box', () => {
    let engine: MotionScriptServerEngine;
    const pixels = async (shadow: boolean, samples?: number, shadows?: 'low' | 'medium') => {
        const { bytes } = await engine.renderImage({ document: document(shadow, shadows), ...(samples && { sampling: { samples } }) });
        const { pixel } = decodePng(bytes);
        return (x0: number, x1: number) => Array.from({ length: 100 * (x1 - x0) }, (_, i) => pixel(x0 + (i % (x1 - x0)), Math.floor(i / (x1 - x0))));
    };

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(() => engine?.close());

    it('averages its shadow and leaves the rest of the picture as one draw has it', async () => {
        const [still, once] = [await pixels(true), await pixels(true, 1)];
        expect(still(0, 120)).not.toEqual(once(0, 120));
        expect(still(120, 240)).toEqual(once(120, 240));
    });

    it('has a shadow at every quality', async () => {
        for (const quality of ['low', 'medium'] as const) {
            const [cast, none] = [await pixels(true, 1, quality), await pixels(false, 1, quality)];
            const bright = (at: typeof cast) => at(0, 120).reduce((sum, [red]) => sum + red, 0);
            expect(bright(cast), quality).toBeLessThan(bright(none) * 0.97);
        }
    });

    it('is drawn once where it casts none', async () => {
        const [still, once] = [await pixels(false), await pixels(false, 1)];
        expect(still(0, 240)).toEqual(once(0, 240));
    });
});
