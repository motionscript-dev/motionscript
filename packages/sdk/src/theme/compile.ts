import type { ThemeTokens, TypographyPreset } from "@motionscript/core/sdk";
import { checkTheme } from "./check";
import { resolveColors } from "./colors";
import { currentTheme } from "./current";
import { mergeTheme } from "./merge";
import { ThemeError, type Theme } from "./types";

export interface CompileThemeOptions {
    /** The theme `theme.extends` names. */
    base?: Theme;
}

/**
 * The {@link ThemeTokens} a document renders with: `extends` merged, each colour's aliases
 * followed, a typography preset per text style (`fontFamily` from its font, `fill` its colour's id, which the
 * engine resolves by name), its finishes and node styles, `typography.default` the style `roles.text` names, and `series-1`…`series-n` the
 * colours of `roles.series`. Notes, motion, plates, assets, rules and the guide stay behind. Throws a {@link ThemeError}
 * listing every error {@link checkTheme} finds, so a broken alias never renders as black.
 */
export function compileTheme(given: Theme, options: CompileThemeOptions = {}): ThemeTokens {
    const theme = currentTheme(given), base = options.base && currentTheme(options.base);
    const errors = checkTheme(theme, { base }).filter((issue) => issue.severity === "error");
    const merged = base ? mergeTheme(base, theme) : theme;
    if (errors.length) throw new ThemeError(String(theme?.id), errors);

    const { values } = resolveColors(merged.colors);
    const colors: Record<string, string> = {};
    for (const color of merged.colors) colors[color.id] = values.get(color.id)!;
    merged.roles?.series?.forEach((id, i) => { colors[`series-${i + 1}`] = colors[id]; });

    const families = new Map((merged.fonts ?? []).map((font) => [font.id, font.family]));
    const typography: Record<string, TypographyPreset> = {};
    for (const style of merged.text) {
        const { id, name: _name, font, color, usage: _usage, ...fields } = style;
        typography[id] = { fontFamily: families.get(font), ...fields, ...(color !== undefined && { fill: color }) };
    }
    const usual = merged.roles?.text;
    const finishes = Object.fromEntries((merged.finishes ?? []).map(({ id, name: _name, usage: _usage, ...finish }) => [id, finish]));
    const styles = Object.fromEntries((merged.styles ?? []).map(({ id, props, types }) => [id, { props, ...(types && { types }) }]));
    return {
        colors,
        ...(merged.finishes?.length && { finishes }),
        ...(merged.styles?.length && { styles }),
        typography: usual === undefined ? typography : { default: { ...typography[usual] }, ...typography },
    };
}
