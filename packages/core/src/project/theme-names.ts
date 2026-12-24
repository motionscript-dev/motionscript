/**
 * The conventional token names: a short shared vocabulary that kits' defaults name and any theme may define, so a
 * themed document restyles every kit with no per-component setup. A theme is free to define other names too.
 */

/** Colour tokens: scene ground, panels and plot areas, main text and strokes, secondary text and axis labels, key shapes and the first series, supporting shapes, the one thing to look at, and grid lines, dividers and borders. Data series are `series-1`… ({@link seriesColor}). */
export const THEME_COLOR_NAMES = ["background", "surface", "ink", "muted", "primary", "secondary", "accent", "rule"] as const;
export type ThemeColorName = (typeof THEME_COLOR_NAMES)[number];

/** Text styles (typography presets) kits set their words in, by `variant`. */
export const THEME_TEXT_NAMES = ["title", "heading", "body", "label", "figure"] as const;
export type ThemeTextName = (typeof THEME_TEXT_NAMES)[number];

/** Styles a theme gives any node that names one in its `variant`: a plain shape, a card or callout, a line or connector, the one thing to look at, a 3D stage, and a solid thing on it. */
export const THEME_STYLE_NAMES = ["shape", "panel", "line", "highlight", "stage", "solid"] as const;
export type ThemeStyleName = (typeof THEME_STYLE_NAMES)[number];

/** The colour token of data series `n`, counted from 1: `series-1`, `series-2`… */
export function seriesColor(n: number): `series-${number}` {
    if (!Number.isInteger(n) || n < 1) throw new RangeError(`A series is counted from 1, not ${n}.`);
    return `series-${n}`;
}

const TOKEN_NAME = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * A colour that is the theme's `name` when the theme has one, else `fallback`: `var(--name, fallback)`, which
 * `parseColor` reads and a document or a saved style stores as it is. A kit's default written this way renders
 * exactly as `fallback` with no theme. `fallback` is any colour string, another `themeColor` included.
 *
 * @example
 * themeColor("surface", "#15130e") // "var(--surface, #15130e)"
 */
export function themeColor(name: ThemeColorName | `series-${number}` | (string & {}), fallback: string): string {
    if (!TOKEN_NAME.test(name)) throw new TypeError(`"${name}" is not a theme token name: lowercase letters, digits, "-" and "_".`);
    return `var(--${name}, ${fallback})`;
}
