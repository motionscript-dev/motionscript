import fs from 'node:fs';
import path from 'node:path';
import { downloadFamily } from './commands/fonts.js';
import { motionscriptHome } from './paths.js';

const FONT_FILE = /\.(ttf|otf)$/i;

export interface CachedFamily {
    family: string;
    dir: string;
}

/** `$MOTIONSCRIPT_HOME/fonts/<slug>/`: families fetched once for every project on this machine. */
export function fontCacheDir(env: NodeJS.ProcessEnv, family: string): string {
    return path.join(motionscriptHome(env), 'fonts', family.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
}

export function cachedFamily(env: NodeJS.ProcessEnv, family: string): CachedFamily | null {
    const dir = fontCacheDir(env, family);
    try {
        return fs.readdirSync(dir).some((f) => FONT_FILE.test(f)) ? { family, dir } : null;
    } catch {
        return null;
    }
}

/**
 * Each family from the cache, fetched into it first when missing (unless `offline`). A family is written to a
 * temporary folder and renamed into place, so a fetch cut short never leaves half a family cached.
 */
export async function cacheFamilies(
    env: NodeJS.ProcessEnv,
    families: readonly string[],
    options: { offline?: boolean } = {},
): Promise<{ cached: CachedFamily[]; fetched: string[]; failed: Array<{ family: string; reason: string }> }> {
    const cached: CachedFamily[] = [];
    const fetched: string[] = [];
    const failed: Array<{ family: string; reason: string }> = [];
    for (const family of new Set(families)) {
        const hit = cachedFamily(env, family);
        if (hit) {
            cached.push(hit);
            continue;
        }
        if (options.offline) {
            failed.push({ family, reason: 'not cached, and fetching was turned off' });
            continue;
        }
        const dir = fontCacheDir(env, family);
        const partial = `${dir}.partial-${process.pid}`;
        try {
            fs.rmSync(partial, { recursive: true, force: true });
            await downloadFamily(family, partial);
            fs.rmSync(dir, { recursive: true, force: true });
            fs.renameSync(partial, dir);
            cached.push({ family, dir });
            fetched.push(family);
        } catch (err) {
            fs.rmSync(partial, { recursive: true, force: true });
            failed.push({ family, reason: (err as Error).message });
        }
    }
    return { cached, fetched, failed };
}

/** A cached family's files into the project's `public/fonts/`, so the project renders anywhere; the names copied. */
export function copyFamily(cached: CachedFamily, publicDir: string): string[] {
    const into = path.join(publicDir, 'fonts');
    fs.mkdirSync(into, { recursive: true });
    const names = fs.readdirSync(cached.dir).filter((f) => FONT_FILE.test(f)).sort();
    for (const name of names) fs.copyFileSync(path.join(cached.dir, name), path.join(into, name));
    return names.map((name) => `fonts/${name}`);
}
