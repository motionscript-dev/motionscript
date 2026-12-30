import type { ThemeRule, ThemeRuleKind } from "./types";

const RULE_TEXT: { [K in ThemeRuleKind]: (rule: Extract<ThemeRule, { kind: K }>) => string } = {
    maxPerFrame: (r) => `At most ${r.max} visible ${r.max === 1 ? "node paints" : "nodes paint"} with \`${r.color}\` in any frame.`,
    onlyFonts: () => "Every text is set in one of the theme's fonts.",
    noRawColors: (r) => `Every paint names a theme colour, never a literal${r.tolerance !== undefined ? ` (a literal within ${r.tolerance} of one is reported with it as the fix)` : ""}.`,
    contrast: (r) => `Text in ${r.text.map((t) => `\`${t}\``).join(", ")} reaches a contrast of ${r.min}:1 against its ground.`,
    safeArea: (r) => `Text and the accent stay ${Math.round(r.inset * 100)}% of the frame inside its edges.`,
    textLength: (r) => `A \`${r.style}\` text has at most ${r.maxWords} words.`,
    namedStyles: () => "Every shape, stage and solid takes a theme style by `variant` (`null` when it is meant to have no style), and leaves its corners, line weights, shadows, finish, lights and materials to it.",
};

/** A rule as one sentence (Markdown, ids in backticks); `undefined` for a kind this format does not know. */
export function describeRule(rule: ThemeRule): string | undefined {
    const text = RULE_TEXT[rule?.kind] as ((r: ThemeRule) => string) | undefined;
    return text?.(rule);
}
