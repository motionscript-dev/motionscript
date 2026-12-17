import { compileTheme } from "./compile";
import { aliasTarget, flatten, fontsFor, guessRoles, hexOf, isRecord, minter, numberOf, TEXT_FIELDS, titleOf } from "./convert";
import { slugId } from "./slug";
import { THEME_FORMAT, type Theme, type ThemeColor, type ThemeFont, type ThemeMode, type ThemeTextStyle } from "./types";

/** A colour in a design-system `tokens.json`. */
export interface DesignSystemColor {
    id: string;
    name: string;
    /** `#rrggbb` in the default mode, aliases followed. */
    value: string;
    /** The colour id this one points at, when it is an alias. */
    alias?: string;
    /** Its value in every mode (an alias as `{id}`), for a theme with modes. */
    values?: Record<string, string>;
    group?: string;
    usage?: string;
}

/** A text style in a design-system `tokens.json`. */
export interface DesignSystemTextStyle {
    id: string;
    name: string;
    fontFamily: string;
    fontSize?: number | "autofit";
    fontWeight?: number;
    fontStyle?: string;
    letterSpacing?: number;
    lineHeight?: number;
    textAlign?: string;
    /** A colour id. */
    color?: string;
    usage?: string;
}

export interface DesignSystemFont {
    id: string;
    family: string;
    weights: number[];
    italics?: boolean;
    source: string;
    fallback?: string;
    usage?: string;
}

/**
 * A design system's `tokens.json` as Claude's design tools read it: ordered lists of named entries with a value
 * and a usage note. The theme's roles, motion, avoid list and guide ride along under their own names.
 */
export interface DesignSystemTokens {
    name: string;
    id?: string;
    description?: string;
    modes?: ThemeMode[];
    colors: DesignSystemColor[];
    typography: DesignSystemTextStyle[];
    fonts: DesignSystemFont[];
    roles?: Theme["roles"];
    motion?: Theme["motion"];
    avoid?: string[];
    guide?: string;
}

/** `theme` (merged with the `base` it extends) as a design-system `tokens.json`. */
export function toDesignSystem(theme: Theme, options: { base?: Theme } = {}): DesignSystemTokens {
    const merged = flatten(theme, options.base);
    const modes = merged.modes ?? [];
    const resolved = compileTheme(theme, { base: options.base }).colors as Record<string, string>;
    const families = new Map((merged.fonts ?? []).map((f) => [f.id, f.family]));
    return {
        name: merged.name,
        id: merged.id,
        ...(merged.description && { description: merged.description }),
        ...(modes.length && { modes }),
        colors: merged.colors.map((color) => {
            const alias = typeof color.value === "string" ? aliasTarget(color.value) : undefined;
            return {
                id: color.id,
                name: color.name,
                value: hexOf(resolved[color.id]) ?? resolved[color.id],
                ...(alias && { alias }),
                ...(typeof color.value !== "string" && { values: { ...color.value } }),
                ...(color.group && { group: color.group }),
                ...(color.usage && { usage: color.usage }),
            };
        }),
        typography: merged.text.map((style) => {
            const out: DesignSystemTextStyle = { id: style.id, name: style.name, fontFamily: families.get(style.font) ?? style.font };
            for (const key of TEXT_FIELDS) if (style[key] !== undefined) (out as unknown as Record<string, unknown>)[key] = style[key];
            if (style.color) out.color = style.color;
            if (style.usage) out.usage = style.usage;
            return out;
        }),
        fonts: (merged.fonts ?? []).map((f) => ({ ...f })),
        ...(merged.roles && { roles: merged.roles }),
        ...(merged.motion && { motion: merged.motion }),
        ...(merged.avoid?.length && { avoid: merged.avoid }),
        ...(merged.guide && { guide: merged.guide }),
    };
}

const firstString = (...values: unknown[]) => values.find((v): v is string => typeof v === "string" && v.trim() !== "");
/** Entries from a list, or from a map keyed by name. */
const entries = (value: unknown): Array<Record<string, unknown>> => {
    if (Array.isArray(value)) return value.filter(isRecord);
    if (!isRecord(value)) return [];
    return Object.entries(value).map(([key, v]) => (isRecord(v) ? { name: key, ...v } : { name: key, value: v }));
};

/**
 * A theme from a design-system `tokens.json`, read tolerantly: colours under `colors` (or `color`, `palette`), text
 * styles under `typography` (or `text`, `textStyles`), as lists or maps by name; a value as `value`, `hex` or
 * `color`; sizes as numbers or `px`/`em`/`%` strings; a note as `usage` or `description`. What it lacks is guessed:
 * fonts from the text styles' families, roles from conventional ids (`background`, `ink`, `accent`, `body`).
 */
export function fromDesignSystem(tokens: unknown, options: { id?: string; name?: string } = {}): Theme {
    const root = isRecord(tokens) ? (isRecord(tokens.tokens) ? { ...tokens, ...tokens.tokens } : tokens) : {};
    const name = options.name ?? firstString(root.name, root.title) ?? "Imported theme";
    const id = options.id ?? firstString(root.id) ?? minter()(name);

    const modeList: ThemeMode[] = Array.isArray(root.modes)
        ? root.modes.map((m) => (typeof m === "string" ? { id: minter()(m), name: m } : isRecord(m) ? { id: String(m.id ?? minter()(String(m.name))), name: String(m.name ?? m.id) } : null)).filter((m): m is ThemeMode => m !== null)
        : [];

    const mintColor = minter();
    const rawColors = entries(root.colors ?? root.color ?? root.palette);
    const colorIds = new Map<string, string>();
    const colors: ThemeColor[] = rawColors.map((entry) => {
        const label = firstString(entry.name, entry.id) ?? "color";
        const colorId = mintColor(firstString(entry.id) ?? label);
        colorIds.set(label.toLowerCase(), colorId);
        colorIds.set(colorId, colorId);
        return { id: colorId, name: firstString(entry.name) ?? titleOf(colorId), value: "", entry } as ThemeColor & { entry: Record<string, unknown> };
    });
    const toId = (ref: string) => colorIds.get(ref.toLowerCase()) ?? colorIds.get(minter()(ref)) ?? ref;
    const asValue = (raw: unknown): string | undefined => {
        if (typeof raw !== "string") return undefined;
        const target = aliasTarget(raw);
        return target !== undefined ? `{${toId(target)}}` : raw;
    };
    for (const color of colors as Array<ThemeColor & { entry?: Record<string, unknown> }>) {
        const entry = color.entry!;
        delete color.entry;
        const values = isRecord(entry.values) ? entry.values : isRecord(entry.modes) ? entry.modes : undefined;
        const alias = firstString(entry.alias);
        if (values && Object.keys(values).length) {
            for (const mode of Object.keys(values)) if (!modeList.some((m) => m.id === mode)) modeList.push({ id: mode, name: titleOf(mode) });
            color.value = Object.fromEntries(Object.entries(values).map(([mode, v]) => [mode, asValue(v) ?? ""]));
        } else if (alias) {
            color.value = `{${toId(alias)}}`;
        } else {
            color.value = asValue(entry.value ?? entry.hex ?? entry.color ?? entry.$value) ?? "";
        }
        const group = firstString(entry.group, entry.category);
        const usage = firstString(entry.usage, entry.description, entry.notes);
        if (group) color.group = group;
        if (usage) color.usage = usage;
    }

    const fontsIn = entries(root.fonts);
    const fonts: ThemeFont[] = fontsIn.length
        ? fontsIn.map((entry) => {
            const family = firstString(entry.family, entry.fontFamily, entry.name) ?? "Inter";
            const fallback = firstString(entry.fallback);
            const usage = firstString(entry.usage, entry.description);
            const source = entry.source === "bundled" || entry.source === "file" ? entry.source : "google";
            return {
                id: firstString(entry.id) ?? minter()(family),
                family,
                weights: Array.isArray(entry.weights) ? entry.weights.filter((w): w is number => typeof w === "number") : [400],
                ...(entry.italics === true && { italics: true }),
                source,
                ...(source === "file" && typeof entry.file === "string" && { file: entry.file }),
                ...(fallback && { fallback }),
                ...(usage && { usage }),
            } as ThemeFont;
        })
        : [];
    const fontOf = new Map(fonts.map((f) => [f.family.toLowerCase(), f.id]));
    const missing = new Map<string, { weights: Set<number>; italics: boolean }>();

    const mintText = minter();
    const text: ThemeTextStyle[] = entries(root.typography ?? root.text ?? root.textStyles ?? root.type).map((entry) => {
        const label = firstString(entry.name, entry.id) ?? "text";
        const family = firstString(entry.fontFamily, entry.family, entry.font) ?? fonts[0]?.family ?? "Inter";
        const size = numberOf(entry.fontSize ?? entry.size);
        const style: ThemeTextStyle = { id: mintText(firstString(entry.id) ?? label), name: firstString(entry.name) ?? titleOf(label), font: "" };
        if (entry.fontSize === "autofit") style.fontSize = "autofit";
        else if (size !== undefined) style.fontSize = size;
        const weight = numberOf(entry.fontWeight ?? entry.weight);
        if (weight !== undefined) style.fontWeight = weight;
        if (entry.fontStyle === "italic" || entry.fontStyle === "normal") style.fontStyle = entry.fontStyle;
        const spacing = numberOf(entry.letterSpacing ?? entry.tracking, size);
        if (spacing !== undefined) style.letterSpacing = spacing;
        const lead = entry.lineHeight ?? entry.leading;
        const lineHeight = typeof lead === "string" && /px$/i.test(lead.trim()) && size ? numberOf(lead)! / size : numberOf(lead, 1);
        if (lineHeight !== undefined) style.lineHeight = lineHeight;
        if (typeof entry.textAlign === "string") style.textAlign = entry.textAlign as ThemeTextStyle["textAlign"];
        const color = firstString(entry.color, entry.colorId, entry.fill);
        if (color) style.color = colorFor(color, colors, colorIds, style.name);
        const usage = firstString(entry.usage, entry.description);
        if (usage) style.usage = usage;
        const known = fontOf.get(family.toLowerCase());
        if (known) style.font = known;
        else {
            const seen = missing.get(family) ?? { weights: new Set<number>(), italics: false };
            if (weight !== undefined) seen.weights.add(weight);
            if (style.fontStyle === "italic") seen.italics = true;
            missing.set(family, seen);
            style.font = family;
        }
        return style;
    });
    const added = fontsFor(missing).map((f) => ({ ...f, id: slugId(f.family, fonts.map((g) => g.id)) }));
    fonts.push(...added);
    for (const style of text) {
        const font = added.find((f) => f.family === style.font);
        if (font) style.font = font.id;
    }

    const roles = isRecord(root.roles) ? root.roles as Theme["roles"] : guessRoles(colors.map((c) => c.id), text);
    const description = firstString(root.description);
    const guide = firstString(root.guide, root.guidelines);
    return {
        format: THEME_FORMAT,
        id,
        name,
        revision: 1,
        ...(description && { description }),
        ...(modeList.length && { modes: modeList }),
        colors,
        ...(fonts.length && { fonts }),
        text,
        ...(roles && { roles }),
        ...(isRecord(root.motion) && { motion: root.motion as Theme["motion"] }),
        ...(Array.isArray(root.avoid) && { avoid: root.avoid.filter((a): a is string => typeof a === "string") }),
        ...(guide && { guide }),
    };
}

/** The colour id a text style's colour names: an id or a name of `colors`, or a literal (added to `colors` when no colour has it). */
function colorFor(ref: string, colors: ThemeColor[], ids: Map<string, string>, styleName: string): string {
    const known = ids.get(ref.toLowerCase()) ?? ids.get(aliasTarget(ref) ?? "");
    if (known) return known;
    const hex = hexOf(ref);
    if (!hex) return ref;
    const same = colors.find((c) => typeof c.value === "string" && hexOf(c.value) === hex);
    if (same) return same.id;
    const id = slugId(`${styleName} text`, colors.map((c) => c.id));
    colors.push({ id, name: `${styleName} text`, value: ref });
    ids.set(id, id);
    return id;
}
