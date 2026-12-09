import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// The geography kit draws nothing until a source answers for its files: with none registered a globe or border is
// silently blank. The CLI reads them from the project's `public/geo/` first (custom outlines), then from the data
// `@motionscript/geography` ships.

let publicGeoDir: string | null = null;
let registered = false;

/** The geography package's own `data/`, or `null` in a checkout that has not generated it. */
export function packageGeoDir(): string | null {
    try {
        const index = createRequire(import.meta.url).resolve('@motionscript/geography/data/v1/index.json');
        return path.dirname(path.dirname(index));
    } catch {
        return null;
    }
}

/** Where map data can be read from for this project, in the order it is asked. */
export function geoDataDirs(publicDir: string): string[] {
    const own = path.join(publicDir, 'geo');
    return [
        ...(fs.existsSync(path.join(own, 'v1', 'index.json')) ? [own] : []),
        ...[packageGeoDir()].filter((dir): dir is string => dir !== null),
    ];
}

async function readGeoFile(key: string): Promise<string | null> {
    if (!/^[\w-]+(\/[\w-]+)*$/.test(key)) return null;
    for (const dir of geoDataDirs(publicGeoDir ?? '')) {
        try {
            return await fs.promises.readFile(path.join(dir, `${key}.json`), 'utf8');
        } catch {
            // Not in this one.
        }
    }
    return null;
}

/** Points the process-wide geo registry at this project's map data; the source is registered once. */
export async function useGeoData(publicDir: string): Promise<void> {
    publicGeoDir = publicDir;
    if (registered) return;
    registered = true;
    const { geoRegistry, geoLoaderSource } = await import('@motionscript/geography');
    geoRegistry.use(geoLoaderSource(readGeoFile));
}
