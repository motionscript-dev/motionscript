// Export cost of averaging subframes: one scene exported as video at each sampling, in this process on the software adapter.
//
//     tsx scripts/bench-sampling.ts [scene ...] [--frames 30]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServerEngine } from '@motionscript/server';
import type { CompositionDocument, FrameSampling, ProjectDocument } from '@motionscript/core';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIGS: Array<{ label: string; sampling?: FrameSampling; supersample?: number }> = [
    { label: '1 sample (default)' },
    { label: '1 sample, supersample 1', supersample: 1 },
    { label: '4 samples, shutter 180', sampling: { samples: 4, shutter: true } },
    { label: '16 samples, shutter 180', sampling: { samples: 16, shutter: true } },
    { label: '16 samples, no shutter', sampling: { samples: 16 } },
];

const argv = process.argv.slice(2);
const at = argv.indexOf('--frames');
const count = at >= 0 ? Number(argv.splice(at, 2)[1]) : 30;
const scenes = argv.length > 0 ? argv : ['subframe-motion', 'subframe-3d'];

const { catalog } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'scenes', 'catalog.ts')).href) as {
    catalog: Array<{ id: string; load: () => Promise<{ default: CompositionDocument }> }>;
};
const { projectOf } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'project.ts')).href) as {
    projectOf: (id: string, clip: CompositionDocument) => ProjectDocument;
};
const font = path.join(pkgRoot, 'fonts', 'inter', 'inter-regular.ttf');
const engine = createServerEngine({
    projectRoot: pkgRoot,
    serve: { '/fonts/inter-regular.ttf': font },
    manifest: {
        image: {}, video: {}, audio: {},
        font: { 'Inter@400': { fontFamily: 'Inter', fontWeight: 400, src: '/fonts/inter-regular.ttf', sizeBytes: fs.statSync(font).size } },
    },
    softwareRender: process.env.MS_E2E_GPU !== '1',
});
try {
    for (const id of scenes) {
        const entry = catalog.find((c) => c.id === id);
        if (!entry) throw new Error(`${id} is not in the catalog`);
        const document = projectOf(id, (await entry.load()).default);
        const frames = { start: 15, end: 15 + count };
        await engine.renderVideo({ document, frames: { start: 0, end: 2 }, includeAudio: false });
        console.log(`${id}, ${count} frames at 960×540:`);
        let base = 0;
        for (const config of CONFIGS) {
            const started = performance.now();
            await engine.renderVideo({
                document, frames, includeAudio: false, sampling: config.sampling, supersample: config.supersample,
                hardwareAcceleration: 'prefer-software',
            });
            const ms = performance.now() - started;
            base ||= ms;
            console.log(`  ${config.label.padEnd(26)} ${(ms / count).toFixed(0).padStart(5)} ms/frame  ×${(ms / base).toFixed(2)}`);
        }
    }
} finally {
    await engine.close();
}
