import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as sdk from '@motionscript/core/sdk';
import { createServerEngine, type MotionScriptServerEngine } from '../index.js';
import { BOOT_TIMEOUT_MS } from './server.fixtures.js';

/** Every `component3d` the docs define loads and draws without an issue. `docs-solids.test.ts` has the Solids page. */

const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/content');
const pages = (fs.readdirSync(folder, { recursive: true }) as string[]).filter((f) => f.endsWith('.mdx') && !f.endsWith('solids.mdx'));

function run(code: string, blocks: readonly string[]): Record<string, unknown> {
    const source = code.replace(/^import [\s\S]*? from .*$/gm, '').replace(/^const engine = [\s\S]*?;$/m, '');
    const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    // What the page has in an example of its own, such as a long shader.
    const elsewhere = blocks.filter((b) => b !== code).flatMap((b) => [...b.matchAll(/^const (\w+) = `[^`]*`;?$/gm)]).filter(([, name]) => new RegExp(`\\b${name}\\b`).test(js) && !new RegExp(`const ${name}\\b`).test(js));
    new Function('exports', 'edges', ...Object.keys(sdk), `${elsewhere.map(([text]) => text).join('\n')}\n${js}`)(exports, [[[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5]]], ...Object.values(sdk));
    return exports;
}

const components = pages.flatMap((page) => {
    const blocks = [...fs.readFileSync(path.join(folder, page), 'utf8').matchAll(/```tsx?[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!);
    return blocks.filter((b) => b.includes('component3d(')).flatMap((b) => Object.entries(run(b, blocks)).map(([name, component]) => ({ name: `${path.basename(page, '.mdx')} ${name}`, component: component as { key: string } })));
});

describe('the 3D components of the docs', () => {
    let engine: MotionScriptServerEngine;
    beforeAll(async () => {
        engine = createServerEngine({ project: { nodes: components.map((c) => c.component) as never }, manifest: { image: {}, video: {}, audio: {}, font: {} } as never, softwareRender: process.platform !== 'darwin' });
        await engine.start();
    }, BOOT_TIMEOUT_MS);
    afterAll(() => engine?.close());

    it.each(components.map((c) => [c.name, c.component.key] as const))('has %s right', async (_, type) => {
        const document = {
            kind: 'project' as const, name: 'p', fps: 30, viewport: { width: 200, height: 120 },
            tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: [], nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 200, height: 120, distance: 6 } },
                { id: 'it', type, parentId: 'view', layerOrder: 0, props: {} },
            ] } }],
        };
        const [frame] = await engine.layout({ document: document as never, frames: [0] });
        expect(frame!.issues.map((i) => i.message)).toEqual([]);
    }, BOOT_TIMEOUT_MS);
});
