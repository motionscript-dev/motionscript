import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const LIGHTING: Readonly<Record<string, string>> = { lit: "realistic", toon: "toon", unlit: "unlit" };

/** `value` with each material in it saying `lighting` for `shading` and `ramp`; the same object where nothing does. */
function relit(value: unknown, own: boolean): unknown {
    if (Array.isArray(value)) {
        const out = value.map((item: unknown) => relit(item, true));
        return out.some((item, i) => item !== value[i]) ? out : value;
    }
    if (!isObject(value)) return value;
    let changed = false;
    const out: Json = {};
    const type = own && typeof value.shading === "string" ? LIGHTING[value.shading] : undefined;
    for (const [key, inside] of Object.entries(value)) {
        if (type !== undefined && (key === "shading" || key === "ramp")) {
            if (key === "shading") out.lighting = { type, ...(type === "toon" && value.ramp !== undefined && { ramp: value.ramp }) };
            changed = true;
            continue;
        }
        out[key] = relit(inside, true);
        changed ||= out[key] !== inside;
    }
    return changed ? out : value;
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

/** Format 5 to 6: a 3D material's `shading: "toon"` with a `ramp` is `lighting: { type: "toon", ramp }`, and a part that was another one with something set is that one. */
export const format6: DocumentMigration = {
    from: 5,
    description: "a 3D material's shading becomes its lighting, and a shape that was a preset of another becomes that one",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        const rows = Array.isArray(clip.nodes) ? clip.nodes as unknown[] : [], commands = Array.isArray(clip.commands) ? clip.commands as unknown[] : [];
        const types = new Map(rows.filter(isObject).map((row) => [row.id, row.type]));
        let changed = false;
        const nodes = rows.map((row, i) => {
            if (!isObject(row)) return row;
            const type = String(row.type), part = Object.hasOwn(PARTS, type) ? PARTS[type]({ ...(isObject(row.props) && row.props) }) : undefined;
            const props = relit(part?.props ?? row.props, isMesh(type));
            if (part) {
                changed = true;
                note(`nodes[${i}]`, `A \`${type}\` is now a \`${part.type}\`.`, row.id as string);
                return { ...row, type: part.type, props };
            }
            if (props === row.props) return row;
            changed = true;
            note(`nodes[${i}]`, "`shading` is now `lighting`, `{ type: \"unlit\" }` or `{ type: \"toon\", ramp }`.", row.id as string);
            return { ...row, props };
        });
        const steps = commands.map((command, i) => {
            if (!isObject(command)) return command;
            const args = relit(command.args, isMesh(types.get(command.targetId)));
            if (args === command.args) return command;
            changed = true;
            note(`commands[${i}]`, "`shading` is now `lighting`, `{ type: \"unlit\" }` or `{ type: \"toon\", ramp }`.", command.targetId as string);
            return { ...command, args };
        });
        return changed ? { ...clip, nodes, ...(commands.length > 0 && { commands: steps }) } : clip;
    },
};
