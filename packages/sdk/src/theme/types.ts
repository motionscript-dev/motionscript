import type { EaseSpec, TextStyle, ThemeSource } from "@motionscript/core/sdk";

export type { ThemeSource };

/** The format a {@link Theme} is written in. */
export const THEME_FORMAT = 1;

/** One way a theme can render, such as light or dark. The first a theme lists is its default. */
export interface ThemeMode {
    id: string;
    name: string;
}

/** A colour string, a colour per mode (`{ "light": "#fff", "dark": "#111" }`), or an alias `"{other-id}"`, either way. */
export type ThemeColorValue = string | Record<string, string>;

export interface ThemeColor {
    id: string;
    name: string;
    value: ThemeColorValue;
    /** Only sorts the colours in a list. */
    group?: string;
    usage?: string;
}

export const THEME_FONT_SOURCES = ["google", "bundled", "file"] as const;

export interface ThemeFont {
    id: string;
    family: string;
    weights: number[];
    italics?: boolean;
    source: (typeof THEME_FONT_SOURCES)[number];
    /** For `source: "file"`: a path or an asset id. */
    file?: string;
    /** The family to set the text in when this one cannot be had. */
    fallback?: string;
    usage?: string;
}

/** A text style: the engine's {@link TextStyle} fields, with `font` naming a {@link ThemeFont} and `color` a {@link ThemeColor} in place of `fontFamily` and `fill`. */
export type ThemeTextStyle = Omit<TextStyle, "fontFamily" | "fill"> & {
    id: string;
    name: string;
    font: string;
    color?: string;
    usage?: string;
};

/**
 * Which entry plays which part. An open map; the conventional roles are `background`, `foreground` and `accent`
 * (colours), `series` (colours, in order), and `text` and `caption` (text styles).
 */
export interface ThemeRoles {
    background?: string;
    foreground?: string;
    accent?: string;
    series?: string[];
    /** The text style every text starts from: it compiles to `typography.default`. */
    text?: string;
    caption?: string;
    [role: string]: string | string[] | undefined;
}

/** How things move in this theme. Read by agents and tools; the engine never sees it. */
export interface ThemeMotion {
    /** How things arrive (`rise`, `pop`, `slide`, `fade`, `draw`, `type`…), and over how many seconds. */
    entrance?: { kind: string; seconds: number };
    /** Seconds between siblings arriving. */
    stagger?: number;
    /** Conventionally `enter`, `exit` and `move`. */
    eases?: Record<string, EaseSpec>;
    /** 1 settles without passing the mark; above it, by how much an entrance overshoots. */
    overshoot?: number;
}

export const THEME_ASSET_KINDS = ["image", "video", "audio", "model"] as const;

export interface ThemeAsset {
    id: string;
    name: string;
    kind: (typeof THEME_ASSET_KINDS)[number];
    src: string;
    /** A `src` per mode. */
    variants?: Record<string, string>;
    usage?: string;
}

/** A check a tool can run over a document in this theme. A warning, never a refusal to render. */
export type ThemeRule =
    /** No more than `max` visible nodes paint with `color` in any sampled frame. */
    | { kind: "maxPerFrame"; color: string; max: number }
    /** Every text is set in a family from `fonts`. */
    | { kind: "onlyFonts" }
    /** Every paint names a colour; a literal within `tolerance` of a colour (an OKLab distance: 0.02 is barely visible; 0.05 by default) is reported with that colour as the fix. */
    | { kind: "noRawColors"; tolerance?: number }
    /** Text in these styles reaches at least `min` (WCAG contrast ratio) against its ground, in every mode. */
    | { kind: "contrast"; text: string[]; min: number }
    /** Text and accent nodes stay `inset` (a fraction of the frame) inside its edges. */
    | { kind: "safeArea"; inset: number }
    /** A text in `style` has no more than `maxWords` words. */
    | { kind: "textLength"; style: string; maxWords: number };

export type ThemeRuleKind = ThemeRule["kind"];

export const THEME_RULE_KINDS: readonly ThemeRuleKind[] = ["maxPerFrame", "onlyFonts", "noRawColors", "contrast", "safeArea", "textLength"];

/** A whole look in one JSON file (`<id>.theme.json`): colours, fonts, text styles, motion and the notes that explain them. */
export interface Theme {
    format: typeof THEME_FORMAT;
    /** A lowercase slug, unique where the theme lives. Never changes. */
    id: string;
    name: string;
    /** Bumped on every saved change; a document records the revision it compiled. */
    revision?: number;
    /** The id of the theme this one builds on, one level deep: lists merge by `id` and maps key by key, this theme winning. */
    extends?: string;
    description?: string;
    tags?: Record<string, string | string[]>;
    modes?: ThemeMode[];
    colors: ThemeColor[];
    fonts?: ThemeFont[];
    text: ThemeTextStyle[];
    roles?: ThemeRoles;
    motion?: ThemeMotion;
    assets?: ThemeAsset[];
    rules?: ThemeRule[];
    /** What breaks the look, for people and agents; not checked. */
    avoid?: string[];
    /** The style guide, in Markdown. */
    guide?: string;
    /** A saved style id per component type (`"charts.bar": "minimal-bars"`), applied when a component is inserted. */
    components?: Record<string, string>;
}

/** One problem {@link checkTheme} found. `path` is a JSON path into the theme (`colors[2].value`). */
export interface ThemeIssue {
    severity: "error" | "warning";
    path: string;
    message: string;
}

/** Thrown by {@link compileTheme} for a theme with errors; `issues` holds every one. */
export class ThemeError extends Error {
    readonly issues: ThemeIssue[];

    constructor(themeId: string, issues: ThemeIssue[]) {
        super(`The theme "${themeId}" cannot compile:\n${issues.map((i) => `  ${i.path || "(theme)"}: ${i.message}`).join("\n")}`);
        this.name = "ThemeError";
        this.issues = issues;
    }
}
