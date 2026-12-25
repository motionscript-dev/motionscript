import { Color } from "@/attributes/shape/fill/color/parser";
import type { FinishDefinition } from "@/attributes/shape/finish/finish";
import type { TextStyle } from "@/attributes/text/types";

/** A color token: a resolvable {@link Color}, or a nested group flattened to dash-joined names (`{ blue: { 500: … } }` → `blue-500`). */
export type ColorToken = Color | ColorGroup;
export interface ColorGroup { [key: string]: ColorToken; }

/** Named color tokens, possibly nested, referenced by flattened name in any `fill`/`stroke` string. */
export type ColorTokens = Record<string, ColorToken>;

/** A named text-style preset for a `Text` `variant`: each field it sets supplies that style key unless the author set it. Same shape as `<DefaultTextStyle>` defaults. */
export type TypographyPreset = TextStyle;

/** Typography presets keyed by variant name. `default` is reserved: applied to every `Text` as a project-wide base for any key a more specific source (explicit prop, `variant`, `<DefaultTextStyle>`) doesn't set. Declared explicitly (not folded into the index signature) so editors autocomplete it. */
export type Typography = { default?: TypographyPreset } & Record<string, TypographyPreset>;

/** How a colour becomes a surface, by the name a node's `finish` gives. */
export type FinishTokens = Record<string, FinishDefinition>;

/**
 * Props a node takes by naming this style in its `variant`: whatever it leaves unset itself. A type takes only the
 * props it has, so one style serves shapes, stages and meshes; `types` adds what only one node type gets.
 */
export interface NodeStyle {
    props: Record<string, unknown>;
    types?: Record<string, Record<string, unknown>>;
}

/** What a document renders with: colour tokens, typography presets, finishes and node styles. A theme compiles down to these (`compileTheme` in `@motionscript/sdk/theme`). */
export interface ThemeTokens {
    /** Named color tokens (possibly grouped) for `fill`/`stroke` strings. */
    colors?: ColorTokens;
    /** Named text-style presets selected via a `Text` `variant`. */
    typography?: Typography;
    /** Named finishes, for a node's `finish`. */
    finishes?: FinishTokens;
    /** Named styles, for a node's `variant`. */
    styles?: Record<string, NodeStyle>;
}

/**
 * Which theme a document's `theme` was compiled from: its id and the revision compiled. A
 * reference for the tools that offer an update when the theme moves on; the engine never reads it, and a document
 * renders from its own `theme` alone.
 */
export interface ThemeSource {
    id: string;
    revision?: number;
}
