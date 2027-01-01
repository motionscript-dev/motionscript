/**
 * CSS colour string -> normalized [R, G, B, A] tuple (0-1, for GPU uniforms). Accepts named colours (CSS plus the
 * names of the theme in scope, see {@link withTheme}), `var(--token, fallback)`, hex, rgb/hsl, lab/lch, oklab/oklch and
 * a Tailwind-style opacity suffix (`"white/10"`). No DOM, no `getComputedStyle`.
 */

import { CSS_COLOR_MAP } from './constants';

/** Normalized RGBA color: `[red, green, blue, alpha]` each in the 0–1 range. */
export type NormalizedColor = [number, number, number, number];

/** Loose color input accepted by prop interfaces — CSS string or pre-normalized tuple. */
export type Color = string | NormalizedColor;

function gammaEncode(c: number): number {
    c = Math.max(0, Math.min(1, c));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function linearToSrgb(r: number, g: number, b: number, a: number): NormalizedColor {
    return [gammaEncode(r), gammaEncode(g), gammaEncode(b), a];
}

/** Bradford-adapted XYZ D65 → linear-light sRGB matrix (IEC 61966-2-1). */
function xyzD65ToLinearSrgb(X: number, Y: number, Z: number): [number, number, number] {
    return [
        3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
        -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z,
        0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
    ];
}

/** Splits a colour function's inner content into three channel tokens and an alpha (slash or legacy comma form, via {@link readAlpha}). `null` on a wrong argument count or non-numeric alpha. */
function parseArgs(inner: string): { tokens: string[]; alpha: number } | null {
    const slashIdx = inner.lastIndexOf('/');
    let alphaToken: string | undefined;
    let colorPart = inner;
    if (slashIdx !== -1) {
        alphaToken = inner.slice(slashIdx + 1).trim();
        colorPart = inner.slice(0, slashIdx);
    }
    const tokens = colorPart.trim().split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 4 && alphaToken === undefined) alphaToken = tokens.pop();
    if (tokens.length !== 3) return null;
    const alpha = alphaToken === undefined ? 1 : readAlpha(alphaToken);
    if (!Number.isFinite(alpha)) return null;
    return { tokens, alpha };
}

/** Reads an alpha token: a number, or a percentage (`50%` is 0.5). `NaN` if neither. */
function readAlpha(token: string): number {
    return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token);
}

/** Reads a channel token as a number, scaling a percentage to `percentScale` and a bare number by `1 / numberScale`. `NaN` if it is not a number. */
function readChannel(token: string, percentScale: number, numberScale = 1): number {
    return token.endsWith('%') ? (Number(token.slice(0, -1)) / 100) * percentScale : Number(token) / numberScale;
}

const ANGLE_UNIT_DEGREES: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** Reads a CSS hue/angle token to degrees. A bare number is degrees; an unknown unit or a non-number is `NaN`. */
function readHue(token: string): number {
    const m = token.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/);
    if (!m) return NaN;
    return Number(m[1]) * ANGLE_UNIT_DEGREES[m[2] ?? 'deg'];
}

/** Returns `color` when every component is finite, otherwise `null` (unsupported format). */
function finiteColor(color: NormalizedColor): NormalizedColor | null {
    return color.every(Number.isFinite) ? color : null;
}

// The active scope sits on `globalThis` so separately bundled copies of this module (a prebuilt player bundle and
// compiled user code) read the one a session entered.
const _g = globalThis as Record<string, unknown>;

// Structural mirror of `ThemeTokens` declared locally so this module stays a leaf (`config.ts` imports `Color` from
// here; importing `ThemeTokens` back would be a cycle). Typography presets are stored opaquely, hence the loose `object`.
type ColorTokenInput = Color | { [key: string]: ColorTokenInput };
interface ThemeInput {
    colors?: Record<string, ColorTokenInput>;
    typography?: Record<string, object>;
    finishes?: Record<string, object>;
    styles?: Record<string, ScopedStyle>;
}

/** A theme's named style: props for any node, and those only one type takes. */
export interface ScopedStyle {
    readonly props: Readonly<Record<string, unknown>>;
    readonly types?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/**
 * A theme ready to resolve against: its colours flattened (`blue-500`) and parsed, its typography presets by
 * lowercase name, and its finishes and node styles the same way. Made by {@link themeScope}; entered with {@link withTheme}.
 */
export interface ThemeScope {
    readonly colors: ReadonlyMap<string, NormalizedColor>;
    readonly typography: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
    readonly finishes: ReadonlyMap<string, object>;
    readonly styles: ReadonlyMap<string, ScopedStyle>;
    /** @internal Colours already parsed against this scope, by the string as given: a scene repeats its strings every frame. */
    readonly _parsed: Map<string, NormalizedColor | null>;
}

function emptyScope(): ThemeScope {
    return { colors: new Map(), typography: new Map(), finishes: new Map(), styles: new Map(), _parsed: new Map() };
}

if (!_g.__msNoTheme) _g.__msNoTheme = emptyScope();
/** The scope with no theme: CSS names, hex and colour functions only, and no typography presets. */
export const NO_THEME = _g.__msNoTheme as ThemeScope;

if (!_g.__msActiveTheme) _g.__msActiveTheme = { current: NO_THEME };
const ACTIVE = _g.__msActiveTheme as { current: ThemeScope };

const SCOPES = new WeakMap<object, ThemeScope>();

/**
 * `tokens` ready to resolve against, made once per tokens object. A colour may name one listed before it
 * (`accent: "coral"`). `null`, `undefined` and a theme with nothing in it are {@link NO_THEME}.
 */
export function themeScope(tokens: ThemeInput | null | undefined): ThemeScope {
    if (!tokens) return NO_THEME;
    const known = SCOPES.get(tokens);
    if (known) return known;
    const scope = emptyScope();
    const colors = scope.colors as Map<string, NormalizedColor>;
    flattenColors(tokens.colors, '', colors, scope);
    // Strings parsed while the map filled may have missed a name listed later.
    scope._parsed.clear();
    const typography = scope.typography as Map<string, Record<string, unknown>>;
    for (const [name, preset] of Object.entries(tokens.typography ?? {})) {
        // Stored opaquely; widened to the readable record shape at this boundary only.
        typography.set(name.toLowerCase(), preset as Record<string, unknown>);
    }
    for (const [name, finish] of Object.entries(tokens.finishes ?? {})) (scope.finishes as Map<string, object>).set(name.toLowerCase(), finish);
    for (const [name, style] of Object.entries(tokens.styles ?? {})) (scope.styles as Map<string, ScopedStyle>).set(name.toLowerCase(), style);
    const out = [colors, typography, scope.finishes, scope.styles].every((map) => map.size === 0) ? NO_THEME : scope;
    SCOPES.set(tokens, out);
    return out;
}

/** Flattens nested colour groups into dash-joined lowercase keys (`blue-500`), parsing each leaf. Arrays and strings are leaves. */
function flattenColors(
    tokens: Record<string, ColorTokenInput> | undefined,
    prefix: string,
    out: Map<string, NormalizedColor>,
    scope: ThemeScope,
): void {
    if (!tokens) return;
    for (const [name, token] of Object.entries(tokens)) {
        const key = prefix ? `${prefix}-${name}` : name;
        if (token != null && !Array.isArray(token) && typeof token === 'object') {
            flattenColors(token as Record<string, ColorTokenInput>, key, out, scope);
        } else {
            const color = token as Color;
            out.set(key.toLowerCase(), Array.isArray(color) ? (color as NormalizedColor) : parseColor(color, scope));
        }
    }
}

/** The scope colour names and text variants resolve against right now: the one the innermost {@link withTheme} entered, else {@link NO_THEME}. */
export function activeTheme(): ThemeScope {
    return ACTIVE.current;
}

function isScope(theme: ThemeScope | ThemeInput): theme is ThemeScope {
    return theme.colors instanceof Map;
}

/**
 * Runs `run` with colour names and text variants resolving against `theme`, and puts the previous scope back
 * after, thrown or not. Synchronous only: a session enters its clip's theme around each synchronous piece of
 * work (building, evaluating, laying out, drawing), so work for another theme can run at any `await` between them.
 * A `run` that returns a promise throws, since what it does after its first `await` would run outside the scope.
 *
 * @example
 * withTheme({ colors: { accent: "#e96767" } }, () => parseColor("accent"));
 */
export function withTheme<T>(theme: ThemeScope | ThemeInput | null | undefined, run: () => T): T {
    const scope = !theme ? NO_THEME : isScope(theme) ? theme : themeScope(theme);
    const previous = ACTIVE.current;
    if (previous === scope) return run();
    ACTIVE.current = scope;
    try {
        const out = run();
        if (out !== null && typeof out === 'object' && typeof (out as { then?: unknown }).then === 'function') {
            throw new TypeError('withTheme runs synchronous work only: the scope ends before an awaited continuation runs.');
        }
        return out;
    } finally {
        ACTIVE.current = previous;
    }
}

/** A `theme.typography` preset by name, case-insensitive; `undefined` when the theme has none of that name. */
export function getTypographyPreset(name: string, theme: ThemeScope = ACTIVE.current): Record<string, unknown> | undefined {
    return theme.typography.get(name.toLowerCase()) as Record<string, unknown> | undefined;
}

/** A lowercased colour string without its opacity suffix, read without theme names. */
function parseLiteral(str: string): NormalizedColor | null {
    return CSS_COLOR_MAP.get(str) ??
        parseHex(str) ??
        parseRgb(str) ??
        parseHsl(str) ??
        parseLab(str) ??
        parseLch(str) ??
        parseOklab(str) ??
        parseOklch(str);
}

/**
 * A colour string read as a literal: a CSS name, hex or colour function, with the `name/N` opacity suffix, and
 * never a theme name (a `var(--token, fallback)` reads as its fallback). `null` when it is not one, with no
 * warning, so a caller can report it.
 */
export function parseColorLiteral(cssStr: string): NormalizedColor | null {
    return parseNamed(cssStr.trim().toLowerCase(), NO_THEME);
}

function parseHex(str: string): NormalizedColor | null {
    if (!str.startsWith('#')) return null;
    let hex = str.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4)
        hex = hex.split('').map(c => c + c).join('');
    const int = parseInt(hex, 16);
    if (hex.length === 6)
        return [(int >> 16 & 255) / 255, (int >> 8 & 255) / 255, (int & 255) / 255, 1];
    if (hex.length === 8)
        return [(int >>> 24) / 255, (int >> 16 & 255) / 255, (int >> 8 & 255) / 255, (int & 255) / 255];
    return null;
}

function parseRgb(str: string): NormalizedColor | null {
    const m = str.match(/^rgba?\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    const [r, g, b] = args.tokens.map(t => readChannel(t, 1, 255));
    return finiteColor([r, g, b, args.alpha]);
}

/** Parses `hsl()` / `hsla()`. The hue takes `deg`, `grad`, `rad` or `turn` (a bare number is degrees). */
function parseHsl(str: string): NormalizedColor | null {
    const m = str.match(/^hsla?\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    const h = readHue(args.tokens[0]);
    const s = parseFloat(args.tokens[1]) / 100;
    const l = parseFloat(args.tokens[2]) / 100;
    const k = (n: number) => (((n + h / 30) % 12) + 12) % 12;
    const chroma = s * Math.min(l, 1 - l);
    const f = (n: number) => l - chroma * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return finiteColor([f(0), f(8), f(4), args.alpha]);
}

/** Parses `lab(L a b)` (CIE L*a*b*, D50 white point). */
function parseLab(str: string): NormalizedColor | null {
    const m = str.match(/^lab\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    const L = parseFloat(args.tokens[0]);
    const a = parseFloat(args.tokens[1]);
    const b = parseFloat(args.tokens[2]);
    return finiteColor(labToNormalized(L, a, b, args.alpha));
}

/** Parses `lch(L C H)` (CIE L*C*h°, polar form of Lab). */
function parseLch(str: string): NormalizedColor | null {
    const m = str.match(/^lch\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    const L = parseFloat(args.tokens[0]);
    const C = parseFloat(args.tokens[1]);
    const rad = readHue(args.tokens[2]) * (Math.PI / 180);
    return finiteColor(labToNormalized(L, C * Math.cos(rad), C * Math.sin(rad), args.alpha));
}

function parseOklab(str: string): NormalizedColor | null {
    const m = str.match(/^oklab\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    // L: 0–1 as number, or 0%–100% (100% = 1); a, b: 100% = 0.4 per CSS Color 4.
    const [L, a, b] = [readChannel(args.tokens[0], 1), readChannel(args.tokens[1], 0.4), readChannel(args.tokens[2], 0.4)];
    return finiteColor(oklabToNormalized(L, a, b, args.alpha));
}

function parseOklch(str: string): NormalizedColor | null {
    const m = str.match(/^oklch\s*\((.+)\)/);
    if (!m) return null;
    const args = parseArgs(m[1]);
    if (!args) return null;
    // L: 0–1 or percentage; C: 0–0.4 or percentage (100% = 0.4).
    const L = readChannel(args.tokens[0], 1);
    const C = readChannel(args.tokens[1], 0.4);
    const rad = readHue(args.tokens[2]) * (Math.PI / 180);
    return finiteColor(oklabToNormalized(L, C * Math.cos(rad), C * Math.sin(rad), args.alpha));
}

/** Converts CIE L*a*b* (D50) to a normalized sRGB color. */
function labToNormalized(L: number, a: number, b: number, alpha: number): NormalizedColor {
    const e = 0.008856, k = 903.3;
    const fy = (L + 16) / 116;
    const fx = a / 500 + fy;
    const fz = fy - b / 200;
    const X = (fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k) * 0.95047;
    const Y = L > k * e ? ((L + 16) / 116) ** 3 : L / k;
    const Z = (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k) * 1.08883;
    const [lr, lg, lb] = xyzD65ToLinearSrgb(X, Y, Z);
    return linearToSrgb(lr, lg, lb, alpha);
}

/** Converts Oklab to a normalized sRGB color using the standard Björn Ottosson matrix. */
function oklabToNormalized(L: number, a: number, b: number, alpha: number): NormalizedColor {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
    return linearToSrgb(
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.6956065236 * s,
        alpha,
    );
}

/** Splits a Tailwind-style opacity suffix (`"white/10"`, percent 0-100) off a colour string. Only a slash outside parentheses counts, so `rgb(0 0 255 / 0.25)` is untouched. Returns the bare string and the opacity fraction. */
function splitOpacitySuffix(str: string): { color: string; opacity: number } {
    if (str.includes('(')) return { color: str, opacity: 1 };
    const m = str.match(/^(.*[^/])\/\s*([\d.]+)%?$/);
    if (!m) return { color: str, opacity: 1 };
    const pct = parseFloat(m[2]);
    if (!Number.isFinite(pct)) return { color: str, opacity: 1 };
    return { color: m[1].trim(), opacity: Math.max(0, Math.min(1, pct / 100)) };
}

/**
 * A theme token with a literal fallback, CSS custom-property style: `var(--surface, #15130e)` is the theme's
 * `surface` when the theme has one, else `#15130e`. The fallback is any colour string (another `var()` included);
 * without one, a missing token is an unsupported colour. `var(` is no colour function and a theme name has no
 * parentheses, so it cannot collide with a name, hex, colour function, `name/N` or a flattened `group-500`.
 */
const TOKEN = /^var\(\s*--([\w-]+)\s*(?:,\s*(.+?))?\s*\)$/;

/** A lowercased, trimmed `var()` split into its token name and fallback, or `null` when `str` is not one. */
function splitToken(str: string): { name: string; fallback: string | undefined } | null {
    if (!str.startsWith('var(')) return null;
    const m = str.match(TOKEN);
    return m ? { name: m[1], fallback: m[2] } : null;
}

/** A theme token's colour: the theme's own, else its fallback's. */
function parseToken(token: { name: string; fallback: string | undefined }, theme: ThemeScope): NormalizedColor | null {
    return theme.colors.get(token.name) ?? (token.fallback === undefined ? null : parseNamed(token.fallback, theme));
}

/** A lowercased, trimmed colour string against `theme`, or `null` when it is not one. */
function parseNamed(str: string, theme: ThemeScope): NormalizedColor | null {
    const token = splitToken(str);
    if (token) return parseToken(token, theme);
    const { color, opacity } = splitOpacitySuffix(str);
    const parsed = theme.colors.get(color) ?? parseLiteral(color);
    if (!parsed || opacity === 1) return parsed;
    // A copy: named and theme lookups return shared tuples.
    return [parsed[0], parsed[1], parsed[2], parsed[3] * opacity];
}

/**
 * Parses a colour string into normalized `[R, G, B, A]` against `theme` (by default the one a session entered,
 * see {@link withTheme}): a theme name, a `var(--token, fallback)`, a CSS name, hex or colour function, with the
 * `name/N` opacity suffix. Warns and returns opaque black for anything else.
 */
export function parseColor(cssStr: string, theme: ThemeScope = ACTIVE.current): NormalizedColor {
    const cache = theme._parsed;
    const known = cache.get(cssStr);
    if (known) return known;
    const color = parseNamed(cssStr.trim().toLowerCase(), theme);
    if (!color) {
        console.warn(`[Motion Engine] Unsupported color format: "${cssStr}". Defaulting to black.`);
        return [0, 0, 0, 1];
    }
    if (cache.size >= PARSED_MAX) cache.clear();
    cache.set(cssStr, color);
    return color;
}

/** Whether `cssStr` is a colour against the theme a session entered, as {@link parseColor} reads it; says nothing. */
export function isColorString(cssStr: string): boolean {
    const theme = ACTIVE.current, cache = theme._parsed;
    let color = cache.get(cssStr);
    if (color === undefined) {
        color = parseNamed(cssStr.trim().toLowerCase(), theme);
        if (cache.size >= PARSED_MAX) cache.clear();
        cache.set(cssStr, color);
    }
    return color !== null;
}

const PARSED_MAX = 16384;
