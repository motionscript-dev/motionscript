import type { Theme } from "./types";

type Keyed = { id: string };
type ListKey = "colors" | "fonts" | "text" | "finishes" | "styles" | "plates" | "assets";
type MapKey = "tags" | "roles" | "motion" | "components";

const LISTS: readonly ListKey[] = ["colors", "fonts", "text", "finishes", "styles", "plates", "assets"];
const MAPS: readonly MapKey[] = ["tags", "roles", "motion", "components"];

function mergeById<T extends Keyed>(base: readonly T[] | undefined, child: readonly T[] | undefined): T[] | undefined {
    if (!base) return child && [...child];
    if (!child) return [...base];
    const own = new Map(child.map((entry) => [entry.id, entry]));
    const merged = base.map((entry) => own.get(entry.id) ?? entry);
    const inBase = new Set(base.map((entry) => entry.id));
    return [...merged, ...child.filter((entry) => !inBase.has(entry.id))];
}

function union<T>(base: readonly T[] | undefined, child: readonly T[] | undefined): T[] | undefined {
    if (!base) return child && [...child];
    if (!child) return [...base];
    const seen = new Set(base.map((entry) => JSON.stringify(entry)));
    return [...base, ...child.filter((entry) => !seen.has(JSON.stringify(entry)))];
}

/**
 * `child` laid over the theme it `extends`: lists merge by `id` (the child's entry replacing the base's in place,
 * new ones after), maps key by key, rules and `avoid` add up, and any other field the child sets is the child's.
 * The result is the child: its id and revision, extending nothing.
 */
export function mergeTheme(base: Theme, child: Theme): Theme {
    const merged: Theme = { ...base, ...child };
    delete merged.extends;
    if (child.revision === undefined) delete merged.revision;
    for (const key of LISTS) {
        const list = mergeById<Keyed>(base[key], child[key]);
        if (list) (merged as unknown as Record<ListKey, Keyed[]>)[key] = list;
    }
    for (const key of MAPS) {
        if (base[key] || child[key]) (merged as unknown as Record<MapKey, object>)[key] = { ...base[key], ...child[key] };
    }
    const rules = union(base.rules, child.rules);
    if (rules) merged.rules = rules;
    const avoid = union(base.avoid, child.avoid);
    if (avoid) merged.avoid = avoid;
    return merged;
}
