import { CsvError, parseCsv } from "./csv";

export type ColumnType = "text" | "number" | "boolean";

/** What a component reads of a table: each column's name and type. A name ending in `?` may be missing. */
export type Columns = Readonly<Record<string, ColumnType>>;

type CellOf<T> = T extends "number" ? number : T extends "boolean" ? boolean : string;
type Required<K> = K extends `${string}?` ? never : K;
type Optional<K> = K extends `${infer N}?` ? N : never;

/** One row of a table, typed by its columns. */
export type RowOf<C extends Columns> =
    & { readonly [K in keyof C as Required<K>]: CellOf<C[K]> }
    & { readonly [K in keyof C as Optional<K>]?: CellOf<C[K]> };

/** Which column of the file stands for each one the component asks for, where the names differ. */
export type ColumnNames = Readonly<Record<string, string>>;

/** A file or a value that is not what was asked for. The message says which column, and what was there. */
export class DataShapeError extends Error {
    constructor(message: string, readonly missing: readonly string[] = [], readonly found: readonly string[] = []) {
        super(message);
        this.name = "DataShapeError";
    }
}

const TRUE = new Set(["true", "yes", "1"]);
const FALSE = new Set(["false", "no", "0", ""]);

/** A cell as a number: thousands separators, a currency sign and a percent sign are how people write one. */
function numberOf(cell: unknown): number | null {
    if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
    if (typeof cell !== "string") return null;
    const text = cell.trim();
    if (text === "") return null;
    const plain = Number(text);
    if (Number.isFinite(plain)) return plain;
    const bare = text.replace(/^[-+]?\s*[$€£¥]\s*/, (sign) => (sign.includes("-") ? "-" : "")).replace(/\s*%$/, "");
    return /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(bare) || /^[-+]?\d+(\.\d+)?$/.test(bare) ? Number(bare.replace(/,/g, "")) : null;
}

function cellOf(type: ColumnType, cell: unknown): unknown {
    if (type === "number") return numberOf(cell);
    if (type === "text") return cell == null ? null : String(cell);
    if (typeof cell === "boolean") return cell;
    const text = String(cell ?? "").trim().toLowerCase();
    return TRUE.has(text) ? true : FALSE.has(text) ? false : null;
}

const plainName = (name: string) => name.trim().toLowerCase().replace(/[\s_-]+/g, "");

/** The column of `found` that `asked` means: the one named for it, its own name, else the same letters. */
function columnFor(asked: string, found: readonly string[], names: ColumnNames | undefined): string | null {
    const named = names?.[asked];
    if (named !== undefined) return found.includes(named) ? named : null;
    if (found.includes(asked)) return asked;
    const like = found.filter((name) => plainName(name) === plainName(asked));
    return like.length === 1 ? like[0] : null;
}

/** `rows` with the columns asked for, typed; throws a {@link DataShapeError} on a missing column or a cell of another type. An empty number cell is left out where the column is optional. */
export function readRows<C extends Columns>(rows: readonly Readonly<Record<string, unknown>>[], columns: C, names?: ColumnNames): RowOf<C>[] {
    const found = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const wanted = Object.entries(columns).map(([key, type]) => {
        const optional = key.endsWith("?");
        const name = optional ? key.slice(0, -1) : key;
        return { name, type, optional, from: columnFor(name, found, names) };
    });
    const missing = wanted.filter((column) => !column.optional && column.from === null).map((column) => column.name);
    if (rows.length > 0 && missing.length > 0) {
        throw new DataShapeError(`it has no column for ${missing.map((name) => `"${name}"`).join(", ")}; it has ${found.map((name) => `"${name}"`).join(", ")}`, missing, found);
    }
    return rows.map((row, i) => {
        const out: Record<string, unknown> = {};
        for (const { name, type, optional, from } of wanted) {
            const cell = from === null ? undefined : row[from];
            const blank = cell == null || (typeof cell === "string" && cell.trim() === "");
            if (blank && (optional || type === "text")) {
                if (!optional) out[name] = "";
                continue;
            }
            const value = cellOf(type, cell);
            if (value === null) throw new DataShapeError(`row ${i + 1}, column "${from}": ${blank ? "nothing" : JSON.stringify(cell)} is not a ${type}`, [], found);
            out[name] = value;
        }
        return out as RowOf<C>;
    });
}

/** The rows of a file: a CSV or TSV with a heading row, or JSON holding a list of objects (or of lists, headings first). */
export function tableOf(text: string, name = ""): Record<string, unknown>[] {
    if (/^\s*[[{]/.test(text) && !/\.(csv|tsv)$/i.test(name)) return rowsOf(JSON.parse(text));
    try {
        return parseCsv(text, /\.tsv$/i.test(name) ? "\t" : undefined);
    } catch (error) {
        throw error instanceof CsvError ? new DataShapeError(error.message) : error;
    }
}

export function rowsOf(value: unknown): Record<string, unknown>[] {
    const list = Array.isArray(value) ? value : (value as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(list)) throw new DataShapeError("it is not a list of rows");
    if (list.length > 0 && list.every(Array.isArray)) {
        const [head, ...body] = list as unknown[][];
        return body.map((cells) => Object.fromEntries(head.map((name, i) => [String(name), cells[i]])));
    }
    if (!list.every((row) => typeof row === "object" && row !== null)) throw new DataShapeError("its rows are not objects");
    return list as Record<string, unknown>[];
}
