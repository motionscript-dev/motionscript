import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, type MotionScriptServerEngine } from '../server-engine.js';
import { BOOT_TIMEOUT_MS, decodePng, stillOf } from './server.fixtures.js';

/**
 * What a document or component writes by hand, drawn as the builders would draw it: an effect that names only its
 * type (or a few of its fields), and a shape inside a `Graphics2D` with its own opacity. The default 1920 by 1080
 * stage at a quarter (480 by 270, centre 240, 135).
 */

const SOFTWARE = process.platform !== 'darwin';

/** Two white halves in one surface, painted by one fill: the left half at half opacity. */
const FADED_HALVES_SOURCE = `
    import { component2d, Graphics2D } from "@motionscript/sdk";

    export default component2d({
        key: "fadedHalves",
        render: (ctx) => {
            ctx.draw(new Graphics2D()
                .rect({ width: 200, height: 200, x: -100, y: 0, opacity: 0.5 })
                .rect({ width: 200, height: 200, x: 100, y: 0 })
                .fill("#ffffff"));
            ctx.draw(new Graphics2D()
                .rect({ width: 40, height: 40, x: 60, y: 0, opacity: 0.5 })
                .fill("#ff0000"));
        },
    });
`;

describe('hand-written literals', () => {
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [] }, softwareRender: SOFTWARE });
        await engine.start();
        await engine.registerNode(FADED_HALVES_SOURCE);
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

    it('multiplies a shape\'s own opacity into the paint, even inside a union painted once', async () => {
        const node = { id: 'f', type: 'fadedHalves', parentId: null, layerOrder: 1, props: {} };
        const png = decodePng((await engine.renderImage({ document: stillOf('#000000', [node]), format: 'png', scale: 0.25 })).bytes);
        const [left] = png.pixel(215, 135);
        const [right] = png.pixel(275, 135);
        expect(right).toBe(255);
        expect(left).toBeGreaterThan(100);
        expect(left).toBeLessThan(160);
        // Half-transparent red over the white: red stays, green and blue halve.
        const [r, g] = png.pixel(255, 135);
        expect(r).toBe(255);
        expect(g).toBeGreaterThan(100);
        expect(g).toBeLessThan(160);
    });
});
