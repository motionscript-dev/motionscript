import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// The biology kit draws nothing until a source answers for its molecules. The CLI reads them from the project's
// `public/bio/` first, as the files scientists trade (`public/bio/spike.pdb` is the structure `spike`) or converted
// ones laid out like the package's, then from the data `@motionscript/biology` ships.

const RAW = ['.cif', '.pdb', '.ent', '.sdf', '.mol', '.json'];

let publicBioDir: string | null = null;
let registered = false;

function packageBioDir(): string | null {
    try {
        const index = createRequire(import.meta.url).resolve('@motionscript/biology/data/v1/index.json');
        return path.dirname(path.dirname(index));
    } catch {
        return null;
    }
}

/** The file a molecule is in, or `null`. `key` is the kit's: `v1/structures/2DN2`. */
export async function findBioFile(publicDir: string, key: string): Promise<string | null> {
    if (!/^[\w-]+(\/[\w-]+)*$/.test(key)) return null;
    const own = path.join(publicDir, 'bio');
    const raw = await rawFile(own, key);
    if (raw) return raw;
    return [own, packageBioDir()]
        .filter((dir): dir is string => dir !== null)
        .map((dir) => path.join(dir, `${key}.json`))
        .find((file) => fs.existsSync(file)) ?? null;
}

/** The file named as the molecule, by its code or any name the kit knows it by. */
async function rawFile(dir: string, key: string): Promise<string | null> {
    if (!fs.existsSync(dir)) return null;
    const { structureKey, compoundKey } = await import('@motionscript/biology/kit');
    const name = fs.readdirSync(dir).find((file) => {
        const { name: stem, ext } = path.parse(file);
        return RAW.includes(ext.toLowerCase()) && [structureKey(stem), compoundKey(stem)].includes(key);
    });
    return name === undefined ? null : path.join(dir, name);
}

async function readBioFile(key: string): Promise<string | null> {
    const file = await findBioFile(publicBioDir ?? '', key);
    return file === null ? null : fs.promises.readFile(file, 'utf8');
}

/** Points the process-wide registry of molecules at this project's; the source is registered once. */
export async function useBioData(publicDir: string): Promise<void> {
    publicBioDir = publicDir;
    if (registered) return;
    registered = true;
    const { bioRegistry, bioLoaderSource } = await import('@motionscript/biology');
    bioRegistry.use(bioLoaderSource(readBioFile));
}
