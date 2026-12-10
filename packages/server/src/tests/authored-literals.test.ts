import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../server-engine.js';
import { BOOT_TIMEOUT_MS, decodePng, stillOf } from './server.fixtures.js';

/**
 * What a document or component writes by hand, drawn as the builders would draw it: an effect that names only its
 * type (or a few of its fields). The default 1920 by 1080
 * stage at a quarter (480 by 270, centre 240, 135).
 */

const SOFTWARE = process.platform !== 'darwin';

describe('hand-written literals', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: SOFTWARE });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
    });

    it('draws an effect given only its type, or a few of its fields, with the defaults filled in', async () => {
        const square = { id: 'sq', type: 'rect', parentId: null, layerOrder: 1, props: { width: 200, height: 200, fill: '#ff0000', effects: [{ type: 'glow' }, { type: 'grain', amount: 0.1 }] } };
        const still = await engine.renderImage({ document: stillOf('#000000', [square]), format: 'png', scale: 0.25 });
        const [r, g, b, a] = decodePng(still.bytes).pixel(240, 135);
        expect(a).toBe(255);
        expect(r).toBeGreaterThan(180);
        expect(Math.max(g, b)).toBeLessThan(r);
    });
});
