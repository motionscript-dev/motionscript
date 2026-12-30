/**
 * `@motionscript/sdk/theme`: the Theme format. A theme is one JSON file (`<id>.theme.json`) holding a whole
 * look: colours, fonts, text styles, roles, motion, assets, rules and a guide, each entry with a note on
 * its use. {@link compileTheme} turns one into the {@link ThemeTokens} a document renders with; the rest is for
 * the people and tools that write documents in it. The JSON Schema is `@motionscript/sdk/theme/schema.json`.
 */
export type { ThemeTokens, ThemeColorName, ThemeTextName, ThemeStyleName, NodeStyle, FinishDefinition } from "@motionscript/core/sdk";
export { THEME_COLOR_NAMES, THEME_TEXT_NAMES, THEME_STYLE_NAMES, seriesColor, themeColor } from "@motionscript/core/sdk";
export {
    THEME_FORMAT,
    THEME_FONT_SOURCES,
    THEME_ASSET_KINDS,
    THEME_RULE_KINDS,
    ThemeError,
} from "./theme/types";
export type {
    Theme,
    ThemeColor,
    ThemeFont,
    ThemeTextStyle,
    ThemeRoles,
    ThemeFinish,
    ThemeStyle,
    ThemePlate,
    ThemeMotion,
    ThemeAsset,
    ThemeRule,
    ThemeRuleKind,
    ThemeSource,
    ThemeIssue,
} from "./theme/types";
export { compileTheme } from "./theme/compile";
export type { CompileThemeOptions } from "./theme/compile";
export { checkTheme } from "./theme/check";
export { currentTheme } from "./theme/current";
export { mergeTheme } from "./theme/merge";
export { aliasTarget } from "./theme/colors";
export { slugId } from "./theme/slug";
export { describeRule } from "./theme/describe";
export { themeAssetFiles, isAssetUrl } from "./theme/assets";
export type { ThemeAssetFile } from "./theme/assets";
export { paintRef, paintColor, paintsOf, contrastRatio, relativeLuminance, colorDistance, composite } from "./theme/paint";
export type { PaintRef } from "./theme/paint";
export { checkThemeRules } from "./theme/rules";
export type {
    ThemeRulesInput,
    ThemeRulesResult,
    ThemeRuleIssue,
    ThemeRuleNode,
    ThemeRuleFrame,
    ThemeRuleFrameNode,
    ThemeRuleBounds,
} from "./theme/rules";
export { toDesignSystem, fromDesignSystem } from "./theme/design-system";
export type { DesignSystemTokens, DesignSystemColor, DesignSystemTextStyle, DesignSystemFont } from "./theme/design-system";
export { toDtcg, fromDtcg, DTCG_EXTENSION } from "./theme/dtcg";
export type { DtcgTokens } from "./theme/dtcg";
export { toFigmaVariables, fromFigmaVariables } from "./theme/figma";
export type { FigmaVariables, FigmaVariable, FigmaCollection, FigmaColor, FigmaAlias, FigmaValue } from "./theme/figma";
export { themeSheet, googleFontsUrl } from "./theme/sheet";
export { toFrameMd } from "./theme/frame-md";
export { detectThemeFormat } from "./theme/detect";
export type { ThemeInterchangeFormat } from "./theme/detect";
