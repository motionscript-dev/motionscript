import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { component3d, Graphics3D, Solid, Types } from '@motionscript/core/sdk';
import type { ProjectDocument } from '@motionscript/core';
import { NativeRenderer } from '@motionscript/renderer-native';
import { createServerEngine } from '../index.js';

/** How many 3D pipelines were compiled for each frame before it was drawn, and how many only by drawing it. */
const drawn: { ready: number; late: number }[] = [];
const compiledLate = (frames: typeof drawn) => frames.filter((f) => f.late > 0);
const PIPELINES_3D = 21;
const read = NativeRenderer.prototype.read_pixels;
NativeRenderer.prototype.read_pixels = async function (this: NativeRenderer) {
    const ready = this.stats()[PIPELINES_3D]!;
    const pixels = await read.call(this);
    drawn.push({ ready, late: this.stats()[PIPELINES_3D]! - ready });
    return pixels;
};

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../e2e/public');

const decal = component3d({
    key: 'decal',
    state: { nudge: Types.number(0) },
    commands: { nudgeTo: { args: ['nudge'] } },
    render: (ctx, s) => { ctx.draw(new Graphics3D().box({ fill: 'red', material: { polygonOffset: true, polygonOffsetFactor: s.nudge, polygonOffsetUnits: 1 } })); },
});

const can = component3d({
    key: 'can',
    state: { open: Types.number(0), finish: Types.boolean(false) },
    commands: { openTo: { args: ['open'] }, finishTo: { args: ['finish'] } },
    render: (ctx, s) => {
        const body = Solid.cylinder({ radius: 0.4, height: 1, part: 'body' }).subtract(Solid.cylinder({ radius: 0.3, height: 1, position: [0, 0.2, 0], part: 'inside' })).bevel(0.03);
        const g3 = new Graphics3D();
        if (s.open < 0.5) g3.mesh(body, { fill: 'red', parts: { inside: { metalness: 1 } } });
        else g3.mesh(body.cutaway({ axis: 'x' }), { fill: 'red', material: { coat: {}, subsurface: {} }, parts: { inside: { metalness: 1, brushed: { amount: 0.8 } }, cut: { fill: 'white', lighting: { type: 'unlit' } } } });
        if (s.open >= 0.5) g3.instances(Solid.box({ width: 0.1, height: 0.1, depth: 0.1 }), { instances: [{ position: [1, 0, 0] }, { position: [1, 0.3, 0] }], material: { fill: 'blue' }, parts: { top: { glass: {} } } });
        if (s.finish) g3.mesh(Solid.lathe({ points: [[0, 0], [0.2, 0], [0.2, 0.5]] }), { parts: { bottom: { sheen: { color: 'red' } } }, material: { glass: { thickness: 0.1 }, maps: { color: 'scratches.png', size: 0.2 } } });
        ctx.draw(g3);
    },
});

function project(nodes: object[], commands: object[]): ProjectDocument {
    const view = { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 160, height: 60, distance: 6 } };
    const clip = { kind: 'composition', duration: 1, nodes: [view, ...nodes.map((n, i) => ({ parentId: 'view', layerOrder: i, ...n }))], commands };
    return { kind: 'project', name: 'p', fps: 30, viewport: { width: 160, height: 60 }, theme: { colors: {} }, tracks: [{ id: 't', clip, duration: 1 }] } as unknown as ProjectDocument;
}

const engine = () => createServerEngine({
    project: { nodes: [decal as never, can as never], shaders: {} } as never,
    assetsDir: PUBLIC,
    manifest: { image: { 'scratches.png': { src: 'scratches.png' } }, video: {}, audio: {}, font: {} } as never,
    softwareRender: process.platform === 'linux',
});

/** A machine with no GPU adapter skips these, saying so. */
const adapter = await (async () => {
    const e = engine();
    try {
        await e.renderImage({ document: project([], []), frame: 0 });
        return true;
    } catch (cause) {
        console.warn(`prepared 3D tests skipped: ${(cause as Error).message}`);
        return false;
    } finally {
        await e.close();
    }
})();

describe.skipIf(!adapter)('what a clip will draw in 3D', () => {
    const open: ReturnType<typeof createServerEngine>[] = [];
    afterAll(async () => { for (const e of open) await e.close(); });
    /** How the clip's frames were drawn, but for the first, which has the canvas's own. */
    const played = async (document: ProjectDocument) => {
        const e = engine();
        open.push(e);
        drawn.length = 0;
        for (let frame = 0; frame < 30; frame++) await e.renderImage({ document, frame });
        return drawn.slice(1);
    };

    it('is compiled before the frame that first draws it', async () => {
        const changes = [{ coat: { amount: 1 } }, { maps: { color: 'scratches.png' } }, { glass: { amount: 1 } }, { opacity: 0.4 }, { layers: [{ material: { fill: 'red' } }] }];
        const after = await played(project(
            changes.map((_, i) => ({ id: `ball${i}`, type: 'sphere3d', props: { radius: 0.4, x: i - 2 } })),
            changes.map((args, i) => ({ id: `c${i}`, type: 'materialTo', targetId: `ball${i}`, at: 0.3 + i * 0.1, duration: 0.1, args })),
        ));
        expect(after[0].ready).toBeGreaterThan(3);
        expect(compiledLate(after)).toEqual([]);
    }, 60_000);

    it('takes a few steps through a tween of polygonOffset', async () => {
        const after = await played(project([{ id: 'd', type: 'decal', props: {} }], [{ id: 'c', type: 'nudgeTo', targetId: 'd', at: 0, duration: 1, args: { nudge: 1.3 } }]));
        expect(compiledLate(after)).toEqual([]);
        // A step has four: the picture, its depth laid down first from either side, and the view that indirect light is found in.
        expect(after.at(-1)!.ready - after[0].ready).toBeLessThan(16 * 4);
    }, 60_000);

    it('is compiled for a solid and each of its parts, also those a component makes from its props', async () => {
        const nodes = [{ id: 'can', type: 'can', props: {} }, { id: 'box', type: 'box3d', props: { width: 0.3, height: 0.3, depth: 0.3, x: -1 } }];
        const after = await played(project(nodes, [
            { id: 'a', type: 'openTo', targetId: 'can', at: 0.3, duration: 0.2, args: { open: 1 } },
            { id: 'b', type: 'finishTo', targetId: 'can', at: 0.7, duration: 0, args: { finish: true } },
        ]));
        expect(compiledLate(after)).toEqual([]);
        // With shadows every one of them is another, and so is what casts.
        const shaded = project(nodes, [{ id: 'a', type: 'openTo', targetId: 'can', at: 0.3, duration: 0.2, args: { open: 1 } }, { id: 'b', type: 'finishTo', targetId: 'can', at: 0.7, duration: 0, args: { finish: true } }]);
        Object.assign((shaded.tracks[0].clip as unknown as { nodes: { props: object }[] }).nodes[0].props, { shadows: 'medium', lights: [{ type: 'sun', intensity: 0.64, orbit: 30, elevation: 45, shadow: true }] });
        const cast = await played(shaded);
        expect(compiledLate(cast)).toEqual([]);
    }, 60_000);

    it('is compiled for `ssr` too, whatever gets smooth or comes later', async () => {
        const box = { width: 0.5, height: 0.5, depth: 0.5 };
        const film = { film: { map: 'scratches.png' }, maps: { size: 0.3 } };
        const cases: [object[], object[]][] = [
            [[{ id: 'a', type: 'box3d', props: box }, { id: 'b', type: 'box3d', startAt: 0.5, props: { ...box, x: 1, roughness: 0.1 } }], []],
            [[{ id: 'a', type: 'box3d', props: { ...box, roughness: 1 } }], [{ id: 'c', type: 'to', targetId: 'a', at: 0.4, duration: 0.3, args: { roughness: 0.1, metalness: 1 } }]],
            [[{ id: 'a', type: 'box3d', props: box }], [{ id: 'c', type: 'materialTo', targetId: 'a', at: 0.4, duration: 0.3, args: { coat: { amount: 1 }, roughness: 0.2 } }]],
        ];
        for (const [nodes, commands] of cases) {
            const document = project(nodes, commands);
            Object.assign((document.tracks[0].clip as unknown as { nodes: { props: object }[] }).nodes[0].props, { post: [{ type: 'ssr', strength: 1 }] });
            const after = await played(document);
            expect(compiledLate(after), JSON.stringify(commands)).toEqual([]);
        }
        const later = await played(project([{ id: 'a', type: 'box3d', props: box }, { id: 'b', type: 'box3d', startAt: 0.5, props: { ...box, material: film } }], []));
        expect(compiledLate(later)).toEqual([]);
        // A second stage, the first without it.
        const document = project([{ id: 'a', type: 'box3d', props: box }], []);
        const nodes = (document.tracks[0].clip as unknown as { nodes: object[] }).nodes;
        nodes.push({ id: 'w', type: 'canvas3d', parentId: null, layerOrder: 1, startAt: 0.5, props: { width: 160, height: 60, distance: 6, post: [{ type: 'ssr', strength: 1 }] } }, { id: 'b', type: 'box3d', parentId: 'w', layerOrder: 0, props: { ...box, roughness: 0.1 } });
        const after = await played(document);
        expect(compiledLate(after)).toEqual([]);
    }, 60_000);

    it('is compiled for shadows that come later, and for a cut-out among them', async () => {
        const box = { width: 0.5, height: 0.5, depth: 0.5 }, lights = [{ type: 'sun', intensity: 0.64, orbit: 30, elevation: 45, shadow: true }];
        const view = { shadows: 'medium', lights };
        const cut = { material: { alphaTest: 0.5 } };
        const cases: [string, object, object[], object[]][] = [
            ['turned on', { lights }, [{ id: 'a', type: 'box3d', props: box }], [{ id: 'c', type: 'set', targetId: 'view', at: 0.5, duration: 0, args: { shadows: 'medium' } }]],
            ['a second stage', { lights }, [
                { id: 'a', type: 'box3d', props: box }, { id: 'w', type: 'canvas3d', parentId: null, layerOrder: 1, startAt: 0.5, props: { width: 160, height: 60, distance: 6, ...view } },
                { id: 'b', type: 'box3d', parentId: 'w', props: box },
            ], []],
            ['a cut-out comes', view, [{ id: 'a', type: 'box3d', props: box }, { id: 'b', type: 'box3d', startAt: 0.5, props: { ...box, x: 1, ...cut } }], []],
            ['a stage with a ground', { ground: false }, [
                { id: 'a', type: 'box3d', props: box }, { id: 'w', type: 'canvas3d', parentId: null, layerOrder: 1, startAt: 0.5, props: { width: 160, height: 60, distance: 6 } },
                { id: 'b', type: 'box3d', parentId: 'w', props: box },
            ], []],
            ['one gets cut out', view, [{ id: 'a', type: 'box3d', props: box }], [{ id: 'c', type: 'materialTo', targetId: 'a', at: 0.4, duration: 0.3, args: cut.material }]],
        ];
        for (const [name, props, nodes, commands] of cases) {
            const document = project(nodes, commands);
            Object.assign((document.tracks[0].clip as unknown as { nodes: { props: object }[] }).nodes[0].props, props);
            const after = await played(document);
            expect(compiledLate(after), name).toEqual([]);
        }
    }, 60_000);

    it('is compiled for a lens that opens, for fog and for bloom, which count too', async () => {
        const nodes = [{ id: 'a', type: 'box3d', props: { opacity: 0.6 } }, { id: 'b', type: 'sphere3d', props: { x: 1 } }];
        const plain = (await played(project(nodes, []))).at(-1)!.ready;
        for (const [type, args] of [['lensTo', { fStop: 1.4 }], ['to', { fog: { type: 'distance' } }], ['to', { post: [{ type: 'bloom' }] }]] as const) {
            const after = await played(project(nodes, [{ id: 'c', type, targetId: 'view', at: 0.5, duration: 0.2, args }]));
            expect(after.at(-1)!.ready, JSON.stringify(args)).toBeGreaterThan(plain);
            expect(compiledLate(after), JSON.stringify(args)).toEqual([]);
        }
        const late = project([{ id: 'w', type: 'canvas3d', parentId: null, layerOrder: 1, startAt: 0.5, props: { width: 160, height: 60, distance: 6, fStop: 2, fog: { type: 'distance' } } }, { id: 'a', type: 'box3d', parentId: 'w', props: {} }], []);
        const after = await played(late);
        expect(compiledLate(after)).toEqual([]);
    }, 60_000);
});
