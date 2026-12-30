import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a graph says of itself; every other prop was its viewport's. */
const GRAPH = new Set([
    "xRange", "yRange", "zRange", "xLength", "yLength", "zLength", "xStep", "yStep", "zStep", "color", "thickness", "tips", "ticks", "tickSize",
    "grid", "gridLineColor", "labels", "labelSize", "labelColor", "fontFamily", "xLabel", "yLabel", "zLabel",
]);

/** What `axes3d` had where a `canvas3d` has something else. */
const VIEWPORT = { distance: 20, ground: false, tone: "none", indirect: false };

const RULE = "var(--rule, #374151)";
/** In millimetres of the scene: a hairline from where a graph is seen. */
const RULE_WEIGHT = 12;

/** The 2D types a graph could hold over its scene, by core's own keys; a kit's 3D types end as core's do. */
const is3D = (type: unknown) => typeof type === "string" && /3d$/i.test(type);

function split(props: Json): [viewport: Json, graph: Json] {
    const viewport: Json = {}, graph: Json = {};
    for (const [key, value] of Object.entries(props)) (GRAPH.has(key) ? graph : viewport)[key] = value;
    return [viewport, graph];
}

/** A graph's props as it says them now: `color` is its `fill`, and a grid is its `gridStroke`. */
function restated({ color, grid, gridLineColor, ...graph }: Json): Json {
    return {
        ...graph,
        ...(color !== undefined && { fill: color }),
        ...(grid === true && { gridStroke: [{ fill: gridLineColor ?? RULE, weight: RULE_WEIGHT }] }),
    };
}

/**
 * Format 4 to 5: an `axes3d` was a viewport of its own and is now an object in a `canvas3d`. The row stays as the
 * viewport, so what is said of its place, its camera and its 2D children holds, and a new row inside it is the graph.
 */
export const graphInScene: DocumentMigration = {
    from: 4,
    description: "an axes3d that was its own viewport becomes one inside a canvas3d",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        if (!Array.isArray(clip.nodes)) return clip;
        const rows = clip.nodes as unknown[];
        const types = new Map(rows.filter(isObject).map((row) => [row.id, row.type]));
        const taken = new Set<unknown>(types.keys());
        const graphs = new Map<unknown, string>();
        for (const row of rows) {
            // One already inside a scene was written for this format.
            if (!isObject(row) || row.type !== "axes3d" || is3D(types.get(row.parentId))) continue;
            let id = `${String(row.id)}-graph`;
            while (taken.has(id)) id += "-";
            taken.add(id);
            graphs.set(row.id, id);
        }
        if (graphs.size === 0) return clip;

        const nodes = rows.flatMap((row, i) => {
            if (!isObject(row)) return [row];
            const graph = graphs.get(row.id);
            if (graph !== undefined) {
                const [viewport, own] = split(isObject(row.props) ? row.props : {});
                note(`nodes[${i}].type`, `an axes3d is an object in a 3D scene now: this one is a canvas3d, with the graph "${graph}" inside it.`);
                return [
                    { ...row, type: "canvas3d", props: { ...VIEWPORT, ...viewport } },
                    { id: graph, type: "axes3d", parentId: row.id, layerOrder: 0, props: { material: { shading: "unlit" }, ...restated(own) } },
                ];
            }
            const home = graphs.get(row.parentId);
            return [home !== undefined && is3D(row.type) ? { ...row, parentId: home } : row];
        });

        const commands = Array.isArray(clip.commands) ? clip.commands.flatMap((command: unknown) => {
            const graph = isObject(command) ? graphs.get(command.targetId) : undefined;
            if (!isObject(command) || graph === undefined) return [command];
            if (command.type === "rangeTo") return [{ ...command, targetId: graph }];
            if ((command.type !== "to" && command.type !== "set") || !isObject(command.args)) return [command];
            const [viewport, own] = split(command.args);
            if (Object.keys(own).length === 0) return [command];
            const { grid: _grid, gridLineColor: _color, ...moved } = own;
            return [
                ...(Object.keys(viewport).length > 0 ? [{ ...command, args: viewport }] : []),
                { ...command, id: `${String(command.id)}-graph`, targetId: graph, args: restated(moved) },
            ];
        }) : clip.commands;
        return { ...clip, nodes, ...(commands !== undefined && { commands }) };
    },
};
