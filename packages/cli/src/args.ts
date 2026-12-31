import { parseArgs } from 'node:util';
import type { NamedRegion3D, Region3D } from '@motionscript/runtime';
import { CliError } from './output.js';

const OPTIONS = {
    json: { type: 'boolean' },
    cwd: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
    size: { type: 'string' },
    fps: { type: 'string' },
    duration: { type: 'string' },
    name: { type: 'string' },
    code: { type: 'boolean' },
    component: { type: 'string' },
    '3d': { type: 'boolean' },
    theme: { type: 'string' },
    tag: { type: 'string' },
    plate: { type: 'string' },
    force: { type: 'boolean' },
    'no-install': { type: 'boolean' },
    'no-layout': { type: 'boolean' },
    all: { type: 'boolean' },
    motion: { type: 'boolean' },
    verbose: { type: 'boolean' },
    every: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    cols: { type: 'string' },
    at: { type: 'string' },
    out: { type: 'string' },
    scale: { type: 'string' },
    codec: { type: 'string' },
    quality: { type: 'string' },
    bitrate: { type: 'string' },
    samples: { type: 'string' },
    shutter: { type: 'string' },
    transparent: { type: 'boolean' },
    software: { type: 'boolean' },
    ffmpeg: { type: 'string' },
    editor: { type: 'string' },
    into: { type: 'string' },
    workspace: { type: 'string' },
    new: { type: 'boolean' },
    project: { type: 'string' },
    surface: { type: 'string' },
    timeout: { type: 'string' },
    stage: { type: 'string' },
    node: { type: 'string' },
    hide: { type: 'string' },
    real: { type: 'boolean' },
    backdrop: { type: 'boolean' },
    target: { type: 'string' },
    span: { type: 'string' },
    reference: { type: 'string' },
    mask: { type: 'string' },
    camera: { type: 'string' },
    photo: { type: 'string' },
    region: { type: 'string' },
    'no-fit': { type: 'boolean' },
    fov: { type: 'string' },
    level: { type: 'boolean' },
    glb: { type: 'string' },
    only: { type: 'string' },
    skip: { type: 'string' },
    light: { type: 'string' },
    relief: { type: 'string' },
    start: { type: 'string' },
    body: { type: 'boolean' },
    detail: { type: 'string' },
    triangles: { type: 'string' },
    steps: { type: 'string' },
    css: { type: 'string' },
    selector: { type: 'string' },
    export: { type: 'string' },
    dark: { type: 'boolean' },
    'no-cursor': { type: 'boolean' },
} as const;

export type Flags = {
    [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string;
};

export interface Invocation {
    command: string | undefined;
    positionals: string[];
    flags: Flags;
    /** `--cwd`, else the process's. */
    cwd: string;
}

/** `argv` with each negative number tied to the option before it (`--target=-0.02,1,0`), or it would be read as an option itself. */
function withNegatives(argv: readonly string[]): string[] {
    const out: string[] = [];
    let plain = false;
    for (const arg of argv) {
        const last = out[out.length - 1];
        if (!plain && /^-\.?\d/.test(arg) && last?.startsWith('--') && (OPTIONS as Record<string, { type: string }>)[last.slice(2)]?.type === 'string') out[out.length - 1] = `${last}=${arg}`;
        else out.push(arg);
        plain ||= arg === '--';
    }
    return out;
}

export function parseInvocation(argv: readonly string[], cwd = process.cwd()): Invocation {
    let parsed;
    try {
        parsed = parseArgs({ args: withNegatives(argv), options: OPTIONS, allowPositionals: true, strict: true });
    } catch (err) {
        const command = argv.find((a) => /^[a-z]+$/.test(a));
        throw new CliError((err as Error).message, `Run \`motionscript ${command ? `${command} ` : ''}--help\` for ${command ? 'its options' : 'the commands and their options'}.`, 'INVALID_OPTION');
    }
    const [command, ...positionals] = parsed.positionals;
    const flags = parsed.values as Flags;
    return { command, positionals, flags, cwd: flags.cwd ?? cwd };
}

export function numberFlag(value: string | undefined, name: string, check: (n: number) => boolean = (n) => n > 0): number | undefined {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || !check(n)) throw new CliError(`--${name} must be a positive number (got ${JSON.stringify(value)}).`, undefined, 'INVALID_OPTION');
    return n;
}

/** `--samples` and `--shutter <degrees>` as the engine's `sampling`, or `undefined` with neither. */
export function samplingFlags(flags: Flags): { samples?: number; shutter?: boolean; shutterAngle?: number } | undefined {
    const samples = numberFlag(flags.samples, 'samples', (n) => Number.isInteger(n) && n >= 1);
    const shutterAngle = numberFlag(flags.shutter, 'shutter', (n) => n >= 0 && n <= 720);
    if (samples === undefined && shutterAngle === undefined) return undefined;
    return { samples, shutter: shutterAngle !== undefined, shutterAngle };
}

const SIZES: Record<string, [number, number]> = {
    landscape: [1920, 1080],
    short: [1080, 1920],
    vertical: [1080, 1920],
    square: [1080, 1080],
};

/** `1920x1080`, or a name: `landscape`, `short` (`vertical`) or `square`. */
export function parseSize(value: string | undefined): { width: number; height: number } {
    const named = SIZES[(value ?? 'landscape').toLowerCase()];
    if (named) return { width: named[0], height: named[1] };
    const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(value ?? '');
    if (!match) throw new CliError(`--size must be WIDTHxHEIGHT or one of ${Object.keys(SIZES).join(', ')} (got ${JSON.stringify(value)}).`, undefined, 'INVALID_OPTION');
    return { width: Number(match[1]), height: Number(match[2]) };
}

/** `--region` of `camera`: one part of a photo or several, `door:100,200,300,400 sill:120,610,80,40`, each with a name or not. */
export function regionsFlag(value: string): NamedRegion3D[] {
    const parts: NamedRegion3D[] = [], one = /[\s;]*(?:([^:;,]+):)?\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?=[\s;]|$)/y;
    for (let found = one.exec(value); found; found = one.exec(value)) {
        const [x, y, width, height] = found.slice(2).map(Number);
        parts.push({ ...(found[1] && { name: found[1].trim() }), x, y, width, height });
        if (one.lastIndex >= value.trimEnd().length) return parts;
    }
    throw new CliError(`--region: ${JSON.stringify(value)} is no part of a photo.`, 'Use x,y,width,height in the photo\'s pixels; several on one sheet as "door:100,200,300,400 sill:120,610,80,40".', 'INVALID_OPTION');
}

/** `--region`. */
export function regionFlag(value: string | undefined): 'subject' | 'all' | Region3D | undefined {
    if (value === undefined || value === 'subject' || value === 'all') return value;
    const [x, y, width, height, ...rest] = value.split(',').map(Number);
    if (rest.length > 0 || ![x, y, width, height].every(Number.isFinite)) throw new CliError(`--region: ${JSON.stringify(value)} is no part of a photo.`, 'Use subject, all or x,y,width,height in the photo\'s pixels.', 'INVALID_OPTION');
    return { x, y, width, height };
}
