import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findBioFile } from '../bio-data.js';

const project = (files: Record<string, string>): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-bio-'));
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
    return dir;
};

describe('findBioFile', () => {
    it('finds the molecules the biology package ships', async () => {
        expect(await findBioFile(project({}), 'v1/structures/2DN2')).toMatch(/2DN2\.json$/);
        expect(await findBioFile(project({}), 'v1/structures/NOPE')).toBeNull();
    });

    it("prefers a project's own file, by any name the kit knows it by", async () => {
        const dir = project({ 'bio/MyProtein.pdb': '', 'bio/Hemoglobin.cif': '', 'bio/v1/structures/9XYZ.json': '', 'bio/notes.txt': '' });
        expect(await findBioFile(dir, 'v1/structures/MYPROTEIN')).toBe(path.join(dir, 'bio', 'MyProtein.pdb'));
        expect(await findBioFile(dir, 'v1/structures/2DN2')).toBe(path.join(dir, 'bio', 'Hemoglobin.cif'));
        expect(await findBioFile(dir, 'v1/structures/9XYZ')).toBe(path.join(dir, 'bio', 'v1', 'structures', '9XYZ.json'));
        expect(await findBioFile(dir, 'v1/structures/NOTES')).toBeNull();
    });

    it('reads nothing outside the folder', async () => {
        expect(await findBioFile(project({}), 'v1/../../secret')).toBeNull();
    });
});
