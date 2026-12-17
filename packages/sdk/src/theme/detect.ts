import { isRecord } from "./convert";

/** The formats {@link detectThemeFormat} tells apart. */
export type ThemeInterchangeFormat = "theme" | "dtcg" | "figma" | "design-system";

/**
 * Which format a parsed JSON file is in: a Theme (`format` and `colors` as a list), Figma variables (`variables` with
 * `valuesByMode`, bare or under `meta`), DTCG tokens (a `$value` somewhere in its groups), or a design-system
 * `tokens.json` (lists or maps of colours and type). `undefined` when it is none of them.
 */
export function detectThemeFormat(json: unknown): ThemeInterchangeFormat | undefined {
    if (!isRecord(json)) return undefined;
    if (typeof json.format === "number" && Array.isArray(json.colors) && Array.isArray(json.text)) return "theme";
    const figma = isRecord(json.meta) ? json.meta : json;
    const variables = figma.variables;
    const values = Array.isArray(variables) ? variables : isRecord(variables) ? Object.values(variables) : [];
    if (values.some((v) => isRecord(v) && isRecord(v.valuesByMode))) return "figma";
    if (hasDtcgToken(json, 0)) return "dtcg";
    const root = isRecord(json.tokens) ? json.tokens : json;
    if (["colors", "color", "palette", "typography", "textStyles"].some((key) => key in root)) return "design-system";
    return undefined;
}

function hasDtcgToken(group: Record<string, unknown>, depth: number): boolean {
    if (depth > 8) return false;
    return Object.entries(group).some(([key, value]) => !key.startsWith("$") && isRecord(value) && ("$value" in value || hasDtcgToken(value, depth + 1)));
}
