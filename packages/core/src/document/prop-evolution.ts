import { isComputed3D } from "@/render3d/fits3d";
import { expressionOps } from "./expression/ops";
import type { Registry } from "./registry";

/**
 * Declared by a component spec's `renamed`, `deprecated`, `removed` and `migrate`, applied to a row's props whenever one
 * is built, and callable by a host rewriting stored rows. Unlike a document migration there is no version to
 * go by: a row stored a year ago and one stored today pass through the same rules, so every rule must leave a
 * current value alone.
 */
export interface PropEvolution {
    /** Old key → the entry it became. A row setting both keeps the new one. */
    readonly renamed: Readonly<Record<string, string>>;
    /** Entry → why it is deprecated and what to use instead. It still works. */
    readonly deprecated: Readonly<Record<string, string>>;
    /** A key that is no entry, or a value an entry no longer takes → what to write instead. A row setting one loses it. */
    readonly removed: Readonly<Record<string, Removed>>;
    /**
     * Keyed by an old key from {@link renamed}, it converts only what was stored under that key (a unit change
     * rides on a rename); keyed by an entry, it runs on every stored value and must hand a current one back
     * unchanged. `undefined` drops the prop back to its default. `row` is the row as stored, for a value that
     * several old keys made together (each hook then answers the same).
     */
    readonly migrate: Readonly<Record<string, MigrateHook>>;
    /** A key that is no entry → the entry it is a field of, where it may also be written beside it. */
    readonly within?: Readonly<Record<string, string>>;
}

/**
 * @internal `props` with every key that is a field of an entry written in it. What the entry states itself wins, and one
 * that isn't a plain group of fields, or has a `type` of its own, wins whole.
 */
export function foldWithin<T extends object>(within: Readonly<Record<string, string>>, props: T): T {
    let out: Record<string, unknown> | undefined;
    for (const key in props) {
        const value = (props as Record<string, unknown>)[key];
        if (value === undefined || !Object.hasOwn(within, key)) continue;
        const entry = within[key];
        const row: Record<string, unknown> = (out ??= { ...(props as Record<string, unknown>) });
        delete row[key];
        row[entry] = laidUnder(row[entry], key, value);
    }
    return (out ?? props) as T;
}

function laidUnder(held: unknown, key: string, value: unknown): unknown {
    if (typeof held === "function" || typeof value === "function") {
        const now = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
        return () => laidUnder(now(held), key, now(value));
    }
    if (held === undefined || held === null) return { [key]: value };
    if (typeof held !== "object" || Array.isArray(held) || !["lit", undefined].includes((held as { type?: string }).type)) return held;
    return (held as Record<string, unknown>)[key] === undefined ? { ...held, [key]: value } : held;
}

/** What to write instead, or a function that says it for a value that is no longer taken. */
export type Removed = string | ((value: unknown) => string | undefined);

/** @internal Why `props[key]` can't be set, or `undefined` where it can. */
export function whyRemoved(removed: Readonly<Record<string, Removed>>, key: string, value: unknown): string | undefined {
    if (value === undefined || !Object.hasOwn(removed, key)) return undefined;
    const why = removed[key];
    if (typeof why === "string") return why;
    return typeof value === "function" || isComputed3D(value, expressionOps.isSource) ? undefined : why(value);
}

export type MigrateHook = (value: unknown, row: Readonly<Record<string, unknown>>) => unknown;

export interface PropNote {
    prop: string;
    message: string;
}

export interface PropMigration {
    props: Record<string, unknown>;
    changes: PropNote[];
    deprecated: PropNote[];
    /** What was left out, with what to write instead. */
    removed: PropNote[];
}

const PROP_EVOLUTION = Symbol("propEvolution");

/** @internal Record `evolution` on a node class; a component factory does this for its generated class. */
export function declarePropEvolution(ctor: abstract new (...args: never[]) => object, evolution: PropEvolution): void {
    (ctor.prototype as Record<symbol, unknown>)[PROP_EVOLUTION] = evolution;
}

/** @internal What {@link declarePropEvolution} recorded on this exact class. */
export function propEvolutionOf(ctor: abstract new (...args: never[]) => object): PropEvolution | undefined {
    const proto = ctor.prototype as Record<symbol, unknown> | undefined;
    if (!proto || !Object.prototype.hasOwnProperty.call(proto, PROP_EVOLUTION)) return undefined;
    return proto[PROP_EVOLUTION] as PropEvolution;
}

/**
 * A type this registry does not know, or one that never changed, hands `props` back as it is. Applies to a
 * `to`/`set` command's args too, which are a props diff: say so with `change`. An expression is moved by a rename but handed to no
 * value hook: a formula's result cannot be converted by rewriting it, so it is noted and left as written.
 */
export function migrateNodeProps(registry: Registry, type: string, props: Record<string, unknown>, change = false): PropMigration {
    const ctor = registry.node(type)?.ctor;
    const evolution = ctor ? propEvolutionOf(ctor) : undefined;
    return evolution ? applyPropEvolution(evolution, props, change) : { props, changes: [], deprecated: [], removed: [] };
}

/** @internal {@link migrateNodeProps} once the type's rules are in hand. */
export function applyPropEvolution(evolution: PropEvolution, given: Record<string, unknown>, change = false): PropMigration {
    // A change to a part of an entry would take the place of the whole.
    const props = change || !evolution.within ? given : foldWithin(evolution.within, given);
    const changes: PropNote[] = [];
    const deprecated: PropNote[] = [];
    let out: Record<string, unknown> | null = null;
    const write = () => (out ??= { ...props });
    const isExpression = (value: unknown) => expressionOps.collect(value, "").length > 0;

    const convert = (key: string, value: unknown, at: string): unknown => {
        const hook = evolution.migrate[key];
        if (!hook || value === undefined) return value;
        if (isExpression(value)) {
            changes.push({ prop: at, message: `"${at}" is an expression, so its value was left as written.` });
            return value;
        }
        return hook(value, props);
    };

    for (const [from, to] of Object.entries(evolution.renamed)) {
        if (!Object.hasOwn(props, from)) continue;
        const target = write();
        const value = convert(from, props[from], from);
        delete target[from];
        if (props[to] !== undefined) {
            changes.push({ prop: from, message: `"${from}" was renamed "${to}", which the row also sets; the old value was dropped.` });
            continue;
        }
        if (value === undefined) delete target[to];
        else target[to] = value;
        changes.push({ prop: from, message: `"${from}" was renamed "${to}".` });
    }

    for (const key of Object.keys(evolution.migrate)) {
        if (Object.hasOwn(evolution.renamed, key)) continue;
        const current = (out ?? props)[key];
        if (current === undefined) continue;
        const next = convert(key, current, key);
        if (next === current) continue;
        const target = write();
        if (next === undefined) delete target[key];
        else target[key] = next;
        changes.push({ prop: key, message: next === undefined ? `"${key}" was dropped back to its default.` : `"${key}" was migrated.` });
    }

    const removed: PropNote[] = [];
    for (const key in props) {
        const message = whyRemoved(evolution.removed, key, props[key]);
        if (message === undefined) continue;
        delete write()[key];
        removed.push({ prop: key, message });
    }

    for (const [key, message] of Object.entries(evolution.deprecated)) {
        if ((out ?? props)[key] !== undefined) deprecated.push({ prop: key, message });
    }
    return { props: out ?? props, changes, deprecated, removed };
}
