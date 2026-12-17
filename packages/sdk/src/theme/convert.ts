import { colorOps } from "@motionscript/core/sdk";
import { aliasTarget } from "./colors";
import { mergeTheme } from "./merge";
import { slugId } from "./slug";
import type { Theme, ThemeColorValue, ThemeFont, ThemeTextStyle } from "./types";

/** Shared by the interchange converters: not public. */

export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** `value` (any CSS colour) as `#rrggbb`, `#rrggbbaa` below full alpha; `undefined` when it is not a colour. */
export function hexOf(value: string): string | undefined {
    const parsed = colorOps.literal(value);
    return parsed ? colorOps.hex(parsed) : undefined;
}

/** `[r, g, b, a]` (0–1) of a colour string; `undefined` when it is not one. */
export function rgbaOf(value: string): [number, number, number, number] | undefined {
    const parsed = colorOps.literal(value);
    return parsed ? [parsed[0], parsed[1], parsed[2], parsed[3]] : undefined;
}

/** A number from `48`, `"48"`, `"48px"`, `{ value: 48, unit: "px" }`; ems and rems are multiplied by `em` when given. */
export function numberOf(value: unknown, em?: number): number | undefined {
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (isRecord(value) && typeof value.value === "number") return numberOf(`${value.value}${typeof value.unit === "string" ? value.unit : ""}`, em);
    if (typeof value !== "string") return undefined;
    const m = /^\s*(-?\d*\.?\d+(?:e[-+]?\d+)?)\s*(px|pt|em|rem|%)?\s*$/i.exec(value);
    if (!m) return undefined;
    const n = Number(m[1]);
    const unit = m[2]?.toLowerCase();
    if (unit === "em" || unit === "rem") return em === undefined ? undefined : n * em;
    if (unit === "%") return n / 100;
    return n;
}

/** `coral-500` → `Coral 500`. */
export function titleOf(id: string): string {
    return id.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || id;
}

/** Ids as they are minted on import: a slug of `name`, never one already `taken` (which it joins). */
export function minter(): (name: string) => string {
    const taken = new Set<string>();
    return (name: string) => {
        const id = slugId(name, taken);
        taken.add(id);
        return id;
    };
}

/** `theme` with its base merged in, as an export writes it whole. */
export function flatten(theme: Theme, base?: Theme): Theme {
    return base ? mergeTheme(base, theme) : theme;
}

/** A colour's value in `mode` (the first mode's when it has none for it), as written: a colour or an alias. */
export function valueIn(value: ThemeColorValue, mode: string | undefined, first: string | undefined): string | undefined {
    if (typeof value === "string") return value;
    return (mode !== undefined ? value[mode] : undefined) ?? (first !== undefined ? value[first] : undefined);
}

export { aliasTarget };

/** The {@link ThemeTextStyle} fields that are not identity, font or colour. */
export const TEXT_FIELDS = ["fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textAlign"] as const;

/** A font per family in `families`, for a format that names families only: ids are slugs of the family. */
export function fontsFor(families: Map<string, { weights: Set<number>; italics: boolean }>): ThemeFont[] {
    const mint = minter();
    return [...families].map(([family, { weights, italics }]) => ({
        id: mint(family),
        family,
        weights: weights.size ? [...weights].sort((a, b) => a - b) : [400],
        ...(italics && { italics: true }),
        source: "google" as const,
    }));
}

/** Roles guessed from the conventional ids, for a format that has none. */
export function guessRoles(colorIds: readonly string[], text: readonly ThemeTextStyle[]): Theme["roles"] {
    const pick = (...ids: string[]) => ids.find((id) => colorIds.includes(id));
    const roles: NonNullable<Theme["roles"]> = {};
    const background = pick("background", "paper", "bg", "canvas");
    const foreground = pick("ink", "foreground", "text", "fg");
    const accent = pick("accent");
    const body = text.find((t) => t.id === "body") ?? text[0];
    if (background) roles.background = background;
    if (foreground) roles.foreground = foreground;
    if (accent) roles.accent = accent;
    if (body) roles.text = body.id;
    return Object.keys(roles).length ? roles : undefined;
}
