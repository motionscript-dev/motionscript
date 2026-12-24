import type { EaseSpec, FinishDefinition, NodeStyle, TextStyle, ThemeSource } from "@motionscript/core/sdk";

export type { ThemeSource };

/** The format a {@link Theme} is written in. */
export const THEME_FORMAT = 1;

export interface ThemeColor {
    id: string;
    name: string;
    /** A colour string, or an alias `"{other-id}"`. */
    value: string;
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
    usage?: string;
}

/** How a colour becomes a surface in this theme, in 2D and 3D alike: the engine's {@link FinishDefinition}, whose `ink` and `paper` may name a {@link ThemeColor}. A node takes it by `finish: "<id>"`. */
export interface ThemeFinish extends FinishDefinition {
    id: string;
    name: string;
    usage?: string;
}

/**
 * A named look for a node: the props it takes by `variant: "<id>"`, under its own. A type takes only the props it has,
 * so one style serves shapes, stages and meshes; `types` adds what one node type alone gets. Every built-in theme
 * has the conventional ones (`THEME_STYLE_NAMES`), so a document written on them takes any theme.
 */
export interface ThemeStyle extends NodeStyle {
    id: string;
    name: string;
    usage?: string;
}

/** A finished scene in this theme, to look at and to copy from. The document itself is kept beside the theme, not in it. */
export interface ThemePlate {
    id: string;
    name: string;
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
    /** Text in these styles reaches at least `min` (WCAG contrast ratio) against its ground. */
    | { kind: "contrast"; text: string[]; min: number }
    /** Text and accent nodes stay `inset` (a fraction of the frame) inside its edges. */
    | { kind: "safeArea"; inset: number }
    /** A text in `style` has no more than `maxWords` words. */
    | { kind: "textLength"; style: string; maxWords: number }
    /** Every shape, stage and solid names one of the theme's styles in `variant`, and leaves its corners, shadows, finish, lights and materials to it. */
    | { kind: "namedStyles" };

export type ThemeRuleKind = ThemeRule["kind"];

export const THEME_RULE_KINDS: readonly ThemeRuleKind[] = ["maxPerFrame", "onlyFonts", "noRawColors", "contrast", "safeArea", "textLength", "namedStyles"];

/** A whole look in one JSON file (`<id>.theme.json`): colours, fonts, text styles, finishes, node styles, motion and the notes that explain them. */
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
    colors: ThemeColor[];
    fonts?: ThemeFont[];
    text: ThemeTextStyle[];
    finishes?: ThemeFinish[];
    styles?: ThemeStyle[];
    plates?: ThemePlate[];
    roles?: ThemeRoles;
    motion?: ThemeMotion;
    assets?: ThemeAsset[];
    rules?: ThemeRule[];
    /** What breaks the look, for people and agents; not checked. */
    avoid?: string[];
    /** The style guide, in Markdown. */
    guide?: string;
    /** The style each node type starts in (`"barChart": "panel"`): one of `styles`, else the id of a style saved elsewhere. Applied when a node is inserted. */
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
