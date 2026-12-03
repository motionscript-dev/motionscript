import fs from 'node:fs';
import path from 'node:path';
import { numberFlag } from '../args.js';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { withEngine } from '../session.js';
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
    return withEngine(ctx, async (session) => {
        const { engine, document, project } = session;
        if (!flags.force) {
            const result = await checkDocument(session);
            if (!result.ok) throw new CliError(formatCheck('The document', result), 'Fix the errors (`motionscript check`), or pass --force to render anyway.', 'INVALID_DOCUMENT');
        }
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
            const image = await engine.renderImage({ document, frame, scale, format: 'png' });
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
    });
}
