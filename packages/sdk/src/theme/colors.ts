import { colorOps } from "@motionscript/core/sdk";
import type { ThemeColor, ThemeColorValue, ThemeIssue } from "./types";

const ALIAS = /^\{([^{}]+)\}$/;

/** The colour id an alias value (`"{coral-500}"`) names, else `undefined`. */
export function aliasTarget(value: string): string | undefined {
    return ALIAS.exec(value.trim())?.[1].trim();
}

/**
 * Every colour's value in `mode` (else `fallbackMode`, the theme's first), aliases followed to a colour string.
 * A colour that cannot be resolved is left out and reported, at its own entry: a missing mode, an alias to no
 * colour or round a cycle, or a string that is not a colour.
 */
export function resolveColors(
    colors: readonly ThemeColor[],
    mode: string | undefined,
    fallbackMode: string | undefined,
): { values: Map<string, string>; issues: ThemeIssue[] } {
    const index = new Map<string, number>();
    colors.forEach((color, i) => { if (!index.has(color.id)) index.set(color.id, i); });
    const values = new Map<string, string>();
    const failed = new Set<string>();
    const issues: ThemeIssue[] = [];
    const where = mode ? ` in the mode "${mode}"` : "";

    const pick = (value: ThemeColorValue): string | undefined => {
        if (typeof value === "string") return value;
        if (value === null || typeof value !== "object") return undefined;
        return (mode !== undefined ? value[mode] : undefined) ?? (fallbackMode !== undefined ? value[fallbackMode] : undefined);
    };

    const resolve = (id: string, chain: string[]): string | undefined => {
        if (values.has(id)) return values.get(id);
        if (failed.has(id)) return undefined;
        const i = index.get(id)!;
        const path = `colors[${i}].value`;
        const fail = (message: string) => {
            failed.add(id);
            issues.push({ severity: "error", path, message });
            return undefined;
        };
        const raw = pick(colors[i].value);
        if (typeof raw !== "string") return fail(`"${id}" has no value${where}.`);
        const target = aliasTarget(raw);
        if (target === undefined) {
            if (!colorOps.literal(raw)) return fail(`"${raw}" is not a colour (a CSS name, hex, rgb(), hsl(), oklch()…, or "{other-id}").`);
            values.set(id, raw);
            return raw;
        }
        if (target === id || chain.includes(target)) return fail(`"${id}" aliases round a cycle: ${[...chain, id, target].join(" → ")}.`);
        if (!index.has(target)) return fail(`"${id}" aliases "{${target}}", which is no colour of this theme.`);
        const resolved = resolve(target, [...chain, id]);
        if (resolved === undefined) {
            // The target reports its own problem; this one only says why it has no value.
            failed.add(id);
            if (!issues.some((issue) => issue.path === path)) issues.push({ severity: "error", path, message: `"${id}" aliases "{${target}}", which has no value${where}.` });
            return undefined;
        }
        values.set(id, resolved);
        return resolved;
    };

    for (const id of index.keys()) resolve(id, []);
    return { values, issues };
}
