import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { GeoTiles, GeoTileSet } from '@motionscript/geography';
import { CliError } from './output.js';

// The geography kit draws nothing until a source answers for its files: with none registered a globe or border is
// silently blank. The CLI reads them from the project's `public/geo/` first (custom outlines), then from the data
// `@motionscript/geography` ships.

let publicGeoDir: string | null = null;
let registered = false;
let dropTiles: (() => void) | null = null;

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

/** Where a project says what tiles its `geoMap`s are drawn from. */
export const TILES_FILE = path.join('geo', 'maps.json');

const KINDS = ['map', 'buildings', 'terrain'] as const;

/**
 * The tile sets of `public/geo/maps.json`: one, or a list asked in order. Each names a `map`, `buildings` and `terrain`:
 * a URL (a `.pmtiles` archive, a `{z}/{x}/{y}` template or a TileJSON), or a `.pmtiles` file beside it.
 */
export function tileSets(publicDir: string): GeoTileSet[] {
    const file = path.join(publicDir, TILES_FILE);
    if (!fs.existsSync(file)) return [];
    const bad = (why: string) => new CliError(`public/geo/maps.json ${why}.`, 'Write it as { "map": "https://tiles.example.com/map.pmtiles", "terrain": "https://tiles.example.com/terrain.pmtiles" }.', 'INVALID_DOCUMENT');
    let written: unknown;
    try {
        written = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        throw bad(`is not JSON: ${(err as Error).message}`);
    }
    return (Array.isArray(written) ? written : [written]).map((set: unknown) => {
        if (typeof set !== 'object' || set === null) throw bad('holds something that is not a set of tiles');
        const out: Partial<Record<(typeof KINDS)[number], GeoTiles>> = {};
        for (const [kind, tiles] of Object.entries(set)) {
            if (!(KINDS as readonly string[]).includes(kind)) throw bad(`names "${kind}"; a set has ${KINDS.join(', ')}`);
            const url = typeof tiles === 'string' ? tiles : (tiles as { url?: unknown } | null)?.url;
            if (typeof url !== 'string') throw bad(`gives no URL for "${kind}"`);
            if (/^https?:/.test(url)) out[kind as 'map'] = tiles as GeoTiles;
            else {
                const local = path.resolve(path.dirname(file), url);
                if (!local.endsWith('.pmtiles') || !fs.existsSync(local)) throw bad(`names ${url} for "${kind}", which is no .pmtiles file in public/geo`);
                out[kind as 'map'] = { url: local };
            }
        }
        return out;
    });
}

/** Reads byte ranges of a file. Opened for each: nothing says when the last one was, and a handle left open is an error once it is collected. */
function fileRange(file: string): (offset: number, length: number) => Promise<Uint8Array> {
    return async (offset, length) => {
        const handle = await fs.promises.open(file, 'r');
        try {
            const bytes = new Uint8Array(length);
            const { bytesRead } = await handle.read(bytes, 0, length, offset);
            return bytes.subarray(0, bytesRead);
        } finally {
            await handle.close();
        }
    };
}

/** Points the process-wide geo registries at this project's map data and tiles. */
export async function useGeoData(publicDir: string): Promise<void> {
    publicGeoDir = publicDir;
    const sets = tileSets(publicDir);
    const { geoRegistry, geoLoaderSource, geoTiles, geoPmtilesSource } = await import('@motionscript/geography');
    if (!registered) {
        registered = true;
        geoRegistry.use(geoLoaderSource(readGeoFile));
    }
    dropTiles?.();
    const drops = sets.map((set) => geoTiles.use(Object.fromEntries(Object.entries(set).map(([kind, tiles]) => {
        const url = (tiles as { url?: string }).url;
        return [kind, url && !/^https?:/.test(url) ? geoPmtilesSource(fileRange(url)) : tiles];
    }))));
    dropTiles = () => drops.forEach((drop) => drop());
}
