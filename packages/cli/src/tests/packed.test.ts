import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pixelOf } from './png.js';

/**
 * The command as a user installs it, from packed tarballs rather than the workspace's links: a component wrapping a
 * kit chart must link to the installed kit's own core. Needs `MS_CLI_PACKED`, a folder where `npm install` put the
 * packed `@motionscript/cli` and its engine packages (`<dir>/node_modules/@motionscript/cli`); skipped without one.
 */

const installed = process.env.MS_CLI_PACKED;
const bin = installed ? path.join(installed, 'node_modules', '@motionscript', 'cli', 'dist', 'bin.js') : '';

function motionscript(args: string[], cwd: string): { code: number; json: Record<string, unknown> } {
    const result = spawnSync(process.execPath, [bin, ...args, '--json'], { cwd, encoding: 'utf8' });
    return { code: result.status ?? 1, json: JSON.parse(result.stdout || '{}') as Record<string, unknown> };
}

describe.skipIf(!installed)('the packed command', () => {
    it('compiles and draws a component wrapping a kit chart, with nothing installed in the project', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cli-packed-'));
        try {
            expect(motionscript(['init', '.', '--name', 'Packed'], dir).code).toBe(0);
            fs.mkdirSync(path.join(dir, 'components', 'one-slice'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'components', 'one-slice', 'node.tsx'), [
                'import { component2d } from "@motionscript/sdk/v1";',
                'import { PieChart } from "@motionscript/charts/v1";',
                'export default component2d({',
                '    key: "oneSlice",',
                '    children: () => [PieChart({ width: "fill", height: "fill", data: [{ label: "All", value: 1 }], categoryField: "label", valueField: "value", style: { seriesFills: ["#ff0000"] } })],',
                '});',
            ].join('\n'));
            const doc = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
            doc.tracks[0].clip.nodes.push({ id: 'pie', type: 'oneSlice', parentId: null, layerOrder: 3, props: { width: 400, height: 400, x: 500, y: 0 } });
            fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify(doc));
            expect(motionscript(['check'], dir)).toMatchObject({ code: 0, json: { ok: true } });
            const still = motionscript(['still', '--at', 'last', '--scale', '0.5', ...(process.platform !== 'darwin' ? ['--software'] : [])], dir);
            expect(still.code).toBe(0);
            const file = (still.json as { stills: Array<{ file: string }> }).stills[0].file;
            const [r, g] = pixelOf(file, 705, 215);
            expect(r).toBeGreaterThan(200);
            expect(g).toBeLessThan(60);
            expect(fs.existsSync(path.join(dir, 'node_modules'))).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
