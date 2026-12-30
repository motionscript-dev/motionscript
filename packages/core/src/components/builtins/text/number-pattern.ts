import { patternFor } from "./number-format";

/** The digits of a figure. */
export interface NumberDigits {
    /** Decimals, always exactly this many, so a counting figure doesn't flicker digits across a whole number. Default 0, at most 10. */
    fractionDigits?: number;
    /** Digits in threes: `1,000` rather than `1000`. Default `true`. */
    grouped?: boolean;
}

export interface PlainFormat extends NumberDigits {
    type: "number";
}

export interface CurrencyFormat extends NumberDigits {
    type: "currency";
    /** Written before the figure. Default `"$"`. */
    symbol?: string;
}

/** Times 100, with a `%`: 0.42 is `42%`. For what is in per cent already, `Format.pattern("0'%'")`. */
export interface PercentFormat extends NumberDigits {
    type: "percent";
}

export interface PatternFormat {
    type: "pattern";
    /** In the grammar `formatNumber` takes: `#,##0.00`, `0.0%`, `#,##0 kg`. */
    pattern: string;
}

/** How a number node writes its figure, which {@link Format} builds. */
export type NumberFormat = PlainFormat | CurrencyFormat | PercentFormat | PatternFormat;

/** Builds a {@link NumberFormat}: `Format.currency({ symbol: "€", fractionDigits: 2 })`. */
export const Format = {
    number: (o?: Omit<PlainFormat, "type">): PlainFormat => ({ type: "number", ...o }),
    currency: (o?: Omit<CurrencyFormat, "type">): CurrencyFormat => ({ type: "currency", ...o }),
    percent: (o?: Omit<PercentFormat, "type">): PercentFormat => ({ type: "percent", ...o }),
    /** Written out: `Format.pattern("#,##0 kg")`. */
    pattern: (pattern: string): PatternFormat => ({ type: "pattern", pattern }),
} as const;

/** The kinds of {@link NumberFormat}, in the order a host offers them. */
export const NUMBER_NODE_FORMATS = ["number", "currency", "percent", "pattern"] as const satisfies readonly NumberFormat["type"][];

/** The most decimals a figure carries. */
export const MAX_FRACTION_DIGITS = 10;

const told = new Set<string>();

/** `value` as a format: digits alone, with a warning, for what is none. */
export function numberFormatOf(value: unknown): NumberFormat {
    if (value === undefined || value === null) return { type: "number" };
    const type = (value as { type?: unknown }).type;
    if ((NUMBER_NODE_FORMATS as readonly unknown[]).includes(type)) return value as NumberFormat;
    const said = JSON.stringify(value);
    if (!told.has(said)) {
        told.add(said);
        console.warn(`[number] ${said} is no number format, so the figure is written plainly: use one of ${NUMBER_NODE_FORMATS.map((kind) => `\`Format.${kind}\``).join(", ")}, in a document \`{ type: "currency" }\`.`);
    }
    return { type: "number" };
}

/** The pattern `format` stands for, so a number node and an axis with the same one round alike. */
export function numberNodePattern(format: NumberFormat): string {
    if (format.type === "pattern") return patternFor("custom", format.pattern);
    const digits = Math.min(MAX_FRACTION_DIGITS, Math.max(0, Math.round(format.fractionDigits ?? 0)));
    const body = `${format.grouped === false ? "0" : "#,##0"}${digits > 0 ? `.${"0".repeat(digits)}` : ""}`;
    if (format.type === "currency") return `${quoted(format.symbol ?? "$")}${body}`;
    // Bare, the sign scales by 100 as well as printing.
    return format.type === "percent" ? `${body}%` : body;
}

/** `symbol` as it is, though it holds a `#`, `0` or `%`; the grammar has no way to write a quote. */
function quoted(symbol: string): string {
    const literal = symbol.replaceAll("'", "");
    return literal === "" ? "" : `'${literal}'`;
}
