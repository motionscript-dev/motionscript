import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { candidatesIn, resolveStylesheet } from '../bundle.js';

const root = mkdtempSync(join(tmpdir(), 'ui-import-test-'));
mkdirSync(join(root, 'node_modules/kit/dist'), { recursive: true });
writeFileSync(join(root, 'node_modules/kit/package.json'), JSON.stringify({ name: 'kit', exports: { './theme.css': { style: './dist/theme.css' } } }));
writeFileSync(join(root, 'node_modules/kit/dist/theme.css'), '');
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('bundle helpers', () => {
    it('finds class candidates, arbitrary values with quotes included', () => {
        const found = candidatesIn(`cn("after:content-[''] flex", 'gap-2', \`size-\${n} [&_svg]:size-4\`)`);
        expect(found).toEqual(expect.arrayContaining(["after:content-['']", 'flex', 'gap-2', '[&_svg]:size-4']));
    });

    it('resolves a package stylesheet through its style export', () => {
        expect(resolveStylesheet('kit/theme.css', root)).toBe(join(root, 'node_modules/kit/dist/theme.css'));
        expect(resolveStylesheet('missing', root)).toBeNull();
    });
});
