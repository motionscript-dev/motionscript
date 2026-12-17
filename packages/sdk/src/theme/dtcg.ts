import { aliasTarget, flatten, guessRoles, hexOf, isRecord, minter, numberOf, rgbaOf, titleOf, valueIn } from "./convert";
import { slugId } from "./slug";
import { THEME_FORMAT, type Theme, type ThemeColor, type ThemeFont, type ThemeMode, type ThemeTextStyle } from "./types";

/** The `$extensions` key this format's own fields ride under in a DTCG file. */
export const DTCG_EXTENSION = "dev.motionscript";

/** A W3C Design Tokens (DTCG) file: groups of tokens, each with `$value` and `$type`. */
export type DtcgTokens = Record<string, unknown>;

type Token = { $type?: string; $value?: unknown; $description?: string; $extensions?: Record<string, unknown> };

function dtcgColor(value: string): unknown {
    const rgba = rgbaOf(value);
    if (!rgba) return value;
    const hex = hexOf(value)!;
    return { colorSpace: "srgb", components: rgba.slice(0, 3).map((c) => Math.round(c * 10000) / 10000), alpha: rgba[3], hex: hex.slice(0, 7) };
}

/** A theme colour value (a colour or `{id}`) as a DTCG `$value`. */
function colorValue(value: string): unknown {
    const target = aliasTarget(value);
    return target !== undefined ? `{color.${target}}` : dtcgColor(value);
}

/**
 * `theme` (merged with the `base` it extends) as DTCG tokens: a `color` group (aliases as `{color.<id>}`), a
 * `font` group of `fontFamily` tokens (family then fallback) and a `text` group of `typography` tokens whose
 * `fontFamily` aliases the font. Each `$value` is in `mode` (the theme's first by default). Modes travel in
 * `$extensions["dev.motionscript"]`: on a colour, `modes` holds its value in every mode, so one file carries the
 * whole theme and a DTCG tool that ignores extensions reads the one mode; at the root, the theme's id, name, modes
 * and the fields DTCG has no token for (roles, motion, avoid, guide). A text style's colour is in its extensions too,
 * since a DTCG typography token has none.
 */
export function toDtcg(theme: Theme, options: { mode?: string; base?: Theme } = {}): DtcgTokens {
    const merged = flatten(theme, options.base);
    const modes = merged.modes ?? [];
    const first = modes[0]?.id;
    const mode = options.mode ?? first;
    const color: Record<string, Token> = {};
    for (const c of merged.colors) {
        const own: Record<string, unknown> = { name: c.name };
        if (c.group) own.group = c.group;
        if (typeof c.value !== "string") own.modes = Object.fromEntries(modes.map((m) => [m.id, colorValue(valueIn(c.value, m.id, first) ?? "")]));
        color[c.id] = {
            $type: "color",
            $value: colorValue(valueIn(c.value, mode, first) ?? ""),
            ...(c.usage && { $description: c.usage }),
            $extensions: { [DTCG_EXTENSION]: own },
        };
    }
    const font: Record<string, Token> = {};
    for (const f of merged.fonts ?? []) {
        font[f.id] = {
            $type: "fontFamily",
            $value: f.fallback ? [f.family, f.fallback] : f.family,
            ...(f.usage && { $description: f.usage }),
            $extensions: { [DTCG_EXTENSION]: { weights: f.weights, source: f.source, ...(f.italics && { italics: true }), ...(f.file && { file: f.file }) } },
        };
    }
    const text: Record<string, Token> = {};
    for (const t of merged.text) {
        const value: Record<string, unknown> = { fontFamily: `{font.${t.font}}` };
        if (typeof t.fontSize === "number") value.fontSize = { value: t.fontSize, unit: "px" };
        if (t.fontWeight !== undefined) value.fontWeight = t.fontWeight;
        if (t.letterSpacing !== undefined) value.letterSpacing = { value: t.letterSpacing, unit: "px" };
        if (t.lineHeight !== undefined) value.lineHeight = t.lineHeight;
        const own: Record<string, unknown> = { name: t.name };
        if (t.color) own.color = t.color;
        if (t.fontSize === "autofit") own.fontSize = "autofit";
        if (t.fontStyle) own.fontStyle = t.fontStyle;
        if (t.textAlign) own.textAlign = t.textAlign;
        text[t.id] = { $type: "typography", $value: value, ...(t.usage && { $description: t.usage }), $extensions: { [DTCG_EXTENSION]: own } };
    }
    const root: Record<string, unknown> = { id: merged.id, name: merged.name };
    if (modes.length) Object.assign(root, { modes, mode });
    for (const key of ["revision", "tags", "roles", "motion", "assets", "rules", "avoid", "guide", "components"] as const) {
        if (merged[key] !== undefined) root[key] = merged[key];
    }
    return {
        ...(merged.description && { $description: merged.description }),
        $extensions: { [DTCG_EXTENSION]: root },
        color,
        ...(Object.keys(font).length && { font }),
        text,
    };
}

interface Found {
    path: string[];
    type: string | undefined;
    token: Token;
}

/** Every token under `group`, with the `$type` it inherits. */
function walk(group: Record<string, unknown>, path: string[], inherited: string | undefined, out: Found[]): void {
    const type = typeof group.$type === "string" ? group.$type : inherited;
    for (const [key, value] of Object.entries(group)) {
        if (key.startsWith("$") || !isRecord(value)) continue;
        if ("$value" in value) out.push({ path: [...path, key], type: typeof value.$type === "string" ? value.$type : type, token: value as Token });
        else walk(value, [...path, key], type, out);
    }
}

/** A DTCG colour `$value` (a string, or `{ colorSpace, components, alpha, hex }`) as a colour string. */
function colorString(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (!isRecord(value)) return undefined;
    const alpha = typeof value.alpha === "number" ? value.alpha : 1;
    if (typeof value.hex === "string") {
        if (alpha >= 1) return value.hex;
        const a = Math.round(alpha * 255).toString(16).padStart(2, "0");
        return `${value.hex.slice(0, 7)}${a}`;
    }
    const c = value.components;
    if (Array.isArray(c) && c.length >= 3 && (value.colorSpace === undefined || value.colorSpace === "srgb")) {
        const [r, g, b] = c.map((n) => Math.round(Number(n) * 255));
        return alpha >= 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
    }
    return undefined;
}

const REFERENCE = /^\{([^{}]+)\}$/;
const own = (token: Token): Record<string, unknown> => (isRecord(token.$extensions?.[DTCG_EXTENSION]) ? token.$extensions[DTCG_EXTENSION] as Record<string, unknown> : {});

/**
 * A theme from DTCG tokens. Colour tokens become colours (their path, top group `color` dropped, joined by `-` as
 * the id; the group between as `group`), `{a.b}` references become aliases, `fontFamily` tokens become fonts and
 * `typography` tokens text styles. Modes, names and the theme's other fields come back from
 * `$extensions["dev.motionscript"]` when a file {@link toDtcg} wrote has them; a plain DTCG file gives a theme in
 * one mode, its roles guessed from conventional ids.
 */
export function fromDtcg(json: unknown, options: { id?: string; name?: string } = {}): Theme {
    if (!isRecord(json)) throw new TypeError("DTCG tokens are a JSON object of groups.");
    const found: Found[] = [];
    walk(json, [], undefined, found);
    const meta = isRecord(json.$extensions?.[DTCG_EXTENSION as never]) ? (json.$extensions as Record<string, Record<string, unknown>>)[DTCG_EXTENSION] : {};
    const modes = Array.isArray(meta.modes) ? (meta.modes as ThemeMode[]) : [];

    const idFor = new Map<string, string>();
    const mint = { color: minter(), font: minter(), text: minter() };
    const idOf = (kind: keyof typeof mint, path: string[]) => {
        const key = path.join(".");
        if (!idFor.has(key)) {
            const rest = path.length > 1 && /^(colou?rs?|fonts?|font-?famil(y|ies)|text|typography|type)$/i.test(path[0]) ? path.slice(1) : path;
            idFor.set(key, mint[kind](rest.join("-")));
        }
        return idFor.get(key)!;
    };
    const isColor = (f: Found) => f.type === "color";
    const isFont = (f: Found) => f.type === "fontFamily";
    const isText = (f: Found) => f.type === "typography";
    for (const f of found) {
        if (isColor(f)) idOf("color", f.path);
        else if (isFont(f)) idOf("font", f.path);
        else if (isText(f)) idOf("text", f.path);
    }
    const ref = (value: unknown): string | undefined => {
        const m = typeof value === "string" ? REFERENCE.exec(value.trim()) : null;
        return m ? idFor.get(m[1]) : undefined;
    };
    const color = (value: unknown): string => {
        const target = ref(value);
        return target !== undefined ? `{${target}}` : colorString(value) ?? "";
    };

    const colors: ThemeColor[] = found.filter(isColor).map((f) => {
        const ext = own(f.token);
        const id = idOf("color", f.path);
        const inModes = isRecord(ext.modes) ? ext.modes : undefined;
        const group = typeof ext.group === "string" ? ext.group : f.path.length > 2 ? f.path.slice(1, -1).join(" ") : undefined;
        return {
            id,
            name: typeof ext.name === "string" ? ext.name : titleOf(f.path[f.path.length - 1]),
            value: inModes ? Object.fromEntries(Object.entries(inModes).map(([m, v]) => [m, color(v)])) : color(f.token.$value),
            ...(group && { group }),
            ...(f.token.$description && { usage: f.token.$description }),
        };
    });

    const fonts: ThemeFont[] = found.filter(isFont).map((f) => {
        const ext = own(f.token);
        const families = Array.isArray(f.token.$value) ? f.token.$value.map(String) : [String(f.token.$value)];
        return {
            id: idOf("font", f.path),
            family: families[0],
            weights: Array.isArray(ext.weights) ? ext.weights.filter((w): w is number => typeof w === "number") : [400],
            ...(ext.italics === true && { italics: true }),
            source: ext.source === "bundled" || ext.source === "file" ? ext.source : "google",
            ...(typeof ext.file === "string" && { file: ext.file }),
            ...(families[1] && { fallback: families[1] }),
            ...(f.token.$description && { usage: f.token.$description }),
        } as ThemeFont;
    });

    const text: ThemeTextStyle[] = found.filter(isText).map((f) => {
        const ext = own(f.token);
        const value = isRecord(f.token.$value) ? f.token.$value : {};
        const size = numberOf(value.fontSize);
        let font = ref(value.fontFamily);
        if (font === undefined) {
            const family = Array.isArray(value.fontFamily) ? String(value.fontFamily[0]) : String(value.fontFamily ?? "Inter");
            font = fonts.find((x) => x.family === family)?.id;
            if (font === undefined) {
                font = slugId(family, fonts.map((x) => x.id));
                fonts.push({ id: font, family, weights: [], source: "google" });
            }
            const entry = fonts.find((x) => x.id === font)!;
            const weight = numberOf(value.fontWeight);
            if (weight !== undefined && !entry.weights.includes(weight)) entry.weights.push(weight);
        }
        const style: ThemeTextStyle = { id: idOf("text", f.path), name: typeof ext.name === "string" ? ext.name : titleOf(f.path[f.path.length - 1]), font };
        if (ext.fontSize === "autofit") style.fontSize = "autofit";
        else if (size !== undefined) style.fontSize = size;
        const weight = numberOf(value.fontWeight);
        if (weight !== undefined) style.fontWeight = weight;
        if (ext.fontStyle === "italic" || ext.fontStyle === "normal") style.fontStyle = ext.fontStyle;
        const spacing = numberOf(value.letterSpacing, size);
        if (spacing !== undefined) style.letterSpacing = spacing;
        const lineHeight = numberOf(value.lineHeight, 1);
        if (lineHeight !== undefined) style.lineHeight = lineHeight;
        if (typeof ext.textAlign === "string") style.textAlign = ext.textAlign as ThemeTextStyle["textAlign"];
        if (typeof ext.color === "string") style.color = ext.color;
        if (f.token.$description) style.usage = f.token.$description;
        return style;
    });
    for (const font of fonts) if (font.weights.length === 0) font.weights.push(400);

    const name = options.name ?? (typeof meta.name === "string" ? meta.name : "Imported theme");
    const theme: Theme = {
        format: THEME_FORMAT,
        id: options.id ?? (typeof meta.id === "string" ? meta.id : minter()(name)),
        name,
        revision: typeof meta.revision === "number" ? meta.revision : 1,
        ...(typeof json.$description === "string" && { description: json.$description }),
        ...(modes.length && { modes }),
        colors,
        ...(fonts.length && { fonts }),
        text,
    };
    for (const key of ["tags", "roles", "motion", "assets", "rules", "avoid", "guide", "components"] as const) {
        if (meta[key] !== undefined) (theme as unknown as Record<string, unknown>)[key] = meta[key];
    }
    if (theme.roles === undefined) {
        const roles = guessRoles(colors.map((c) => c.id), text);
        if (roles) theme.roles = roles;
    }
    return theme;
}
