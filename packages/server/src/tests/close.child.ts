import { component3d, Graphics3D, Solid } from '@motionscript/core/sdk';
import { NativeRenderer } from '@motionscript/renderer-native';
import { createServerEngine } from '../index.js';

/** Run by close.test.ts in a process of its own: a GPU resource of the wrong device ends the process, past any `catch`. */

const boxy = component3d({
    key: 'boxy',
    render: (ctx) => { ctx.draw(new Graphics3D().shape(Solid.box().bevel(0.05), { fill: 'tomato', material: { coat: { amount: 1 } } })); },
});
const document = {
    kind: 'project', name: 'p', fps: 30, viewport: { width: 640, height: 360 },
    tracks: [{
        id: 't', duration: 1, clip: {
            kind: 'composition', duration: 1, commands: [],
            nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 640, height: 360, orbit: 35, distance: 5 } },
                { id: 'box', type: 'boxy', parentId: 'view', layerOrder: 0, props: {} },
            ],
        },
    }],
};
const open = async () => {
    const engine = createServerEngine({ project: { nodes: [boxy as never] }, softwareRender: process.platform !== 'darwin' });
    await engine.start();
    return engine;
};
const still = async (engine: Awaited<ReturnType<typeof open>>) => Buffer.from((await engine.renderImage({ document, frame: 0 })).bytes).toString('base64');

const cases = {
    /** Closed at every stage of what it draws, with calls that wait behind it. */
    async drawing() {
        const said = new Set<string>();
        for (let i = 0; i < 20; i++) {
            const engine = await open();
            const work = [engine.renderImages({ document, frames: [0, 1, 2, 3, 4, 5] }), engine.renderImage({ document }), engine.layout({ document, frames: [0, 1] })];
            const ends = work.map((p) => p.then(() => 'drew', (e: { code?: string }) => String(e.code)));
            await new Promise((resolve) => setTimeout(resolve, i * 4));
            await engine.close();
            const all = await Promise.race([Promise.all(ends), new Promise<string[]>((resolve) => setImmediate(() => resolve(['late'])))]);
            all.forEach((end) => said.add(end));
        }
        return [...said].filter((end) => end !== 'drew');
    },
    /** A device that goes while a renderer still holds it, as one that is lost does, and others after it. */
    async released() {
        const first = await open(), before = await still(first), same: boolean[] = [];
        for (let i = 0; i < 4; i++) {
            NativeRenderer.releaseDevice();
            const second = await open();
            same.push(await still(second) === before, await still(first) === before);
        }
        return same;
    },
    /** From inside its own render, which it would otherwise wait for forever. */
    async within() {
        const engine = await open();
        const drew = await engine.withStage3D({ document }, async () => {
            await engine.close();
            return 'drew';
        }).catch((e: { code?: string }) => e.code);
        await engine.close();
        return drew;
    },
};
process.stdout.write(JSON.stringify(await cases[process.argv[2] as keyof typeof cases]()), () => process.exit(0));
