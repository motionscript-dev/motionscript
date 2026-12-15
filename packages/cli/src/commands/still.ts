import fs from 'node:fs';
import path from 'node:path';
import { numberFlag, samplingFlags } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine, type EngineSession } from '../session.js';
import { cacheFamilies, type CachedFamily } from '../font-cache.js';
import { scanAssets } from '../manifest.js';
import { resolveProject } from '../project.js';
import { loadStyles, styleById, themeFor, withTheme, type Style } from '../styles.js';
import { checkDocument, formatCheck } from './check.js';

type At = { label: string; frame: number | 'first' | 'last' | 'mid' };

/** `first`, `mid`, `last`, a frame index (`42`) or a time (`2.5s`, `1.5`). */
export function parseAt(list: string, fps: number): At[] {
    return list.split(',').map((raw) => raw.trim()).filter(Boolean).map((label) => {
        const value = label.toLowerCase();
        if (value === 'first' || value === 'last' || value === 'mid') return { label, frame: value };
        const seconds = value.endsWith('s') ? Number(value.slice(0, -1)) : value.includes('.') ? Number(value) : null;
        if (seconds !== null) {
            if (!Number.isFinite(seconds) || seconds < 0) throw new CliError(`--at: ${JSON.stringify(label)} is not a time.`, undefined, 'INVALID_OPTION');
            return { label, frame: Math.round(seconds * fps) };
        }
        const frame = Number(value);
        if (!Number.isInteger(frame) || frame < 0) throw new CliError(`--at: ${JSON.stringify(label)} is not first, mid, last, a frame or a time like 2.5s.`, undefined, 'INVALID_OPTION');
        return { label, frame };
    });
}

export function stillFileName(label: string): string {
    return `${label.replace(/[^a-z0-9.]+/gi, '_')}.png`;
}

export async function still(ctx: Context): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const styled = flags.style !== undefined ? await styleFonts(ctx) : undefined;
    return withEngine(ctx, async (session) => {
        const { engine, document, project } = session;
        if (!flags.force) {
            const result = await checkDocument(session);
            if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to render anyway.', 'INVALID_DOCUMENT');
        }
        if (styled) return styleFrames(ctx, session, styled.picked);
        const fps = (document as { fps?: number } | undefined)?.fps ?? await engine.fps() ?? 30;
        const ats = parseAt(flags.at ?? 'first,mid,last', fps || 30);
        const scale = numberFlag(flags.scale, 'scale') ?? 0.5;
        const outDir = path.resolve(cwd, flags.out ?? path.join(project.root, 'out', 'stills'));
        fs.mkdirSync(outDir, { recursive: true });
        let totalFrames: number | null = null;
        if (ats.some((a) => a.frame === 'mid')) totalFrames = (await engine.renderImage({ document, frame: 'last', scale: 0.05 })).totalFrames;
        const stills: Array<{ at: string; frame: number; file: string }> = [];
        for (const at of ats) {
            const frame = at.frame === 'mid' ? Math.floor((totalFrames ?? 1) / 2) : at.frame;
            const image = await engine.renderImage({ document, frame, scale, format: 'png', sampling: samplingFlags(flags) });
            totalFrames = image.totalFrames;
            const file = path.join(outDir, stillFileName(at.label));
            fs.writeFileSync(file, image.bytes);
            stills.push({ at: at.label, frame: image.frame, file });
        }
        for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
        return {
            json: { stills, totalFrames, fps, scale, messages: session.messages },
            text: [...stills.map((s) => `${s.at} (frame ${s.frame}) → ${s.file}`), `${totalFrames} frames at ${fps} fps.`].join('\n'),
        };
    }, { fontCache: styled?.cached });
}

/**
 * The styles `--style` names, and their families from the machine's font cache, fetched into it first unless
 * `--no-install`: a style frame set in a fallback face would misrepresent half the style. Never into public/.
 */
async function styleFonts(ctx: Context): Promise<{ picked: Style[]; cached: CachedFamily[] }> {
    const { flags, cwd, positionals } = ctx.inv;
    const library = loadStyles();
    const picked = flags.style!.split(',').map((id) => id.trim()).filter(Boolean).map((id) => styleById(library, id));
    if (picked.length === 0) throw new CliError('--style names no style.', '`motionscript styles` lists them.', 'INVALID_OPTION');
    const own = new Set(Object.values(scanAssets(resolveProject(cwd, positionals[0]).publicDir, { ffprobe: null }).manifest.font).map((f) => f.fontFamily));
    const wanted = picked.flatMap((s) => s.fonts.map((f) => f.family)).filter((family) => !own.has(family));
    const offline = Boolean(flags['no-install']);
    const { cached, failed } = await cacheFamilies(ctx.env, wanted, { offline });
    if (!offline) for (const { family, reason } of failed) ctx.io.err(`warning: ${family} could not be fetched (${reason}); its bundled fallback stands in.`);
    return { picked, cached };
}

/**
 * `still --style a,b,c`: the same frames under each style, into `out/style-frames/`, to pick a look from before
 * building on it. A family neither the project nor the font cache has is set in the style's bundled fallback.
 */
async function styleFrames(ctx: Context, session: EngineSession, picked: readonly Style[]): Promise<Outcome> {
    const { flags, cwd } = ctx.inv;
    const { engine, document, project, opened } = session;
    if (document === undefined) throw new CliError('--style restyles a document, and this project renders its entry.', 'Run it in a document project (`motionscript init`).', 'INVALID_OPTION');
    const fps = (document as { fps?: number }).fps ?? await engine.fps() ?? 30;
    const ats = parseAt(flags.at ?? 'mid', fps || 30);
    const scale = numberFlag(flags.scale, 'scale') ?? 0.5;
    const outDir = path.resolve(cwd, flags.out ?? path.join(project.root, 'out', 'style-frames'));
    fs.mkdirSync(outDir, { recursive: true });
    const families = new Set(Object.values(opened.assets.manifest.font).map((f) => f.fontFamily));
    const totalFrames = (await engine.renderImage({ document, frame: 'last', scale: 0.05 })).totalFrames;
    const styles: Array<{ id: string; name: string; fallbacks: Array<{ family: string; used: string }>; stills: Array<{ at: string; frame: number; file: string }> }> = [];
    for (const style of picked) {
        const { theme, fallbacks } = themeFor(style, families);
        const restyled = withTheme(document, theme);
        const stills: Array<{ at: string; frame: number; file: string }> = [];
        for (const at of ats) {
            const frame = at.frame === 'mid' ? Math.floor(totalFrames / 2) : at.frame;
            const image = await engine.renderImage({ document: restyled, frame, scale, format: 'png' });
            const file = path.join(outDir, ats.length === 1 ? `${style.id}.png` : `${style.id}-${stillFileName(at.label)}`);
            fs.writeFileSync(file, image.bytes);
            stills.push({ at: at.label, frame: image.frame, file });
        }
        styles.push({ id: style.id, name: style.name, fallbacks, stills });
    }
    for (const m of session.messages) ctx.io.err(`${m.type}: ${m.text}`);
    return {
        json: { styles, totalFrames, fps, scale, messages: session.messages },
        text: [
            ...styles.flatMap((s) => s.stills.map((still) => `${s.id} ${still.at} (frame ${still.frame}) → ${still.file}`)),
            'Colours written as hex stay as they are under every style: name theme colours (`motionscript check` lists the literals).',
        ].join('\n'),
    };
}
