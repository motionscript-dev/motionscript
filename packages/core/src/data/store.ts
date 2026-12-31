import type { AssetCatalog } from "@/assets/catalog";
import type { LoaderFn } from "@/assets/record";
import type { StorageAdapter } from "@/platform/storage-adapter";
import type { Columns } from "./columns";
import { collectionOf, rowsReader, validItemId, type DataCollection, type DataItem, type DataSource, type Reader } from "./source";

/** A file as an app hands it over: its text, its bytes, or its JSON; `null` when it has none by that name. */
export type DataFile = string | ArrayBuffer | Uint8Array | object | null | undefined;

/** Where an app has a collection: an address with one `{id}` in it, or a function that brings the file. */
export type DataAnswer = string | ((id: string) => Promise<DataFile> | DataFile);

/**
 * By collection: its answers, asked in order. The last word is the collection's own address, unless one here is an
 * address or the list ends with `null`: then nobody else is asked. `"*"` is asked for what no other answer has, with the collection before the id (`geography/regions/countries/FR`).
 */
export type DataAnswers = Readonly<Record<string, DataAnswer | readonly (DataAnswer | null)[]>>;

/** Data a frame draws from that is not there. */
export class DataNotLoadedError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "DataNotLoadedError";
    }
}

export type DataEntry =
    | { readonly status: "ready"; readonly value: unknown }
    | { readonly status: "failed"; readonly error: Error };

const MISSING = Symbol("missing");

async function fetched(url: string): Promise<ArrayBuffer | typeof MISSING> {
    const response = await fetch(url);
    // Some object stores answer a missing key with 400, not 404.
    if (response.status === 404 || response.status === 400) return MISSING;
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.arrayBuffer();
}

function contentOf(file: NonNullable<DataFile>): unknown {
    const text = typeof file === "string" ? file
        : file instanceof ArrayBuffer || ArrayBuffer.isView(file) ? new TextDecoder().decode(file as ArrayBuffer) : null;
    if (text === null) return file;
    return /^[\s\uFEFF]*[[{]/.test(text) ? JSON.parse(text.replace(/^\uFEFF/, "")) : text;
}

/** Items read from a collection's own address, shared by every engine on the page: a published file never changes. */
const published = new WeakMap<DataCollection, Map<string, Promise<unknown>>>();

/** An engine's data: where its collections come from, and what has been read. */
export class EngineData {
    private readonly answers = new Map<string, readonly (DataAnswer | null)[]>();
    private readonly own = new Map<string, Promise<unknown>>();
    private readonly said = new Set<string>();

    constructor(answers: DataAnswers = {}) {
        for (const [key, answer] of Object.entries(answers)) this.answers.set(key, Array.isArray(answer) ? answer : [answer as DataAnswer]);
    }

    /** Who the data drawn so far is from: what a video that uses it has to say. */
    get credits(): readonly string[] {
        return [...this.said];
    }

    /** What a collection holds, for a picker; empty for one that keeps no list. */
    async items(key: string): Promise<readonly DataItem[]> {
        const collection = this.collection(key);
        const { index, list } = collection.spec;
        if (index === undefined) return [];
        const file = await this.file(collection, index);
        if (file === MISSING) return [];
        return list ? list(file) : (file as readonly DataItem[]);
    }

    /** One item, as a component reads it; `null` when there is none. */
    async read<T = unknown>(key: string, id: string): Promise<T | null> {
        const value = await this.item(this.collection(key), id);
        return value === MISSING ? null : (value as T);
    }

    /** Lets go of an item the app has replaced: the next scene that opens reads it again. One already open keeps what it draws. */
    forget(key: string, id: string): void {
        this.own.delete(`${key}|${id}`);
    }

    /** @internal */
    async load(source: DataSource): Promise<unknown> {
        const collection = this.collection(source.collection!);
        let value = await this.item(collection, source.id!);
        if (value === MISSING && source.or !== undefined) value = await this.item(collection, source.or);
        if (value === MISSING) {
            if (source.optional) return null;
            throw new DataNotLoadedError(`"${source.id}" is not in ${collection.key}`);
        }
        if (collection.credit) this.said.add(collection.credit);
        return value;
    }

    private collection(key: string): DataCollection {
        const found = collectionOf(key);
        if (!found) throw new DataNotLoadedError(`no component here brings the data "${key}"`);
        return found;
    }

    private item(collection: DataCollection, id: string): Promise<unknown> {
        const answered = this.answers.has(collection.key) || this.answers.has("*");
        let held = answered ? this.own : published.get(collection);
        if (!held) published.set(collection, (held = new Map()));
        const name = answered ? `${collection.key}|${id}` : id;
        let job = held.get(name);
        if (!job) {
            const items = held;
            job = this.file(collection, id).then((file) => (file === MISSING ? MISSING : collection.spec.read ? collection.spec.read(file, id) : file));
            items.set(name, job);
            // One that failed is asked for again; one that is not there is remembered only where nothing can add it.
            const gone = () => { if (items.get(name) === job) items.delete(name); };
            job.then((value) => { if (value === MISSING && answered) gone(); }, gone);
        }
        return job;
    }

    private async file(collection: DataCollection, id: string): Promise<unknown> {
        if (!validItemId(id)) throw new DataNotLoadedError(`"${id}" is not the name of an item of ${collection.key}`);
        const own = this.answers.get(collection.key) ?? [];
        const others = (this.answers.get("*") ?? []).map((answer) =>
            typeof answer !== "function" ? answer?.replace("{id}", `${collection.key}/{id}`) ?? null : () => answer(`${collection.key}/${id}`));
        const asked: DataAnswer[] = [];
        for (const answer of [...own, ...others, collection.spec.url]) {
            if (answer === null) break;
            asked.push(answer);
            if (typeof answer === "string") break;
        }
        let failure: unknown;
        for (const answer of asked) {
            try {
                const file = typeof answer === "string" ? await fetched(answer.replace("{id}", id)) : await answer(id);
                if (file !== MISSING && file != null) return contentOf(file as NonNullable<DataFile>);
            } catch (error) {
                failure ??= error;
            }
        }
        if (failure) throw failure;
        return MISSING;
    }
}

interface Request {
    readonly key: string;
    readonly source: DataSource;
    readonly reader?: Reader;
}

const valueReads = new WeakMap<object, Map<string, DataEntry>>();

/** One session's data: a source as its key, its loader and, once that has run, its value. */
export class DataStore {
    private readonly entries = new Map<string, DataEntry>();
    private readonly loaders = new Map<string, LoaderFn>();

    constructor(private readonly catalog: AssetCatalog, private readonly engine: EngineData) { }

    /** The value now, `undefined` until it is loaded. Values written in the scene are always there. */
    entry(source: DataSource, columns?: Columns): DataEntry | undefined {
        const { key, reader } = this.request(source, columns);
        if (source.values === undefined) return this.entries.get(key);
        if (!reader || typeof source.values !== "object" || source.values === null) return { status: "ready", value: source.values };
        let reads = valueReads.get(source.values);
        if (!reads) valueReads.set(source.values, (reads = new Map()));
        let entry = reads.get(reader.id);
        if (!entry) reads.set(reader.id, (entry = this.reading("the values", () => reader.read({ value: source.values }))));
        return entry;
    }

    /** What an asset scope declares for a source: one key and one function, whoever asks. */
    loader(source: DataSource, columns?: Columns): { readonly key: string; readonly load: LoaderFn } {
        const request = this.request(source, columns);
        let load = this.loaders.get(request.key);
        if (!load) {
            load = async (storage, report) => {
                const held = this.entries.get(request.key);
                const entry = held?.status === "ready" ? held : await this.run(request, storage);
                this.entries.set(request.key, entry);
                if (entry.status === "ready") return;
                // A finished video never lacks its data without a word; a preview goes on and says so.
                if (!storage || !report || storage.getDecodePolicy() === "exact") throw entry.error;
                report({ message: entry.error.message, feature: request.key, lacks: "object" });
            };
            this.loaders.set(request.key, load);
        }
        return { key: request.key, load };
    }

    private request(source: DataSource, columns: Columns | undefined): Request {
        const reader = source._reader ?? (columns && rowsReader(columns, source.columns));
        const read = reader ? `|${reader.id}` : "";
        if (source.values !== undefined) return { key: `data:values${read}`, source, reader };
        if (source.collection !== undefined) {
            return { key: `data:${source.collection}/${source.id}${source.or ? `|or ${source.or}` : ""}${source.optional ? "|optional" : ""}${read}`, source, reader };
        }
        return { key: `data:file/${source.file}@${this.address(source.file ?? "")}${read}`, source, reader };
    }

    /** Where a file is now, so one replaced under its name is read again. */
    private address(file: string): string {
        try {
            const meta = this.catalog.getFileMeta?.(file);
            return meta ? `${meta.src}#${meta.sizeBytes ?? ""}` : "";
        } catch {
            return "";
        }
    }

    private async run({ source, reader }: Request, storage: StorageAdapter | undefined): Promise<DataEntry> {
        const name = source.collection !== undefined ? `${source.collection}, "${source.id}"` : `"${source.file}"`;
        try {
            if (source.collection !== undefined) {
                const value = await this.engine.load(source);
                return this.reading(name, () => (reader ? reader.read({ value }) : value));
            }
            if (!storage) throw new DataNotLoadedError("there is nowhere to read it from");
            const text = new TextDecoder().decode(await storage.loadFile(source.file!));
            return this.reading(name, () => (reader ?? AS_IT_IS).read({ text, name: source.file! }));
        } catch (cause) {
            const why = cause instanceof DataNotLoadedError ? cause.message : `${name}: ${(cause as Error).message}`;
            return { status: "failed", error: new DataNotLoadedError(`Data could not be loaded: ${why}`, { cause }) };
        }
    }

    private reading(name: string, read: () => unknown): DataEntry {
        try {
            return { status: "ready", value: read() };
        } catch (cause) {
            return { status: "failed", error: new DataNotLoadedError(`Data could not be read from ${name}: ${(cause as Error).message}`, { cause }) };
        }
    }
}

const AS_IT_IS: Reader = { id: "", read: (held) => ("text" in held ? contentOf(held.text) : held.value) };

const stores = new WeakMap<AssetCatalog, DataStore>();
const NO_ANSWERS = new EngineData();

/** The data of the session `catalog` belongs to: a node knows its catalog and nothing else of its engine. */
export function dataStoreOf(catalog: AssetCatalog): DataStore {
    let store = stores.get(catalog);
    if (!store) stores.set(catalog, (store = new DataStore(catalog, catalog.data ?? NO_ANSWERS)));
    return store;
}
