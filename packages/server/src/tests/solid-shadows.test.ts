import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Graphics3D, Solid, Types, component3d } from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

/** What the modeler builds casts as it is drawn: its holes, and each part as its own material says. */

const here = path.dirname(fileURLToPath(import.meta.url));
const N = 400, ACROSS = 10;
const white = { fill: '#ffffff', roughness: 1 };

const slab = Solid.box({ width: 1, height: 0.1, depth: 1.2, part: 'a' });
const halves = Solid.union(Solid.box({ width: 1, height: 0.1, depth: 0.6, position: [0, 0, 0.3], part: 'a' }), Solid.box({ width: 1, height: 0.1, depth: 0.6, position: [0, 0, -0.3], part: 'b' }));
const holed = slab.subtract(Solid.box({ width: 0.5, height: 1, depth: 0.5 }));
const tub = Solid.box({ width: 1.4, height: 1.4, depth: 1.4 }).subtract(Solid.box({ width: 0.8, height: 1, depth: 0.8, part: 'inside' })).cutaway({ axis: 'y', at: 0.2 });

/** The sun stands at 45 degrees over +x, so what is 2 above the floor has its shadow 2 to the left. */
const Things = component3d({
    key: 'things',
    state: { solids: Types.boolean(true) },
    render: (ctx, { solids }) => {
        const g = new Graphics3D().plane({ width: 40, height: 40, rotation: [-90, 0, 0], ...white });
        if (solids) {
            g.shape(holed, { ...white, position: [1, 2, -3.5] })
                .shape(halves, { ...white, position: [1, 2, -1.8], parts: { b: { opacity: 0.2, alphaTest: 0.5 } } })
                .shape(halves, { ...white, position: [1, 2, 0], parts: { b: { glass: { amount: 1 } } } })
                .instances(holed, undefined, [{ position: [1, 2, 1.8] }, { position: [1, 2, 3.5] }])
                .shape(tub, { ...white, position: [3.4, 0.7, 0], parts: { cut: { fill: '#808080' } } })
                .box({ width: 0.3, height: 0.1, depth: 0.3, position: [4.85, 1.85, 0.5], ...white });
        }
        ctx.draw(g);
    },
});

describe('the shadows of solids', () => {
    let engine: MotionScriptServerEngine;
    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: [Things] as never }, assetsDir: path.resolve(here, '../../../e2e'), manifest: { image: {}, video: {}, audio: {}, font: {} } as never, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);
    afterAll(() => engine?.close());

    it('have their holes, their cut-out parts, their cut faces and all their copies', async () => {
        const draw = async (solids: boolean) => {
            const document = { kind: 'project', name: 'p', fps: 30, viewport: { width: N, height: N }, tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: N, height: N, projection: 'orthographic', frustumHeight: ACROSS, orbit: 0, elevation: 90, distance: 20, target: [0, 0, 0], shadows: 'high', environment: { type: 'none' }, tone: 'none', lights: [{ type: 'sun', intensity: 1, orbit: 0, elevation: 45, size: 0.5, shadow: true }] } },
                { id: 'it', type: 'things', parentId: 'view', layerOrder: 0, props: { solids } },
            ] } }] };
            const { bytes } = await engine.renderImage({ document: document as never });
            if (process.env.SOLID_STILLS && solids) (await import('node:fs')).writeFileSync(path.join(process.env.SOLID_STILLS, 'solid-shadows.png'), bytes);
            const { pixel } = decodePng(bytes);
            // From above, with +x down and +z to the left.
            return (x: number, z: number) => pixel(Math.round((0.5 - z / ACROSS) * N), Math.round((x / ACROSS + 0.5) * N))[0]!;
        };
        const at = await draw(true), floor = (await draw(false))(-1, 0);
        const lit = floor * 0.95, dark = floor * 0.4;
        for (const z of [-3.5, 1.8, 3.5]) {
            expect(at(-1, z), `through the hole at ${z}`).toBeGreaterThan(lit);
            expect(at(-1, z + 0.45), `beside the hole at ${z}`).toBeLessThan(dark);
        }
        expect(at(-1, -1.5), 'under a part').toBeLessThan(dark);
        expect(at(-1, -2.1), 'under a part that is cut out').toBeGreaterThan(lit);
        expect([at(-1, 0.3), at(-1, -0.3)].every((v) => v < dark), 'under glass').toBe(true);
        expect(at(2.2, 0), 'under a solid cut open').toBeLessThan(dark);
        expect(at(3.9, 0.5), 'a cut face in shadow').toBeLessThan(at(3.9, -0.5) * 0.4);
    }, BOOT_TIMEOUT_MS);
});
