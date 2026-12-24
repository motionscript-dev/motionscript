import { getPropertyMeta } from "@/attributes/properties/decorator";
import { activeTheme } from "@/attributes/shape/fill/color/parser";

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const keysOf = new WeakMap<object, ReadonlySet<string> | null>();

/** The props a type takes from a theme's style, or `null` for one whose `variant` is its own (a text's is a typography preset). */
function styledKeys(prototype: object): ReadonlySet<string> | null {
    let keys = keysOf.get(prototype);
    if (keys === undefined) {
        const names = getPropertyMeta(Object.create(prototype) as object).map((meta) => meta.key);
        keysOf.set(prototype, keys = names.includes("variant") ? null : new Set(names));
    }
    return keys;
}

/**
 * `props` laid over the theme style its `variant` names: the author's own always win, and what the style sets that
 * this type doesn't take is left out, so one style serves every kind of node. Runs before the node is built, since a
 * constructor reads its props for defaults.
 */
export function withVariant<T extends Record<string, unknown> | undefined>(type: string, prototype: object, props: T): T {
    const name = props?.variant;
    if (typeof name !== "string" || name === "") return props;
    const style = activeTheme().styles.get(name.toLowerCase());
    if (!style) return props;
    const keys = styledKeys(prototype);
    if (!keys) return props;
    const out: Record<string, unknown> = {};
    for (const source of [style.props, style.types?.[type]]) {
        for (const key in source) if (keys.has(key)) out[key] = source[key];
    }
    for (const key in props) {
        const value = props[key];
        if (value === undefined) continue;
        // A look's groups are laid over each other, as a partial look is over a component's own.
        if (key === "style" && isObject(value) && isObject(out.style)) out.style = overGroups(out.style, value);
        else out[key] = value;
    }
    return out as T;
}

function overGroups(under: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
    const out = { ...under };
    for (const [key, value] of Object.entries(over)) {
        out[key] = isObject(value) && isObject(under[key]) ? { ...under[key], ...value } : value;
    }
    return out;
}
