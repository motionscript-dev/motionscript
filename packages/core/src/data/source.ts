import { readRows, rowsOf, tableOf, type ColumnNames, type Columns, type RowOf } from "./columns";

declare const brand: unique symbol;

/** How a source's file becomes its value; `id` tells two apart where the file is the same. */
export interface Reader {
    readonly id: string;
    read(file: Held): unknown;
}

/** What there is to read: a file's text (its name for what the ending says), or a value already in hand. */
export type Held = { readonly text: string; readonly name: string } | { readonly value: unknown };

/**
 * Where data is. A document holds the plain form: `{ file: "sales.csv" }`, `{ values: [...] }` or
 * `{ collection: "geography/regions", id: "countries/FR" }`, each with the `columns` that stand for the ones asked for.
 */
export interface DataSource<out T = unknown> {
    readonly [brand]?: T;
    readonly file?: string;
    readonly values?: unknown;
    readonly collection?: string;
    readonly id?: string;
    readonly columns?: ColumnNames;
    /** Read when the item is not there. */
    readonly or?: string;
    /** `null` when the item is not there, where any other is an error. */
    readonly optional?: boolean;
    /** @internal */
    readonly _reader?: Reader;
}

/** One thing a collection holds, as a picker and Claude list it. */
export interface DataItem {
    readonly id: string;
    readonly name: string;
    /** What a setting holds for it, when that is not the id (`FR` for `countries/FR`). */
    readonly value?: string;
    readonly group?: string;
    /** Other names to find it by. */
    readonly aliases?: readonly string[];
}

export interface CollectionSpec<T> {
    /** `<kit>/<name>`: what a document and an app's `data` option name it by. */
    readonly key: string;
    /** Fixed text with one `{id}` in it. Put a version in the path: a published file is never replaced. */
    readonly url: string;
    /** The item that lists the others. */
    readonly index?: string;
    /** The index as a list; one that is already a list of `{ id, name }` needs none. */
    readonly list?: (index: any) => readonly DataItem[];
    /** Who the data is from, shown wherever it is used. */
    readonly credit?: string;
    /** The file as a component reads it: parsed when it is JSON, its text otherwise. */
    readonly read?: (file: any, id: string) => T;
}

const KEY = /^[a-z0-9-]+\/[A-Za-z0-9-]+$/;
/** Nothing but a name can go in an address: no query, no host, no way to say something of the scene. */
const ID = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

/** A set of files on a server that a kit describes once and any of its components read from. */
export class DataCollection<T = unknown> {
    readonly key: string;
    readonly credit: string | undefined;

    constructor(readonly spec: CollectionSpec<T>) {
        if (!KEY.test(spec.key)) throw new TypeError(`A collection's key is "<kit>/<name>"; got "${spec.key}".`);
        if (spec.url.split("{id}").length !== 2 || /[{}]/.test(spec.url.replace("{id}", ""))) {
            throw new TypeError(`${spec.key}: the url needs one "{id}" and nothing else in braces; got "${spec.url}".`);
        }
        this.key = spec.key;
        this.credit = spec.credit;
    }

    item(id: string, options: { readonly optional: true; readonly or?: string }): DataSource<T | null>;
    item(id: string, options?: { readonly or?: string }): DataSource<T>;
    item(id: string, options?: { readonly optional?: boolean; readonly or?: string }): DataSource<T | null> {
        return { collection: this.key, id, ...options };
    }
}

export function validItemId(id: string): boolean {
    return ID.test(id);
}

const collections = new Map<string, DataCollection<any>>();

/** The collection a document names, once a component that uses it is loaded. */
export function collectionOf(key: string): DataCollection<any> | undefined {
    return collections.get(key);
}

const JSON_READER: Reader = { id: "json", read: (held) => ("text" in held ? JSON.parse(held.text) : held.value) };
const TEXT_READER: Reader = { id: "text", read: (held) => ("text" in held ? held.text : String(held.value)) };

/** Data for a component, ready before its frame is drawn. A component never fetches: it names what it needs. */
export const Data = {
    /** A JSON file (`import plates from "./assets/plates.json"` hands over its content, which is taken as it is). */
    json<T = any>(file: string | object): DataSource<T> {
        return typeof file === "string" ? { file, _reader: JSON_READER } : { values: file };
    },
    text(file: string): DataSource<string> {
        return { file, _reader: TEXT_READER };
    },
    /** A CSV or TSV file's rows, with the columns named here. */
    csv<const C extends Columns>(file: string | readonly object[], columns: C, names?: ColumnNames): DataSource<RowOf<C>[]> {
        const source = typeof file === "string" ? { file } : { values: file };
        return { ...source, ...(names && { columns: names }), _reader: rowsReader(columns, names) };
    },
    /** A file of the project, for a `Types.data` setting. `columns` says which column stands for one asked for. */
    file: (file: string, columns?: ColumnNames): DataSource<any> => ({ file, ...(columns && { columns }) }),
    /** Values written in the scene, for a `Types.data` setting. */
    values: (values: readonly object[]): DataSource<any> => ({ values }),
    collection<T = any>(spec: CollectionSpec<T>): DataCollection<T> {
        const made = new DataCollection(spec);
        collections.set(made.key, made);
        return made;
    },
};

const readers = new WeakMap<Columns, Map<string, Reader>>();

/** The reader of a table with these columns, one per declaration so a component naming it every frame costs nothing. */
export function rowsReader(columns: Columns, names?: ColumnNames): Reader {
    let made = readers.get(columns);
    if (!made) readers.set(columns, (made = new Map()));
    const id = `rows:${JSON.stringify([columns, names ?? null])}`;
    let reader = made.get(id);
    if (!reader) {
        reader = {
            id,
            read: (file) => readRows("text" in file ? tableOf(file.text, file.name) : rowsOf(file.value), columns, names),
        };
        made.set(id, reader);
    }
    return reader;
}
