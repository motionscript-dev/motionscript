import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './output.js';
import { motionscriptHome, STYLES_DIR } from './paths.js';

/** Every style names the same colour tokens and type presets, so a document written against them takes any style. */
export const COLOR_TOKENS = ['background', 'surface', 'ink', 'muted', 'primary', 'secondary', 'accent', 'rule'] as const;
export const TYPE_PRESETS = ['default', 'title', 'heading', 'body', 'label', 'figure'] as const;
export const ENTRANCES = ['rise', 'pop', 'slide', 'fade', 'draw', 'type'] as const;
export const ENERGIES = ['calm', 'steady', 'punchy'] as const;

type EaseSpec = { kind: 'linear' | 'in' | 'out' | 'inOut'; args?: string | Record<string, unknown> };

export interface TypePreset {
    fontFamily: string;
    fontSize: number;
    fontWeight: number;
    letterSpacing?: number;
    lineHeight?: number;
    /** A colour token. */
    fill: string;
}

/** A document `theme` and a motion personality: what a video looks like and how it moves. */
export interface Style {
    id: string;
    name: string;
    description: string;
    tags: { mood: string[]; energy: (typeof ENERGIES)[number]; use: string[] };
    theme: {
        colors: Record<(typeof COLOR_TOKENS)[number], string>;
        typography: Record<(typeof TYPE_PRESETS)[number], TypePreset>;
    };
    /** Google Fonts families, each with the bundled face to set it in when it cannot be fetched. */
    fonts: Array<{ family: string; fallback: 'Inter' | 'JetBrains Mono' }>;
    motion: {
        /** How things arrive, and over how many seconds. */
        entrance: { kind: (typeof ENTRANCES)[number]; seconds: number };
        /** Seconds between siblings arriving. */
        stagger: number;
        eases: { enter: EaseSpec; exit: EaseSpec; move: EaseSpec };
        /** 1 settles without passing the mark; above it, by how much an entrance overshoots. */
        overshoot: number;
    };
    background: { fill: string; texture: 'none' | 'grain' | 'grid' | 'glow' | 'paper' };
    /** What breaks the look. */
    avoid: string[];
}

export function loadStyles(dir = STYLES_DIR): Style[] {
    return fs.readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .sort()
        .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Style);
}

export function styleById(styles: readonly Style[], id: string): Style {
    const style = styles.find((s) => s.id === id.trim().toLowerCase());
    if (!style) throw new CliError(`No style "${id}".`, `\`motionscript styles\` lists them: ${styles.map((s) => s.id).join(', ')}.`, 'UNKNOWN_STYLE');
    return style;
}

/** A mood, an energy or a use, as `styles --tag` and `init --style auto --tag` take it. */
export function matchesTag(style: Style, tag: string | undefined): boolean {
    if (!tag) return true;
    const wanted = tag.trim().toLowerCase();
    return style.tags.energy === wanted || style.tags.mood.includes(wanted) || style.tags.use.includes(wanted);
}

interface Recent {
    picks: Array<{ id: string; at: string }>;
}

function recentFile(env: NodeJS.ProcessEnv): string {
    return path.join(motionscriptHome(env), 'styles-recent.json');
}

/** Newest first. */
export function readRecent(env: NodeJS.ProcessEnv): Recent['picks'] {
    try {
        const recent = JSON.parse(fs.readFileSync(recentFile(env), 'utf8')) as Partial<Recent>;
        return Array.isArray(recent.picks) ? recent.picks : [];
    } catch {
        return [];
    }
}

export function recordPick(env: NodeJS.ProcessEnv, id: string): void {
    const file = recentFile(env);
    const picks = [{ id, at: new Date().toISOString() }, ...readRecent(env).filter((p) => p.id !== id)].slice(0, 100);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ picks }, null, 2)}\n`);
}

/**
 * The least recently used style among those matching `tag`, so runs in a row never repeat a look while another is
 * left. Ties (styles never used) are broken at random, so two machines do not start from the same one.
 */
export function pickAuto(styles: readonly Style[], recent: Recent['picks'], tag?: string, random: () => number = Math.random): Style {
    const candidates = styles.filter((s) => matchesTag(s, tag));
    if (candidates.length === 0) {
        const tags = [...new Set(styles.flatMap((s) => [s.tags.energy, ...s.tags.mood, ...s.tags.use]))].sort();
        throw new CliError(`No style is tagged "${tag}".`, `Tags: ${tags.join(', ')}.`, 'UNKNOWN_STYLE');
    }
    const age = (s: Style) => {
        const i = recent.findIndex((p) => p.id === s.id);
        return i === -1 ? Infinity : i;
    };
    const oldest = Math.max(...candidates.map(age));
    const pool = candidates.filter((s) => age(s) === oldest);
    return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

/** The style's theme with each family `available` lacks set in its bundled fallback instead. */
export function themeFor(style: Style, available: ReadonlySet<string>): { theme: Style['theme']; fallbacks: Array<{ family: string; used: string }> } {
    const swap = new Map(style.fonts.filter((f) => !available.has(f.family)).map((f) => [f.family, f.fallback]));
    const typography = Object.fromEntries(Object.entries(style.theme.typography).map(([name, preset]) => (
        [name, swap.has(preset.fontFamily) ? { ...preset, fontFamily: swap.get(preset.fontFamily)! } : preset]
    ))) as Style['theme']['typography'];
    return { theme: { colors: style.theme.colors, typography }, fallbacks: [...swap].map(([family, used]) => ({ family, used })) };
}

/** `document` with `theme` on the project and on every clip that carries one of its own, so the style wins everywhere. */
export function withTheme(document: unknown, theme: Style['theme']): unknown {
    const doc = document as { kind?: string; theme?: unknown; tracks?: Array<{ clip?: { theme?: unknown } }> };
    if (doc?.kind !== 'project') return { ...doc, theme };
    return {
        ...doc,
        theme,
        tracks: (doc.tracks ?? []).map((track) => (track.clip?.theme ? { ...track, clip: { ...track.clip, theme } } : track)),
    };
}
