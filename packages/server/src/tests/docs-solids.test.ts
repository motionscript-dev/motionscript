import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as sdk from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS, decodePng } from './server.fixtures.js';

/** Every example of the docs' Solids page compiles as it stands and draws something. `SOLID_STILLS=<folder>` writes the pictures. */

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.resolve(here, '../../../docs/content/custom-node/graphics-3d/solids.mdx');
const examples = [...fs.readFileSync(page, 'utf8').matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!.replace(/^import .*\n/m, ''));
const IMPORT = 'import { Graphics3D, Mask, Solid, Types, component3d } from "@motionscript/core/sdk";\n';

interface Row { id: string; type: string; parentId: string; layerOrder: number; props: object }
interface Example { nodes?: Row[]; [component: string]: unknown }

const run = (code: string): Example => {
    const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const exports: Example = {};
    new Function('exports', ...Object.keys(sdk), js)(exports, ...Object.values(sdk));
    return exports;
};
const loaded = examples.map((code) => run(code.replace(/^const nodes/m, 'export const nodes')));
const components = loaded.flatMap((e) => Object.entries(e).filter(([name]) => name !== 'nodes').map(([, c]) => c as { key: string }));

describe('the Solids page', () => {
    let engine: MotionScriptServerEngine;
    beforeAll(async () => {
        engine = createServerEngine({
            project: { nodes: components as never }, assetsDir: path.resolve(here, '../../../e2e'),
            manifest: { image: Object.fromEntries(['color', 'normal', 'orm'].map((k) => [`brick/${k}.jpg`, { src: `public/${k === 'color' ? 'cat.jpg' : 'smudges.png'}` }])), video: {}, audio: {}, font: Object.fromEntries([400, 700].map((fontWeight) => [`Inter@${fontWeight}`, { fontFamily: 'Inter', fontWeight, src: 'fonts/inter/inter-regular.ttf', sizeBytes: 1 }])) } as never,
            softwareRender: process.platform !== 'darwin',
        });
        await engine.start();
    }, BOOT_TIMEOUT_MS);
    afterAll(() => engine?.close());

    it('compiles', () => {
        const files = new Map(examples.map((code, i) => [path.join(here, `solids-example-${i}.ts`), IMPORT + code]));
        const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
        const host = ts.createCompilerHost(options), { getSourceFile, fileExists, readFile } = host;
        host.fileExists = (f) => files.has(f) || fileExists(f);
        host.readFile = (f) => files.get(f) ?? readFile(f);
        host.getSourceFile = (f, ...rest) => (files.has(f) ? ts.createSourceFile(f, files.get(f)!, ts.ScriptTarget.ES2022) : getSourceFile(f, ...rest));
        const told = ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host));
        expect(told.map((d) => `${path.basename(d.file?.fileName ?? '')}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)).toEqual([]);
    }, BOOT_TIMEOUT_MS);

    it.each(examples.map((code, i) => [/^export const (\w+)|id: '(\w+)'/m.exec(code)?.slice(1).find(Boolean) ?? String(i), i] as const))('draws %s', async (name, i) => {
        const example = loaded[i]!;
        const rows = example.nodes ?? Object.values(example).map((c) => ({ id: 'it', type: (c as { key: string }).key, parentId: 'view', layerOrder: 0, props: {} }));
        const document = {
            kind: 'project' as const, name: 'p', fps: 30, viewport: { width: 640, height: 400 },
            tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: {
                    width: 640, height: 400, fill: '#20242b', orbit: 60, elevation: 20, distance: name === 'Shapes' || name === 'Wall' ? 11 : 5, fov: 35, target: [0, name === 'Shelf' ? 0.8 : 0, 0],
                    environment: { type: 'studio' }, lights: [{ type: 'sun', intensity: 2, orbit: 30, elevation: 45 }],
                } },
                ...rows,
            ] } }],
        };
        const [frame] = await engine.layout({ document: document as never, frames: [0] });
        expect(frame!.issues).toEqual([]);
        const { bytes } = await engine.renderImage({ document: document as never });
        if (process.env.SOLID_STILLS) fs.writeFileSync(path.join(process.env.SOLID_STILLS, `docs-${name}.png`), bytes);
        const { pixel } = decodePng(bytes);
        const around = pixel(0, 0);
        let drawn = 0;
        for (let y = 0; y < 400; y += 4) for (let x = 0; x < 640; x += 4) if (pixel(x, y).some((v, k) => Math.abs(v - around[k]!) > 6)) drawn++;
        expect(drawn).toBeGreaterThan(160 * 100 * 0.02);
    }, BOOT_TIMEOUT_MS);
});
