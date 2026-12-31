import type { AssetScope } from "@/assets/scope";
import type { AssetCatalog } from "@/assets/catalog";
import type { Node } from "@/components/trees/node/node";
import type { TweenFn } from "@/props/host";
import type { Columns } from "./columns";
import type { DataSource } from "./source";
import { dataStoreOf } from "./store";

/** What a component's `data` names: each a source, or a list of them. */
export type DataNeeds = { readonly [name: string]: DataSource<any> | readonly DataSource<any>[] };

/** The values of those needs, as `render` reads them off `ctx.data`. */
export type DataValues<D> = { readonly [N in keyof D]: ValueOf<D[N]> };
type ValueOf<S> = S extends readonly (infer E)[] ? readonly ValueOf<E>[] : S extends DataSource<infer T> ? T : never;

type NeedsOf = DataNeeds | ((state: never) => DataNeeds);

function needsOf(spec: NeedsOf, state: object): DataNeeds {
    return typeof spec === "function" ? spec(state as never) : spec;
}

const isList = (need: DataNeeds[string]): need is readonly DataSource[] => Array.isArray(need);

export function declareNeeds(spec: NeedsOf, state: object, assets: AssetScope): void {
    for (const need of Object.values(needsOf(spec, state))) for (const source of isList(need) ? need : [need]) declareSource(source, assets, "render");
}

export function declareSource(source: DataSource, assets: AssetScope, gate: "layout" | "render", columns?: Columns): void {
    if (source.values !== undefined) return;
    const { key, load } = dataStoreOf(assets.catalog).loader(source, columns);
    assets.loader(key, load, { gate });
}

/** `spec`'s values now, or `null` while one is not there: the same object for as long as nothing in it changed. */
export function needsNow(spec: NeedsOf, state: object, catalog: AssetCatalog, last: Record<string, unknown> | null): Record<string, unknown> | null {
    const store = dataStoreOf(catalog);
    const needs = needsOf(spec, state);
    const out: Record<string, unknown> = {};
    let same = last !== null && Object.keys(last).length === Object.keys(needs).length;
    for (const [name, need] of Object.entries(needs)) {
        const values: unknown[] = [];
        for (const source of isList(need) ? need : [need]) {
            const entry = store.entry(source);
            if (entry?.status !== "ready") {
                if (entry?.status === "failed" && source.values !== undefined) throw entry.error;
                return null;
            }
            values.push(entry.value);
        }
        const before = last?.[name];
        const value = !isList(need) ? values[0] : Array.isArray(before) && before.length === values.length && before.every((each, i) => each === values[i]) ? before : values;
        if (value !== before) same = false;
        out[name] = value;
    }
    return same ? last : out;
}

type Row = Readonly<Record<string, unknown>>;

/** Between two sources: what a tween of a data setting holds, worked out where the rows are. */
interface Between {
    readonly between: readonly [Stored, Stored, number];
}
type Stored = DataSource | Between;

const isBetween = (value: Stored): value is Between => "between" in value;
export const NO_DATA: DataSource = Object.freeze({ values: Object.freeze([]) });

/** A setting's value as stored: a bare list of rows is values written in the scene. */
export function resolveDataSource(value: unknown): Stored {
    if (value === null || value === undefined) return NO_DATA;
    if (Array.isArray(value)) return { values: value };
    if (typeof value !== "object" || !["file", "values", "collection", "between"].some((key) => key in value)) {
        throw new TypeError(`Data is a file (\`{ file: "sales.csv" }\`), values (\`{ values: [...] }\`) or an item of a collection; got ${JSON.stringify(value)}.`);
    }
    return value as Stored;
}

export const tweenData: TweenFn<Stored> = (from, to, t) => (t <= 0 ? from : t >= 1 ? to : { between: [from, to, t] });

export function declareData(value: Stored, assets: AssetScope, columns: Columns | undefined): void {
    if (isBetween(value)) for (const side of value.between.slice(0, 2)) declareData(side as Stored, assets, columns);
    else declareSource(value, assets, "layout", columns);
}

/** A data setting as a component's fields read it: its rows, empty while they are not there. */
export function dataNow(node: Node, value: Stored, columns: Columns | undefined): unknown {
    if (isBetween(value)) {
        const [from, to, t] = value.between;
        return blendRows(dataNow(node, from, columns), dataNow(node, to, columns), t);
    }
    const catalog = value.values === undefined ? node._catalog : NOWHERE;
    const entry = catalog ? dataStoreOf(catalog).entry(value, columns) : undefined;
    if (entry?.status === "ready") return entry.value;
    if (entry && value.values !== undefined) throw entry.error;
    return EMPTY;
}

const EMPTY: readonly never[] = Object.freeze([]);
/** Values need no catalog. */
const NOWHERE = {} as AssetCatalog;

/** Numbers move row by row; a row only one side has grows from nothing, or shrinks to it. */
function blendRows(from: unknown, to: unknown, t: number): unknown {
    if (!Array.isArray(from) || !Array.isArray(to)) return t < 0.5 ? from : to;
    const out: Row[] = [];
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
        const a = from[i] as Row | undefined, b = to[i] as Row | undefined;
        const row: Record<string, unknown> = {};
        for (const key of Object.keys({ ...a, ...b })) {
            const x = a?.[key], y = b?.[key];
            if (typeof x === "number" || typeof y === "number") row[key] = (Number(x) || 0) * (1 - t) + (Number(y) || 0) * t;
            else row[key] = y ?? x;
        }
        out.push(row);
    }
    return out;
}
