import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import { readFontFace, scanAssets, type FontFace } from '../manifest.js';
import { CliError, type Outcome } from '../output.js';
import { resolveProject } from '../project.js';

// Google's legacy CSS endpoint answers TrueType only to an old User-Agent, lists only the faces a family has, and
// answers 400 for a family it does not serve. Undocumented: the bytes are sniffed so a change upstream fails here
// rather than writing files the renderer cannot register.
const LEGACY_UA = 'Mozilla/4.0';
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

function publicDirOf(ctx: Context): string {
    try {
        return resolveProject(ctx.inv.cwd).publicDir;
    } catch {
        return path.resolve(ctx.inv.cwd, 'public');
    }
}

/** `fonts`: the faces a render can use. `fonts add <Family>…`: a Google Fonts family, every weight and italic, into public/fonts. */
export async function fonts(ctx: Context): Promise<Outcome> {
    const [sub, ...families] = ctx.inv.positionals;
    const publicDir = publicDirOf(ctx);
    if (sub === 'add') return addFonts(publicDir, families);
    if (sub !== undefined) throw new CliError(`Unknown fonts command "${sub}".`, 'Use `motionscript fonts` or `motionscript fonts add "<Family>"`.', 'INVALID_OPTION');

    const faces = Object.entries(scanAssets(publicDir, { ffprobe: null }).manifest.font)
        .map(([key, f]) => ({ key, family: f.fontFamily, weight: f.fontWeight, italic: /@\d+i$/.test(key), src: f.src }))
        .sort((a, b) => a.family.localeCompare(b.family) || a.weight - b.weight || Number(a.italic) - Number(b.italic));
    const byFamily = new Map<string, string[]>();
    for (const face of faces) byFamily.set(face.family, [...(byFamily.get(face.family) ?? []), `${face.weight}${face.italic ? 'i' : ''}`]);
    return {
        json: { faces },
        text: [...byFamily].map(([family, styles]) => `${family}: ${styles.join(' ')}`).join('\n'),
    };
}

export async function addFonts(publicDir: string, families: string[]): Promise<Outcome> {
    if (families.length === 0) throw new CliError('Name a family: `motionscript fonts add "Playfair Display"`.', undefined, 'INVALID_OPTION');
    const dir = path.join(publicDir, 'fonts');
    const added: Array<{ family: string; files: string[] }> = [];
    for (const requested of families) {
        added.push({ family: requested, files: (await downloadFamily(requested, dir)).map((name) => `fonts/${name}`) });
    }
    return {
        json: { publicDir, added },
        text: added.map((a) => `${a.family}: ${a.files.length} face${a.files.length === 1 ? '' : 's'} in ${dir} (${a.files.map((f) => path.basename(f, path.extname(f)).split('-').pop()).join(' ')})`).join('\n'),
    };
}

/** Every face of a Google Fonts family into `dir`, named `<Family>-<weight>[i].<ext>`; the names written. */
export async function downloadFamily(requested: string, dir: string): Promise<string[]> {
    const files: string[] = [];
    for (const face of await facesOf(requested)) {
        let res: Response;
        try {
            res = await fetch(face.url);
        } catch (err) {
            throw new CliError(`Could not reach Google Fonts: ${(err as Error).message}`, 'Check the connection, or put the .ttf files in public/fonts/ yourself.', 'DOWNLOAD_FAILED');
        }
        if (!res.ok) throw new CliError(`Google Fonts answered ${res.status} for a face of "${requested}".`, 'Try again in a moment.', 'DOWNLOAD_FAILED');
        const bytes = Buffer.from(await res.arrayBuffer());
        const ext = sniff(bytes);
        if (!ext) throw new CliError(`Google Fonts sent "${requested}" in a format the renderer cannot read.`, 'Download the .ttf files yourself into public/fonts/.', 'DOWNLOAD_FAILED');
        const read = readFontFace(bytes);
        const real: FontFace = { family: read?.family ?? requested, weight: read?.weight ?? face.weight, italic: read?.italic ?? face.italic };
        const name = `${requested}-${real.weight}${real.italic ? 'i' : ''}.${ext}`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), bytes);
        files.push(name);
    }
    return files;
}

async function facesOf(family: string): Promise<Array<{ weight: number; italic: boolean; url: string }>> {
    const variants = WEIGHTS.flatMap((w) => [`${w}`, `${w}i`]).join(',');
    let res: Response;
    try {
        res = await fetch(`https://fonts.googleapis.com/css?family=${encodeURIComponent(family)}:${variants}`, { headers: { 'User-Agent': LEGACY_UA } });
    } catch (err) {
        throw new CliError(`Could not reach Google Fonts: ${(err as Error).message}`, 'Check the connection, or put the .ttf files in public/fonts/ yourself.', 'DOWNLOAD_FAILED');
    }
    if (res.status === 400) throw new CliError(`Google Fonts has no family "${family}".`, 'Check the spelling and capitals at fonts.google.com, or put the .ttf files in public/fonts/ yourself.', 'UNKNOWN_FAMILY');
    if (!res.ok) throw new CliError(`Google Fonts answered ${res.status}.`, 'Try again in a moment.', 'DOWNLOAD_FAILED');
    const faces: Array<{ weight: number; italic: boolean; url: string }> = [];
    const seen = new Set<string>();
    for (const block of (await res.text()).split('@font-face').slice(1)) {
        const url = /url\((https:\/\/[^)]+)\)/.exec(block)?.[1];
        if (!url || seen.has(url)) continue;
        seen.add(url);
        faces.push({ weight: Number(/font-weight:\s*(\d+)/.exec(block)?.[1] ?? 400), italic: /font-style:\s*italic/.test(block), url });
    }
    if (faces.length === 0) throw new CliError(`Google Fonts listed no faces for "${family}".`, undefined, 'UNKNOWN_FAMILY');
    return faces;
}

function sniff(b: Buffer): 'ttf' | 'otf' | null {
    if (b.length < 4) return null;
    const tag = b.toString('latin1', 0, 4);
    if (b.readUInt32BE(0) === 0x00010000 || tag === 'true') return 'ttf';
    if (tag === 'OTTO') return 'otf';
    return null;
}
