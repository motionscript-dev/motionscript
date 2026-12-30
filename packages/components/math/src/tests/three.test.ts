import { afterEach, describe, expect, it, vi } from "vitest";
import { Graphics3D, migrateNodeProps, Registry, Scene3D, type Solid, type Geometry3D, type Node3D, type Scene3DOp, type Vector3 } from "@motionscript/sdk";
import { AssetDeclaration, ManifestAssetCatalog } from "@motionscript/core";
import { EQUATION_KINDS, parseSpaceCurve, parseSurface, spaceCurveError, surfaceError, surfaceParams } from "../kit/equation3d";
import { NODES } from "../nodes";
import { aim, graphSpace } from "../three/space";
import { PLOT_COLOR } from "../kit/furniture";
import { CurvePlot3d } from "../three/curve-plot3d";
import { SurfacePlot3d } from "../three/surface-plot3d";
import { play, scene, type Row, type Step } from "./harness";

type ParametricGeometry3D = Extract<Geometry3D, { type: "parametric" }>;

/** Which shape a mesh is, where it is one step. */
const shapeOf = (geometry: Geometry3D) => (geometry.type === "solid" ? Object.values((geometry as Solid).toJSON().nodes)[0].op : geometry.type);

const registry = new Registry({ nodes: NODES });

const STAGE: Row = { id: "stage", type: "canvas3d", props: { width: 800, height: 600 } };

/** Axes twice as long as they are wide in graph units on x, and one to one on y and z. */
const AXES: Row = {
    id: "axes",
    type: "axes3d",
    parentId: "stage",
    props: { xRange: [-3, 3], yRange: [-3, 3], zRange: [-2, 2], xLength: 12, yLength: 6, zLength: 4 },
};

/** The scene a viewport records this frame. */
function sceneOf(view: unknown): Scene3D {
    return (view as { _scene3D(): Scene3D })._scene3D();
}

function recorded(rows: Row[], steps: Step[] = [], at = 0): { ops: readonly Scene3DOp[]; node(id: string): Node3D } {
    const played = play(scene([STAGE, AXES, ...rows], steps));
    played.at(at);
    return { ops: sceneOf(played.node("stage")).ops(), node: (id) => played.node(id) as unknown as Node3D };
}

/** What the axes drew themselves. */
const furniture = (ops: readonly Scene3DOp[]) => drawnBy(ops, "axes").own;

/** What the node `id` drew itself, and where its group was put. */
function drawnBy(ops: readonly Scene3DOp[], id: string): { position: Vector3; own: Scene3DOp[] } {
    const start = ops.findIndex((op) => op.kind === "push" && op.transform?.key === id);
    expect(start, id).toBeGreaterThanOrEqual(0);
    const own: Scene3DOp[] = [];
    for (let i = start + 1; i < ops.length && ops[i].kind !== "push" && ops[i].kind !== "pop"; i++) own.push(ops[i]);
    return { position: (ops[start] as Extract<Scene3DOp, { kind: "push" }>).transform!.position as Vector3, own };
}

const image = (src: string) => ({ src, width: 8, height: 8, sizeBytes: 0 });
const catalog = new ManifestAssetCatalog({ image: { "skin.png": image("skin.png"), "bumps.png": image("bumps.png") }, video: {}, audio: {}, font: {} });

/** The images `node` declares, sorted. */
function imagesDeclared(node: Node3D): string[] {
    const scope = new AssetDeclaration(catalog);
    node.declareAssets(scope);
    return [...scope.declarations.values()].flatMap((decl) => (decl.type === "loader" && decl.key.startsWith("3d:image:") ? [decl.key.slice("3d:image:".length)] : [])).sort();
}

afterEach(() => {
    vi.restoreAllMocks();
});

function surfaceOf(own: Scene3DOp[]): ParametricGeometry3D {
    const mesh = own.find((op) => op.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>;
    expect(mesh.geometry.type).toBe("parametric");
    return mesh.geometry as ParametricGeometry3D;
}

describe("a 3D graph's coordinates", () => {
    const space = graphSpace([-3, 3], [-3, 3], [-2, 2], { x: 6, y: 6, z: 4 });

    it("put z up and keep the graph right-handed", () => {
        const origin = space.toLocal(0, 0, 0);
        const x = space.offset(1, 0, 0);
        const y = space.offset(0, 1, 0);
        const z = space.offset(0, 0, 1);
        expect(origin).toEqual({ x: 0, y: 0, z: 0 });
        expect(z).toEqual({ x: 0, y: 1, z: 0 });
        const cross = { x: x.y * y.z - x.z * y.y, y: x.z * y.x - x.x * y.z, z: x.x * y.y - x.y * y.x };
        expect(cross).toEqual(z);
    });

    it("centre the box on the node, whatever the ranges", () => {
        const lifted = graphSpace([0, 4], [0, 2], [0, 10], { x: 4, y: 4, z: 5 });
        expect(lifted.toLocal(2, 1, 5)).toEqual({ x: 0, y: 0, z: 0 });
        expect(lifted.toLocal(4, 2, 10)).toEqual({ x: 2, y: 2.5, z: 2 });
    });

    it("aim a shape built along +y at any direction", () => {
        const turned = (direction: Vector3): Vector3 => {
            const q = aim(direction);
            // +y rotated by q.
            return { x: 2 * (q.x * q.y - q.w * q.z), y: 1 - 2 * (q.x * q.x + q.z * q.z), z: 2 * (q.y * q.z + q.w * q.x) };
        };
        for (const direction of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: -1, z: 0 }, { x: 0.6, y: 0, z: 0.8 }]) {
            const got = turned(direction);
            for (const key of ["x", "y", "z"] as const) expect(got[key]).toBeCloseTo(direction[key], 9);
        }
    });
});

describe("3D axes", () => {
    it("place any child in graph units, by its position only", () => {
        const { ops, node } = recorded([{ id: "ball", type: "sphere3d", parentId: "axes", props: { x: 1, y: 2, z: 0.5, scaleX: 3 } }]);
        expect(drawnBy(ops, "ball").position).toEqual({ x: 2, y: 0.5, z: 2 });
        expect((node("ball") as unknown as { scaleX: number }).scaleX).toBe(3);
    });

    it("carry what is in them when the range moves", () => {
        const steps: Step[] = [{ type: "rangeTo", targetId: "axes", args: { xRange: [-6, 6] } }];
        const { ops } = recorded([{ id: "ball", type: "sphere3d", parentId: "axes", props: { x: 3 } }], steps, 1);
        expect(drawnBy(ops, "ball").position).toEqual({ x: 0, y: 0, z: 3 });
    });

    it("draw three lines with tips, their ticks in one draw, and a title for each", () => {
        const own = furniture(recorded([]).ops);
        const meshes = own.filter((op) => op.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>[];
        expect(meshes.map((op) => shapeOf(op.geometry))).toEqual(["cylinder", "cone", "cylinder", "cone", "cylinder", "cone"]);
        expect(own.filter((op) => op.kind === "instances")).toHaveLength(1);
        expect(own.filter((op) => op.kind === "sprite")).toHaveLength(3);
    });

    it("rasterize each title once, one card per text", () => {
        const maps = (ops: readonly Scene3DOp[]) => furniture(ops)
            .filter((op): op is Extract<Scene3DOp, { kind: "sprite" }> => op.kind === "sprite")
            .map((op) => (op.material as { map?: { static?: boolean; identity?: string } }).map!);
        const cards = maps(recorded([]).ops);
        expect(cards.every((map) => map.static === true)).toBe(true);
        expect(new Set(cards.map((map) => map.identity)).size).toBe(3);
        expect(maps(recorded([]).ops)).toEqual(cards);
    });

    it("number the ticks and rule the plane of x and y only when asked", () => {
        const bare = furniture(recorded([]).ops);
        expect(bare.filter((op) => op.kind === "instances")).toHaveLength(1);
        const full: Row = { ...AXES, props: { ...AXES.props, labels: true, gridStroke: { fill: "#ffffff", weight: 12 }, xLabel: "", yLabel: "", zLabel: "" } };
        const played = play(scene([STAGE, full]));
        played.at(0);
        const own = furniture(sceneOf(played.node("stage")).ops());
        const ruled = own.filter((op) => op.kind === "instances")[1] as Extract<Scene3DOp, { kind: "instances" }>;
        const heights = (ruled.instances as unknown as readonly { position: Vector3 | readonly number[] }[]).map(({ position }) => (Array.isArray(position) ? position[1] : (position as Vector3).y));
        // Where the axes cross: the graph's z = 0, which is the middle of this box.
        expect(new Set(heights)).toEqual(new Set([0]));
        // The crossing and the tipped end go unmarked: x is twice as long, so it is marked every half.
        expect(own.filter((op) => op.kind === "sprite")).toHaveLength(11 + 5 + 3);
    });
});

describe("axes in a scene", () => {
    const meshes = (props: Record<string, unknown>) => {
        const played = play(scene([STAGE, { ...AXES, props: { ...AXES.props, ...props } }]));
        played.at(0);
        return furniture(sceneOf(played.node("stage")).ops())
            .filter((op): op is Extract<Scene3DOp, { kind: "mesh" | "instances" }> => op.kind === "mesh" || op.kind === "instances");
    };

    it("are made of what a mesh is, their ticks too", () => {
        for (const op of meshes({ fill: "#ffcc00", metalness: 1, roughness: 0.2 })) expect(op.material).toMatchObject({ metalness: 1, roughness: 0.2 });
    });

    it("are moved as one with what is in them", () => {
        const played = play(scene([STAGE, { ...AXES, props: { ...AXES.props, y: 3 } }, { id: "ball", type: "sphere3d", parentId: "axes", props: { x: 1 } }]));
        played.at(0);
        const ops = sceneOf(played.node("stage")).ops();
        expect(drawnBy(ops, "axes").position).toMatchObject({ y: 3 });
        expect(drawnBy(ops, "ball").position).toEqual({ x: 0, y: 0, z: 2 });
    });
});

describe("a surface", () => {
    const at = (geometry: ParametricGeometry3D, u: number, v: number): Vector3 => geometry.vertex(u, v) as Vector3;

    it("is a height over the axes' x and y, in their units", () => {
        const { ops } = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "x + y / 2" } }]);
        const geometry = surfaceOf(drawnBy(ops, "s").own);
        // Graph (3, -3, 1.5): x is doubled along the scene's z, y runs along its x, and the height is its y.
        expect(at(geometry, 1, 0)).toEqual({ x: -3, y: 1.5, z: 6 });
        expect(at(geometry, 0.5, 0.5)).toEqual({ x: 0, y: 0, z: 0 });
    });

    it("is held inside the axes where it would leave them, and flat where it has no value", () => {
        const { ops } = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "10 / x" } }]);
        const geometry = surfaceOf(drawnBy(ops, "s").own);
        expect(at(geometry, 0.75, 0.5).y).toBe(2);
        expect(at(geometry, 0.25, 0.5).y).toBe(-2);
        const { ops: holed } = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "sqrt(x)" } }]);
        expect(at(surfaceOf(drawnBy(holed, "s").own), 0, 0.5).y).toBe(0);
    });

    it("is three parts in u and v when written as three", () => {
        const props = { expression: "(u, v, u * v)", uDomain: [0, 2], vDomain: [0, 2] };
        const { ops } = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props }]);
        expect(at(surfaceOf(drawnBy(ops, "s").own), 1, 0.5)).toEqual({ x: 1, y: 2, z: 4 });
    });

    it("bends from one equation into another, the same from a seek", () => {
        const steps: Step[] = [{ type: "morphTo", targetId: "s", args: { expression: "2" } }];
        const rows: Row[] = [{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "0" } }];
        const half = at(surfaceOf(drawnBy(recorded(rows, steps, 0.5).ops, "s").own), 0.5, 0.5);
        expect(half.y).toBeCloseTo(1, 9);
        expect(at(surfaceOf(drawnBy(recorded(rows, steps, 1).ops, "s").own), 0.5, 0.5).y).toBe(2);
    });

    it("re-evaluates only when what it draws changes", () => {
        const rows: Row[] = [{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "a * x" } }];
        const steps: Step[] = [{ type: "paramsTo", targetId: "s", args: { params: { a: 2 } }, at: 1 }];
        const changes = (time: number) => surfaceOf(drawnBy(recorded(rows, steps, time).ops, "s").own).changes;
        expect(changes(0)).toEqual(changes(0.5));
        expect(changes(1.5)).not.toEqual(changes(0));
    });

    describe("painted with a gradient", () => {
        const gradient = [{ type: "linear-gradient", colors: ["#000000", "#ffffff"], start: { x: 0, y: -1 }, end: { x: 0, y: 1 } }];
        const surface = (props: Record<string, unknown>) => {
            const { own } = drawnBy(recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { stroke: [], ...props } }]).ops, "s");
            return (own.find((op) => op.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>).material as unknown as Record<string, unknown>;
        };

        it("lays it over the axes, so one colour is one height on every surface", () => {
            // Half as tall as the axes' z range, from its middle up: the top half of the gradient.
            expect(surface({ expression: "1 + x / 3", fill: gradient })).toMatchObject({ fillSpan: "object", faces: "both", fill: { repeat: [1, 0.5], offset: [0, 0.5] } });
            // The whole range, held at its ends.
            expect(surface({ expression: "x", fill: gradient })).toMatchObject({ fill: { repeat: [1, 1], offset: [0, 0] } });
            // Flat: no height of its own, and still the colour of the height it lies at.
            expect(surface({ expression: "1", fill: gradient })).toMatchObject({ fill: { repeat: [1, 0], offset: [0, 0.75] } });
        });

        it("lays it over the mesh when the material says how", () => {
            const made = surface({ expression: "1 + x / 3", fill: gradient, material: { fillSpan: "side" } });
            expect(made.fillSpan).toBe("side");
            expect((made.fill as { repeat?: unknown }).repeat).toBeUndefined();
        });

        it("leaves a colour alone", () => {
            expect(surface({ expression: "x", fill: "#ff0000" }).fillSpan).toBeUndefined();
        });
    });

    it("draws its lines with its stroke, and none when that is empty", () => {
        const drawn = (props: Record<string, unknown>) =>
            drawnBy(recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "x", meshLines: 4, ...props } }]).ops, "s").own;
        const lined = drawn({ stroke: { fill: "#ff0000", weight: 20 }, opacity: 0.5 });
        const bars = lined.find((op) => op.kind === "instances") as Extract<Scene3DOp, { kind: "instances" }>;
        expect(bars.material).toMatchObject({ fill: [1, 0, 0, 1], opacity: 0.5 });
        expect(lined.find((op) => op.kind === "mesh")).toMatchObject({ material: { polygonOffset: true } });
        for (const none of [{ stroke: [] }, { meshLines: 0 }]) {
            const bare = drawn(none);
            expect(bare.map((op) => op.kind)).toEqual(["mesh"]);
            expect((bare[0] as Extract<Scene3DOp, { kind: "mesh" }>).material).not.toHaveProperty("polygonOffset");
        }
    });

    it("reads what engine 1 called its paint", () => {
        const moved = (props: Record<string, unknown>) => {
            const { props: next, removed } = migrateNodeProps(registry, "surfacePlot3d", props);
            return { next, removed: removed.map((note) => note.prop) };
        };
        expect(moved({ colorScale: ["#000000", "#ffffff"], fill: "#58a6ff", meshColor: "#ff0000", segments: 80, floorShadow: 0 })).toEqual({
            next: { fill: [{ type: "linear-gradient", colors: ["#000000", "#ffffff"], start: { x: 0, y: -1 }, end: { x: 0, y: 1 } }], stroke: [{ fill: "#ff0000", weight: 12 }] },
            removed: ["segments", "floorShadow"],
        });
        expect(moved({ colorScale: [], fill: "#58a6ff" }).next).toEqual({ fill: "#58a6ff" });
        expect(moved({ colorScale: ["#ff0000"] }).next).toEqual({ fill: [{ type: "solid", color: "#ff0000" }] });
    });

    it("declares the textures it is painted with, without sampling its equation", () => {
        const props = { expression: "x", fill: "skin.png", material: { maps: { normal: "bumps.png" } }, meshLines: 6 };
        const { node } = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props }]);
        const meshes = vi.spyOn(Graphics3D.prototype, "mesh");
        expect(imagesDeclared(node("s"))).toEqual(["bumps.png", "skin.png"]);
        expect(meshes).not.toHaveBeenCalled();
    });

    it("carries a point put inside it at its own height", () => {
        const rows: Row[] = [
            { id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "x + y / 2" } },
            { id: "p", type: "plotPoint3d", parentId: "s", props: { x: 1, y: 2, z: -9 } },
            { id: "free", type: "plotPoint3d", parentId: "axes", props: { x: 1, y: 2, z: 1 } },
        ];
        const { ops } = recorded(rows);
        expect(drawnBy(ops, "p").position).toEqual({ x: 2, y: 2, z: 2 });
        expect(drawnBy(ops, "free").position).toEqual({ x: 2, y: 1, z: 2 });
    });

    it("draws nothing outside a graph, or from an equation that will not parse", () => {
        const view: Row = { id: "view", type: "canvas3d", props: { width: 800, height: 600 } };
        const loose = play(scene([view, { id: "s", type: "surfacePlot3d", parentId: "view", props: { expression: "x" } }]));
        loose.at(0);
        const recording = new Scene3D();
        (loose.node("s") as unknown as Node3D).render(recording);
        expect(recording.ops().some((op) => op.kind === "mesh")).toBe(false);
        const broken = recorded([{ id: "s", type: "surfacePlot3d", parentId: "axes", props: { expression: "x +" } }]);
        expect(drawnBy(broken.ops, "s").own).toEqual([]);
    });
});

describe("a space curve", () => {
    const tube = (own: Scene3DOp[]) => {
        const { geometry } = own.find((op) => op.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>;
        return Object.values((geometry as Solid).toJSON().nodes)[0] as unknown as { op: string; points: number[][] };
    };

    it("is a tube through the points of its three parts", () => {
        const props = { expression: "(t, 2t, t / 2)", domain: [0, 1], samples: 4 };
        const { own } = drawnBy(recorded([{ id: "c", type: "curvePlot3d", parentId: "axes", props }]).ops, "c");
        expect(tube(own).op).toBe("tube");
        expect(tube(own).points).toHaveLength(5);
        expect(tube(own).points[4]).toEqual([2, 0.5, 2]);
    });

    it("declares the textures it is painted with", () => {
        const { node } = recorded([{ id: "c", type: "curvePlot3d", parentId: "axes", props: { expression: "(cos(t), sin(t), t)", fill: "skin.png" } }]);
        expect(imagesDeclared(node("c"))).toEqual(["skin.png"]);
    });

    it("is drawn on by its progress", () => {
        const rows: Row[] = [{ id: "c", type: "curvePlot3d", parentId: "axes", props: { expression: "(t, 0, 0)", samples: 10, end: 0 } }];
        const steps: Step[] = [{ type: "progressTo", targetId: "c", args: { end: 1 } }];
        expect(drawnBy(recorded(rows, steps, 0).ops, "c").own).toEqual([]);
        const half = tube(drawnBy(recorded(rows, steps, 0.5).ops, "c").own).points;
        expect(half).toHaveLength(6);
        expect(half[5][2]).toBeCloseTo(1, 9);
    });

    it("leaves out the points it has no value at", () => {
        const props = { expression: "(t, 0, sqrt(t))", domain: [-1, 1], samples: 4 };
        const { own } = drawnBy(recorded([{ id: "c", type: "curvePlot3d", parentId: "axes", props }]).ops, "c");
        expect(tube(own).points).toHaveLength(3);
    });
});

describe("a 3D arrow", () => {
    it("is a shaft and a tip from tail to head, in graph units", () => {
        const props = { tail: { x: 0, y: 0, z: 0 }, head: { x: 0, y: 0, z: 2 }, thickness: 0.05 };
        const { own } = drawnBy(recorded([{ id: "v", type: "vectorArrow3d", parentId: "axes", props }]).ops, "v");
        const [shaft, tip] = own as Extract<Scene3DOp, { kind: "mesh" }>[];
        expect([shapeOf(shaft.geometry), shapeOf(tip.geometry)]).toEqual(["cylinder", "cone"]);
        expect(shaft.transform?.position).toEqual({ x: 0, y: 0.8, z: 0 });
        expect(tip.transform?.position).toEqual({ x: 0, y: 1.8, z: 0 });
    });

    it("moves either end, and draws nothing with no length", () => {
        const rows: Row[] = [{ id: "v", type: "vectorArrow3d", parentId: "axes", props: { head: { x: 0, y: 0, z: 0 } } }];
        const steps: Step[] = [{ type: "endpointsTo", targetId: "v", args: { head: { x: 0, y: 2, z: 0 } } }];
        expect(drawnBy(recorded(rows, steps, 0).ops, "v").own).toEqual([]);
        const [, tip] = drawnBy(recorded(rows, steps, 1).ops, "v").own as Extract<Scene3DOp, { kind: "mesh" }>[];
        expect((tip.transform?.position as Vector3).x).toBeGreaterThan(1.5);
    });
});

describe("3D equations", () => {
    it("read a height, written bare or as z =", () => {
        const bare = parseSurface("x * y");
        const stated = parseSurface("z = x * y");
        expect(bare).toMatchObject({ kind: "height" });
        expect(bare).toBe(parseSurface("x * y"));
        expect(stated).toMatchObject({ kind: "height" });
    });

    it("say why a surface or a curve will not draw", () => {
        expect(surfaceError("")).toBeNull();
        expect(surfaceError("(u, v)")).toMatch(/three parts/);
        expect(surfaceError("y = x")).toMatch(/z =/);
        expect(spaceCurveError("cos(t)")).toMatch(/three parts/);
        expect(spaceCurveError("(cos(t), sin(t), t)")).toBeNull();
        expect(parseSpaceCurve("(t, t, x)")).toBeInstanceOf(Error);
    });

    it("tell a host how to check each kind of equation a property declares", () => {
        const kinds = Object.fromEntries(
            ["functionPlot", "surfacePlot3d", "curvePlot3d", "vectorField"].map((key) => [key, registry.describe(key)!.properties!.expression.kind]),
        );
        expect(kinds).toEqual({
            functionPlot: "equation",
            surfacePlot3d: "surfaceEquation",
            curvePlot3d: "spaceCurveEquation",
            vectorField: "fieldEquation",
        });
        expect(Object.keys(EQUATION_KINDS).sort()).toEqual(Object.values(kinds).sort());
        expect(EQUATION_KINDS.surfaceEquation.params("a * u + v")).toEqual(["a"]);
        expect(EQUATION_KINDS.equation.params("a * u + v")).toEqual(["a", "u", "v"]);
        expect(EQUATION_KINDS.spaceCurveEquation.error("sin(t)")).not.toBeNull();
        const spans = (kind: keyof typeof EQUATION_KINDS, source: string) => EQUATION_KINDS[kind].spans(source).map(({ variable, auto }) => [variable, auto]);
        expect(spans("surfaceEquation", "x * y")).toEqual([["x", "xRange"], ["y", "yRange"]]);
        expect(spans("surfaceEquation", "(u, v, u)")).toEqual([["u", [0, 1]], ["v", [0, 1]]]);
        expect(spans("equation", "sin(x)")).toEqual([["x", "xRange"]]);
        expect(spans("equation", "x = y^2")).toEqual([["y", "yRange"]]);
        expect(spans("equation", "x^2 + y^2 = 4")).toEqual([]);
        expect(spans("equation", "r = theta")).toEqual([["theta", [0, 2 * Math.PI]]]);
    });

    it("take any other name as a named value", () => {
        expect(surfaceParams("a * sin(x) + b * y")).toEqual(["a", "b"]);
        expect(surfaceError("a * sin(x) + b * y")).toBeNull();
    });
});

describe("a 3D plot as a host builds it", () => {
    // The classes set their colour in their constructors, which their descriptions never said: a host started them white.
    it("paints a surface and a curve in the plot colour, unset or from their described default", () => {
        const registry = new Registry({ nodes: NODES });
        for (const [key, Plot] of [["surfacePlot3d", SurfacePlot3d], ["curvePlot3d", CurvePlot3d]] as const) {
            expect(new Plot({}).fill, key).toBe(PLOT_COLOR);
            expect(new Plot({ fill: "red" }).fill, key).toBe("red");
            expect(registry.describe(key)!.properties!.fill.default, key).toBe(PLOT_COLOR);
        }
    });
});

describe("a finish", () => {
    const finish = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }" };
    const meshes = (type: string, props: object) => {
        const { own } = drawnBy(recorded([{ id: "m", type, parentId: "axes", props: { ...props } }]).ops, "m");
        return own.filter((op) => op.kind === "mesh").map((op) => op.material as unknown as Record<string, unknown>);
    };

    it.each([
        ["surfacePlot3d", { expression: "x + y" }, 1],
        ["curvePlot3d", { expression: "(cos(t), sin(t), t)" }, 1],
        ["plotPoint3d", {}, 1],
        ["vectorArrow3d", {}, 2],
    ])("is laid on every solid of %s", (type, props, solids) => {
        const has = (made: Record<string, unknown>[]) => made.filter((m) => JSON.stringify(m).includes("fn finish("));
        const plain = meshes(type, props);
        expect(plain).toHaveLength(solids);
        expect(has(plain)).toHaveLength(0);
        expect(has(meshes(type, { ...props, finish }))).toHaveLength(solids);
        // An outline is a pass of its own.
        expect(meshes(type, { ...props, finish: { ...finish, outline: 2 } })).toHaveLength(solids * 2);
    });

    it("keeps a surface's colours by height", () => {
        const [made] = meshes("surfacePlot3d", { expression: "x + y", fill: [{ type: "linear-gradient", colors: ["#000000", "#ffffff"], start: { x: 0, y: -1 }, end: { x: 0, y: 1 } }], finish });
        expect(made).toMatchObject({ fillSpan: "object", fill: { repeat: [1, 1] } });
    });

    it.each([
        ["surfacePlot3d", { expression: "x + y" }],
        ["curvePlot3d", { expression: "(cos(t), sin(t), t)" }],
        ["plotPoint3d", {}],
        ["vectorArrow3d", {}],
    ])("and a material are changed on %s with materialTo", (type, props) => {
        const steps: Step[] = [{ type: "materialTo", targetId: "m", args: { roughness: 1, coat: { amount: 1 } }, at: 0 }];
        const { own } = drawnBy(recorded([{ id: "m", type, parentId: "axes", props: { ...props, material: { roughness: 0 } } }], steps, 0.5).ops, "m");
        const mesh = own.find((op) => op.kind === "mesh") as Extract<Scene3DOp, { kind: "mesh" }>;
        expect(mesh.material).toMatchObject({ roughness: 0.5, coat: { amount: 0.5 } });
    });
});
