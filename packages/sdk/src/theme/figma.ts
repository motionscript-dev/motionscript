import { aliasTarget, flatten, guessRoles, hexOf, isRecord, minter, rgbaOf, titleOf, valueIn } from "./convert";
import { slugId } from "./slug";
import { THEME_FORMAT, type Theme, type ThemeColor, type ThemeFont, type ThemeMode, type ThemeTextStyle } from "./types";

export interface FigmaColor {
    r: number;
    g: number;
    b: number;
    a: number;
}

export interface FigmaAlias {
    type: "VARIABLE_ALIAS";
    id: string;
}

export type FigmaValue = FigmaColor | FigmaAlias | number | string | boolean;

export interface FigmaVariable {
    id: string;
    name: string;
    key: string;
    variableCollectionId: string;
    resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
    valuesByMode: Record<string, FigmaValue>;
    description: string;
    hiddenFromPublishing: boolean;
    scopes: string[];
    codeSyntax: Record<string, string>;
}

export interface FigmaCollection {
    id: string;
    name: string;
    key: string;
    modes: Array<{ modeId: string; name: string }>;
    defaultModeId: string;
    remote: boolean;
    hiddenFromPublishing: boolean;
    variableIds: string[];
}

/** Figma's local variables, as its REST API (`GET /v1/files/:key/variables/local`) answers them. */
export interface FigmaVariables {
    meta: {
        variableCollections: Record<string, FigmaCollection>;
        variables: Record<string, FigmaVariable>;
    };
}

const TEXT_FLOATS = ["fontSize", "fontWeight", "letterSpacing", "lineHeight"] as const;

/**
 * `theme` (merged with the `base` it extends) as Figma variables: one collection named for the theme, with a Figma
 * mode per theme mode (one `Default` mode without modes). Colours are `COLOR` variables named `color/<id>`, aliases as
 * `VARIABLE_ALIAS`; fonts are `STRING` variables `font/<id>`; each text style is
 * `text/<id>/fontFamily` (an alias of its font), `fontSize`, `fontWeight`, `letterSpacing`, `lineHeight` and
 * `color` (an alias of its colour). Usage notes are descriptions. Figma variables have no display name apart from
 * the path, so names come back title-cased from ids, and a colour's `group` is not written.
 */
export function toFigmaVariables(theme: Theme, options: { base?: Theme } = {}): FigmaVariables {
    const merged = flatten(theme, options.base);
    const modes: ThemeMode[] = merged.modes?.length ? merged.modes : [{ id: "default", name: "Default" }];
    const first = merged.modes?.[0]?.id;
    const collectionId = "VariableCollectionId:1:0";
    const modeIds = new Map(modes.map((m, i) => [m.id, `1:${i}`]));
    const variables: Record<string, FigmaVariable> = {};
    const byName = new Map<string, string>();
    let next = 1;
    const declare = (name: string, resolvedType: FigmaVariable["resolvedType"], description?: string) => {
        const id = `VariableID:2:${next++}`;
        variables[id] = {
            id, name, key: slugId(name), variableCollectionId: collectionId, resolvedType, valuesByMode: {},
            description: description ?? "", hiddenFromPublishing: false, scopes: ["ALL_SCOPES"], codeSyntax: {},
        };
        byName.set(name, id);
        return variables[id];
    };
    const everyMode = (variable: FigmaVariable, value: (mode: ThemeMode) => FigmaValue | undefined) => {
        for (const mode of modes) {
            const v = value(mode);
            if (v !== undefined) variable.valuesByMode[modeIds.get(mode.id)!] = v;
        }
    };

    const colorName = new Map(merged.colors.map((c) => [c.id, `color/${c.id}`]));
    const colorVars = merged.colors.map((c) => [c, declare(colorName.get(c.id)!, "COLOR", c.usage)] as const);
    for (const [c, variable] of colorVars) {
        variable.codeSyntax = { WEB: `var(--${c.id})` };
        everyMode(variable, (mode) => {
            const raw = valueIn(c.value, mode.id, first);
            if (raw === undefined) return undefined;
            const target = aliasTarget(raw);
            if (target !== undefined) return { type: "VARIABLE_ALIAS", id: byName.get(colorName.get(target)!)! };
            const rgba = rgbaOf(raw);
            return rgba && { r: rgba[0], g: rgba[1], b: rgba[2], a: rgba[3] };
        });
    }
    for (const f of merged.fonts ?? []) everyMode(declare(`font/${f.id}`, "STRING", f.usage), () => f.family);
    for (const t of merged.text) {
        everyMode(declare(`text/${t.id}/fontFamily`, "STRING", t.usage), () => {
            const font = byName.get(`font/${t.font}`);
            return font ? { type: "VARIABLE_ALIAS", id: font } : t.font;
        });
        for (const key of TEXT_FLOATS) {
            const value = t[key];
            if (typeof value === "number") everyMode(declare(`text/${t.id}/${key}`, "FLOAT"), () => value);
        }
        if (t.color) everyMode(declare(`text/${t.id}/color`, "COLOR"), () => ({ type: "VARIABLE_ALIAS", id: byName.get(colorName.get(t.color!)!)! }));
    }
    return {
        meta: {
            variableCollections: {
                [collectionId]: {
                    id: collectionId, name: merged.name, key: merged.id, modes: modes.map((m) => ({ modeId: modeIds.get(m.id)!, name: m.name })),
                    defaultModeId: "1:0", remote: false, hiddenFromPublishing: false, variableIds: Object.keys(variables),
                },
            },
            variables,
        },
    };
}

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []) as T[];
const isAlias = (value: unknown): value is FigmaAlias => isRecord(value) && value.type === "VARIABLE_ALIAS" && typeof value.id === "string";

function figmaHex(value: unknown): string | undefined {
    if (!isRecord(value) || typeof value.r !== "number") return undefined;
    const a = typeof value.a === "number" ? value.a : 1;
    return hexOf(`rgb(${Math.round(value.r * 255)} ${Math.round(Number(value.g) * 255)} ${Math.round(Number(value.b) * 255)} / ${a})`);
}

/**
 * A theme from Figma variables: the REST API's `{ meta: { variableCollections, variables } }`, or the same two
 * fields bare (maps or lists), as plugins export them. The theme's modes are those of the collection with the most
 * modes; a variable in a one-mode collection (a primitives palette) has one value. `COLOR` variables become colours
 * (the path, a leading `color/` dropped, joined by `-` as the id), `VARIABLE_ALIAS` becomes `{id}`, `font/<id>`
 * strings become fonts, and `text/<id>/<field>` variables become text styles.
 */
export function fromFigmaVariables(json: unknown, options: { id?: string; name?: string } = {}): Theme {
    const root = isRecord(json) && isRecord(json.meta) ? json.meta : json;
    if (!isRecord(root)) throw new TypeError("Figma variables are an object with `variables` and `variableCollections`.");
    const collections = list<FigmaCollection>(root.variableCollections ?? root.collections);
    const variables = list<FigmaVariable>(root.variables).filter((v) => isRecord(v) && typeof v.name === "string" && isRecord(v.valuesByMode));
    if (variables.length === 0) throw new TypeError("No Figma variables found.");

    const main = [...collections].sort((a, b) => (b.modes?.length ?? 0) - (a.modes?.length ?? 0))[0];
    const mintMode = minter();
    const modes: ThemeMode[] = (main?.modes ?? []).length > 1 ? main.modes.map((m) => ({ id: mintMode(m.name), name: m.name })) : [];
    const collectionOf = new Map(collections.map((c) => [c.id, c]));
    /** A variable's value per theme mode (by mode name), or its one value. */
    const valuesOf = (v: FigmaVariable): { one?: FigmaValue; byMode?: Record<string, FigmaValue> } => {
        const collection = collectionOf.get(v.variableCollectionId);
        const entries = Object.entries(v.valuesByMode);
        if (!collection || modes.length === 0 || (collection.modes?.length ?? 0) < 2) {
            const own = collection?.defaultModeId !== undefined ? v.valuesByMode[collection.defaultModeId] : undefined;
            return { one: own ?? entries[0]?.[1] };
        }
        const byMode: Record<string, FigmaValue> = {};
        for (const m of collection.modes) {
            const themeMode = modes.find((tm) => tm.name.toLowerCase() === m.name.toLowerCase());
            if (themeMode && m.modeId in v.valuesByMode) byMode[themeMode.id] = v.valuesByMode[m.modeId];
        }
        const values = Object.values(byMode);
        if (values.length === 0) return { one: entries[0]?.[1] };
        // A value the same in every mode is one value, as the theme wrote it.
        const same = values.length === modes.length && values.every((x) => JSON.stringify(x) === JSON.stringify(values[0]));
        return same ? { one: values[0] } : { byMode };
    };

    const byId = new Map(variables.map((v) => [v.id, v]));
    const segments = (v: FigmaVariable) => v.name.split("/").map((s) => s.trim()).filter(Boolean);
    const kindOf = (v: FigmaVariable): "color" | "font" | "text" | undefined => {
        const [head] = segments(v);
        if (/^text$/i.test(head) && segments(v).length >= 3) return "text";
        if (v.resolvedType === "COLOR") return "color";
        if (/^fonts?$/i.test(head) && v.resolvedType === "STRING") return "font";
        return undefined;
    };

    const mintColor = minter();
    const colorId = new Map<string, string>();
    for (const v of variables) {
        if (kindOf(v) !== "color") continue;
        const path = segments(v);
        const rest = path.length > 1 && /^colou?rs?$/i.test(path[0]) ? path.slice(1) : path;
        colorId.set(v.id, mintColor(rest.join("-")));
    }
    const colorValue = (value: FigmaValue | undefined): string => (isAlias(value) ? (colorId.has(value.id) ? `{${colorId.get(value.id)}}` : "") : figmaHex(value) ?? "");
    const colors: ThemeColor[] = variables.filter((v) => colorId.has(v.id)).map((v) => {
        const path = segments(v);
        const rest = path.length > 1 && /^colou?rs?$/i.test(path[0]) ? path.slice(1) : path;
        const { one, byMode } = valuesOf(v);
        const group = rest.length > 1 ? rest.slice(0, -1).join("/") : undefined;
        return {
            id: colorId.get(v.id)!,
            name: titleOf(colorId.get(v.id)!),
            value: byMode ? Object.fromEntries(Object.entries(byMode).map(([m, x]) => [m, colorValue(x)])) : colorValue(one),
            ...(group && { group }),
            ...(v.description && { usage: v.description }),
        };
    });

    const mintFont = minter();
    const fontId = new Map<string, string>();
    const fonts: ThemeFont[] = [];
    for (const v of variables) {
        if (kindOf(v) !== "font") continue;
        const { one, byMode } = valuesOf(v);
        const family = String(one ?? Object.values(byMode ?? {})[0] ?? "");
        const id = mintFont(segments(v).slice(1).join("-"));
        fontId.set(v.id, id);
        fonts.push({ id, family, weights: [], source: "google", ...(v.description && { usage: v.description }) });
    }

    const styles = new Map<string, ThemeTextStyle>();
    for (const v of variables) {
        if (kindOf(v) !== "text") continue;
        const path = segments(v);
        const field = path[path.length - 1];
        const key = path.slice(1, -1).join("-");
        const style = styles.get(key) ?? { id: slugId(key), name: titleOf(path[path.length - 2]), font: "" };
        styles.set(key, style);
        const { one, byMode } = valuesOf(v);
        const value = one ?? Object.values(byMode ?? {})[0];
        if (field === "fontFamily") {
            if (v.description) style.usage = v.description;
            if (isAlias(value) && fontId.has(value.id)) style.font = fontId.get(value.id)!;
            else {
                const family = isAlias(value) ? String(valuesOf(byId.get(value.id)!).one ?? "") : String(value ?? "");
                let font = fonts.find((f) => f.family === family);
                if (!font) fonts.push(font = { id: slugId(family, fonts.map((f) => f.id)), family, weights: [], source: "google" });
                style.font = font.id;
            }
        } else if (field === "color") {
            if (isAlias(value) && colorId.has(value.id)) style.color = colorId.get(value.id);
        } else if ((TEXT_FLOATS as readonly string[]).includes(field) && typeof value === "number") {
            (style as unknown as Record<string, number>)[field] = value;
        }
    }
    const text = [...styles.values()];
    for (const style of text) {
        const font = fonts.find((f) => f.id === style.font);
        if (font && typeof style.fontWeight === "number" && !font.weights.includes(style.fontWeight)) font.weights.push(style.fontWeight);
    }
    for (const font of fonts) {
        if (font.weights.length === 0) font.weights.push(400);
        font.weights.sort((a, b) => a - b);
    }

    const name = options.name ?? main?.name ?? "Imported theme";
    const roles = guessRoles(colors.map((c) => c.id), text);
    return {
        format: THEME_FORMAT,
        id: options.id ?? (typeof main?.key === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(main.key) ? main.key : minter()(name)),
        name,
        revision: 1,
        ...(modes.length && { modes }),
        colors,
        ...(fonts.length && { fonts }),
        text,
        ...(roles && { roles }),
    };
}
