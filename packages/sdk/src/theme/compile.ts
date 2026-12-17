import type { ThemeTokens, TypographyPreset } from "@motionscript/core/sdk";
import { checkTheme } from "./check";
import { resolveColors } from "./colors";
import { mergeTheme } from "./merge";
import { ThemeError, type Theme } from "./types";

export interface CompileThemeOptions {
    /** The mode to render in; the theme's first mode when left out. */
    mode?: string;
    /** The theme `theme.extends` names. */
    base?: Theme;
}

/**
 * The {@link ThemeTokens} a document renders with: `extends` merged, each colour's value in `mode` with aliases
 * followed, a typography preset per text style (`fontFamily` from its font, `fill` its colour's id, which the
 * engine resolves by name), `typography.default` the style `roles.text` names, and `series-1`…`series-n` the
 * colours of `roles.series`. Notes, motion, assets, rules and the guide stay behind. Throws a {@link ThemeError}
 * listing every error {@link checkTheme} finds, so a broken alias never renders as black.
 */
export function compileTheme(theme: Theme, options: CompileThemeOptions = {}): ThemeTokens {
    const errors = checkTheme(theme, { base: options.base }).filter((issue) => issue.severity === "error");
    const merged = options.base ? mergeTheme(options.base, theme) : theme;
    const modes = (merged.modes ?? []).map((m) => m.id);
    if (options.mode !== undefined && !modes.includes(options.mode)) {
        errors.push({
            severity: "error",
            path: "modes",
            message: modes.length ? `No mode "${options.mode}"; the modes are ${modes.join(", ")}.` : `No mode "${options.mode}"; the theme has no modes.`,
        });
    }
    if (errors.length) throw new ThemeError(String(theme?.id), errors);

    const { values } = resolveColors(merged.colors, options.mode ?? modes[0], modes[0]);
    const colors: Record<string, string> = {};
    for (const color of merged.colors) colors[color.id] = values.get(color.id)!;
    merged.roles?.series?.forEach((id, i) => { colors[`series-${i + 1}`] = colors[id]; });

    const families = new Map((merged.fonts ?? []).map((font) => [font.id, font.family]));
    const typography: Record<string, TypographyPreset> = {};
    for (const style of merged.text) {
        const { id, name: _name, font, color, usage: _usage, ...fields } = style;
        typography[id] = { fontFamily: families.get(font), ...fields, ...(color !== undefined && { fill: color }) };
    }
    const base = merged.roles?.text;
    return {
        colors,
        typography: base === undefined ? typography : { default: { ...typography[base] }, ...typography },
    };
}
