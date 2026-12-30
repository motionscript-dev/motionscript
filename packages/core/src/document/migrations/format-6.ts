import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const LIGHTING: Readonly<Record<string, string>> = { lit: "realistic", toon: "toon", unlit: "unlit" };
const TONES = ["neutral", "agx", "aces", "reinhard", "cineon", "linear"];
const REGIONS = ["rim", "facing", "bottom", "top", "edges", "creases"], OWN_NOISE = ["top", "edges", "creases"];

/** What a walk tells of what it changed. */
type Told = Set<string>;
const SAID = {
    lighting: "`shading` is now `lighting`, `{ type: \"unlit\" }` or `{ type: \"toon\", ramp }`.",
    mask: "A material layer's `where` and `pattern` are now its `mask`, `{ type: \"edges\", width }`.",
    none: "What was `\"none\"` is now `null`.",
    tone: "`tone` is now `{ type: \"agx\" }`, or `null` for light as it is.",
    shadows: "`shadows` is now `true`, `false` or `{ quality: \"low\" }`.",
    shadow: "A mesh's `shadow` is now `true`, `false` or `{ cast, receive }`.",
    format: "A number's `format` is now one value, `{ type: \"currency\", symbol, fractionDigits, grouped }`.",
} as const;

const only = (from: Json, keys: readonly string[]): Json => Object.fromEntries(Object.entries(from).filter(([key, value]) => keys.includes(key) && value !== undefined));

/** A material layer with where it lies as its `mask`. */
function masked(layer: Json): Json {
    const { where = "all", spread, width, softness, pattern, scale, seed, picture, ...rest } = layer;
    if ("mask" in rest || [layer.where, spread, width, softness, pattern, scale, seed, picture].every((value) => value === undefined)) return layer;
    if (where !== "all" && !REGIONS.includes(where as string)) return layer;
    const own = OWN_NOISE.includes(where as string), noisy = pattern === "noise" || (pattern === undefined && own && (scale !== undefined || seed !== undefined));
    const mask: Json[] = [];
    if (REGIONS.includes(where as string)) {
        mask.push({
            type: where, ...only({ width: where === "top" || !own ? undefined : width, spread, softness: own ? softness : undefined }, ["width", "spread", "softness"]),
            ...(own && noisy && (scale !== undefined || seed !== undefined) && { noise: only({ scale, seed }, ["scale", "seed"]) }), ...(own && pattern === "even" && { noise: null }),
        });
    }
    if (pattern === "noise" && !own) mask.push({ type: "noise", ...only({ scale, seed }, ["scale", "seed"]) });
    if (pattern === "picture") mask.push({ type: "picture", ...only({ picture, scale }, ["picture", "scale"]) });
    return { ...rest, ...(mask.length > 0 && { mask: mask.length === 1 ? mask[0] : mask }) };
}

/** The one key of an object of `type`, or of a solid's `op`, that had a `"none"` where there is `null` now. */
const NONE_OF: Readonly<Record<string, string>> = { video: "loop", glow: "tint", bitCrush: "palette" };
const NONE_ANYWHERE = ["textDecoration", "textCase", "finish"];

/** `value` with all in it, however deep, as it is written now; the same object where nothing changes. `own` false is a node's props, whose `shading` may be something else. */
function rewritten(value: unknown, own: boolean, told: Told): unknown {
    if (Array.isArray(value)) {
        const out = value.map((item: unknown) => rewritten(item, true, told));
        return out.some((item, i) => item !== value[i]) ? out : value;
    }
    if (!isObject(value)) return value;
    let changed = false;
    const out: Json = {};
    const type = own && typeof value.shading === "string" ? LIGHTING[value.shading] : undefined;
    const none = value.op === "along" ? "align" : typeof value.type === "string" && Object.hasOwn(NONE_OF, value.type) ? NONE_OF[value.type] : undefined;
    for (const [key, inside] of Object.entries(value)) {
        if (type !== undefined && (key === "shading" || key === "ramp")) {
            if (key === "shading") out.lighting = { type, ...(type === "toon" && value.ramp !== undefined && { ramp: value.ramp }) };
            changed = true;
            told.add(SAID.lighting);
            continue;
        }
        if (inside === "none" && (key === none || NONE_ANYWHERE.includes(key))) {
            out[key] = null;
            told.add(SAID.none);
        } else if (key === "layers" && Array.isArray(inside) && inside.some((layer) => isObject(layer) && isObject(layer.material))) {
            const layers = inside.map((layer: unknown) => (isObject(layer) && isObject(layer.material) ? masked(layer) : layer));
            const moved = layers.some((layer, i) => layer !== inside[i]);
            if (moved) told.add(SAID.mask);
            out[key] = rewritten(moved ? layers : inside, true, told);
        } else out[key] = rewritten(inside, true, told);
        changed ||= out[key] !== inside;
    }
    return changed ? out : value;
}

const STAGE_NONE = ["fog", "environment"];
/** What of a type's own props, or of its `style`, had a `"none"`. */
const NONE_PROPS: Readonly<Record<string, readonly string[]>> = { parallax: ["wrap"], video: ["loop"], barChart: ["stack"], lineChart: ["stack"], pieChart: ["labelMode"] };
const NONE_STYLES: Readonly<Record<string, readonly string[]>> = { barChart: ["legend", "values"], lineChart: ["legend", "values", "area"], pieChart: ["legend", "labelPlacement"], radarChart: ["legend"] };

function nulled(from: Json, keys: readonly string[] | undefined, told: Told): Json {
    const found = keys?.filter((key) => from[key] === "none") ?? [];
    if (found.length === 0) return from;
    told.add(SAID.none);
    return { ...from, ...Object.fromEntries(found.map((key) => [key, null])) };
}

/** A number's format in the five fields it was written in. */
const FORMAT_KEYS = ["format", "customPattern", "fractionDigits", "grouped", "currencySymbol"];

function formatOf({ format = "number", customPattern, fractionDigits, grouped, currencySymbol: symbol }: Json): Json {
    if (format === "custom") return { type: "pattern", pattern: customPattern ?? "" };
    return { type: format, ...only({ symbol: format === "currency" ? symbol : undefined, fractionDigits, grouped }, ["symbol", "fractionDigits", "grouped"]) };
}

/** A node's props, or a command's arguments, as `type` takes them now. `format` is what its number was written as so far. */
function current(type: string, props: unknown, told: Told, format?: Json): unknown {
    const mesh = isMesh(type), walked = rewritten(props, mesh, told);
    if (!isObject(walked)) return walked;
    let out = nulled(walked, ["variant", ...(NONE_PROPS[type] ?? [])], told);
    const put = (key: string, value: unknown, said: string) => { out = { ...out, [key]: value }; told.add(said); };
    if (isObject(out.style) && NONE_STYLES[type]) {
        const style = nulled(out.style, NONE_STYLES[type], told);
        if (style !== out.style) out = { ...out, style };
    }
    if (mesh) {
        const { tone, shadows, shadow } = out;
        if (tone === "none") put("tone", null, SAID.tone);
        else if (TONES.includes(tone as string)) put("tone", { type: tone }, SAID.tone);
        if (shadows === "off" || (isObject(shadows) && shadows.enabled === false)) put("shadows", false, SAID.shadows);
        else if (shadows === "medium") put("shadows", true, SAID.shadows);
        else if (shadows === "low" || shadows === "high") put("shadows", { quality: shadows }, SAID.shadows);
        else if (isObject(shadows) && "enabled" in shadows) put("shadows", only(shadows, ["quality"]), SAID.shadows);
        if (shadow === "cast") put("shadow", { cast: true, receive: false }, SAID.shadow);
        else if (shadow === "receive") put("shadow", { cast: false, receive: true }, SAID.shadow);
        for (const key of STAGE_NONE) if (isObject(out[key]) && (out[key] as Json).type === "none") put(key, null, SAID.none);
    }
    if (type === "number" && format && !isObject(out.format) && FORMAT_KEYS.some((key) => key in out)) {
        Object.assign(format, only(out, FORMAT_KEYS));
        out = { ...Object.fromEntries(Object.entries(out).filter(([key]) => !FORMAT_KEYS.includes(key))), format: formatOf(format) };
        told.add(SAID.format);
    }
    return out;
}

const BRACKETS: Readonly<Record<string, string>> = { square: "bmatrix", round: "pmatrix", bar: "vmatrix", double: "Vmatrix", curly: "Bmatrix", none: "matrix" };

/** Types that were another one with something set, and what each is now. */
const PARTS: Readonly<Record<string, (props: Json) => { type: string; props: Json }>> = {
    pentagon: (props) => ({ type: "polygon", props: { ...props, sides: 5 } }),
    hexagon: (props) => ({ type: "polygon", props: { ...props, sides: 6 } }),
    octagon: (props) => ({ type: "polygon", props: { ...props, sides: 8 } }),
    "torus-knot3d": ({ radius, thickness, segments, windings, ...props }) => ({
        type: "mesh3d",
        props: { ...props, geometry: { type: "solid", v: 1, root: "torusKnot", nodes: { torusKnot: { op: "torusKnot", ...Object.fromEntries(Object.entries({ radius, thickness, segments, windings }).filter(([, v]) => v !== undefined)) } } } },
    }),
    numberPlane: ({ grid, ...props }) => ({
        type: "axes2d",
        props: {
            squareUnits: true, stroke: { weight: 2, fill: "#9ca3af", align: "center" },
            ...(grid !== false && { gridStroke: { weight: 1.5, fill: "#3b4658", align: "center" }, minorStroke: { weight: 1, fill: "#232b38", align: "center" } }),
            ...props,
        },
    }),
    latexMatrix: ({ entries, brackets, ...props }) => {
        const rows = (Array.isArray(entries) ? entries as unknown[] : [["a", "b"], ["c", "d"]]).filter((row): row is unknown[] => Array.isArray(row) && row.length > 0);
        const environment = BRACKETS[String(brackets)] ?? BRACKETS.square;
        return { type: "latex", props: { ...props, latex: rows.length === 0 ? "" : `\\begin{${environment}} ${rows.map((row) => row.join(" & ")).join(" \\\\ ")} \\end{${environment}}` } };
    },
};

/** Whether a row of `type` is a mesh, which takes its material's values beside its own; a kit's node may have a `shading` that is something else. */
const isMesh = (type: unknown) => typeof type === "string" && /3d$/i.test(type) && !/^geo/.test(type);

/**
 * Format 5 to 6: what was a word with settings beside it is one value (a material's `lighting`, a layer's `mask`, a
 * stage's `tone`, a number's `format`), `"none"` is `null`, and a part that was another one with something set is that one.
 */
export const format6: DocumentMigration = {
    from: 5,
    description: "words that had settings beside them become one value, \"none\" becomes null, and a shape that was a preset of another becomes that one",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        const rows = Array.isArray(clip.nodes) ? clip.nodes as unknown[] : [], commands = Array.isArray(clip.commands) ? clip.commands as unknown[] : [];
        const types = new Map(rows.filter(isObject).map((row) => [row.id, String(row.type)]));
        const formats = new Map<unknown, Json>();
        const formatFor = (id: unknown) => formats.get(id) ?? formats.set(id, {}).get(id)!;
        let changed = false;
        const nodes = rows.map((row, i) => {
            if (!isObject(row)) return row;
            const type = String(row.type), part = Object.hasOwn(PARTS, type) ? PARTS[type]({ ...(isObject(row.props) && row.props) }) : undefined, told: Told = new Set();
            const props = current(type, part?.props ?? row.props, told, formatFor(row.id));
            if (part) told.add(`A \`${type}\` is now a \`${part.type}\`.`);
            if (told.size === 0) return row;
            changed = true;
            note(`nodes[${i}]`, [...told].join(" "), row.id as string);
            return { ...row, ...(part && { type: part.type }), props };
        });
        const steps = [...commands];
        // In the order they run, since each takes up a number's format where the last one left it.
        const when = (command: unknown) => (isObject(command) && typeof command.at === "number" ? command.at : 0);
        for (const { command, i } of commands.map((command, i) => ({ command, i })).sort((a, b) => when(a.command) - when(b.command))) {
            if (!isObject(command)) continue;
            const told: Told = new Set(), args = current(types.get(command.targetId) ?? "", command.args, told, formatFor(command.targetId));
            if (told.size === 0) continue;
            changed = true;
            note(`commands[${i}]`, [...told].join(" "), command.targetId as string);
            steps[i] = { ...command, args };
        }
        return changed ? { ...clip, nodes, ...(commands.length > 0 && { commands: steps }) } : clip;
    },
};
