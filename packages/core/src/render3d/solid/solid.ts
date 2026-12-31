import type { Vector3Input } from "../vector3";
import { partBox, partsOf, stepBounds } from "./bounds";
import type { Box3 } from "../bounds3d";
import { pathField, pathList, solidTextOf } from "./outline";
import { flatten, UNREAD, type FlatSolid } from "./flatten";
import { sculptEdits, type SculptShape3D } from "./sculpt";
import { isBesideFill } from "../material-table";
import { bevelField, COMMON, facesOf, flatPoint, lineField, NO_LINE, plainShape, segmentsField, shapeRule, SHAPES, vectorField, type PlainShape3D } from "./shapes";
import type {
    Bevel3D, BoxShape3D, CapsuleShape3D, CircleShape3D, ConeShape3D, CylinderShape3D, ExtrudeShape3D, LatheShape3D, LoftShape3D, PlaneShape3D,
    PolyhedronShape3D, RingShape3D, SolidAlongOptions, SolidArg, SolidArrayOptions, SolidAxis, SolidBendOptions, SolidBevelOptions, SolidCutawayOptions,
    SolidData3D, SolidDisplaceOptions, SolidifyOptions, SolidInsetOptions, SolidMirrorOptions, SolidPath, SolidRadialOptions, SolidRecipe,
    SolidSection, SolidShapeOptions, SolidShellOptions, SolidSimplifyOptions, SolidStepOptions, SolidSubdivideOptions, SolidTaperOptions, SolidText,
    SolidTwistOptions, SolidUv, SphereShape3D, SweepShape3D, TorusKnotShape3D, TorusShape3D, TubeShape3D,
} from "./steps";

type Fields = Readonly<Record<string, unknown>>;
type Turned = "side" | "top" | "bottom" | "start" | "end";
type Ends = "side" | "start" | "end";
interface Whole { levels?: readonly number[] }

/** Below 0 these are 0, so that an ease which overshoots draws nothing for a moment and is no mistake. */
const SIZES: ReadonlySet<string> = new Set(["width", "height", "radius", "innerRadius", "cornerRadius", "thickness"]);
const VECTORS: ReadonlySet<string> = new Set(["position", "rotation", "scale", "step", "facing"]);
/** The most each may be. An ease overshoots these as it does a size. */
const TURNS: Readonly<Record<string, number>> = { sweep: 360, latitudeSweep: 180, startLatitude: 180 };
const COUNTS: ReadonlySet<string> = new Set(["count", "octaves", "triangles"]);
/** Where a step names others. */
const USES = ["of", "from", "cut"] as const;
const UNNAMED: Readonly<Record<string, string>> = {};
const READ: ReadonlySet<string> = new Set(["type", "v", "root", "nodes", "levels"]);

/**
 * Something solid, said as the steps that make it: shapes, joined, cut, repeated and worked on. A value: every call
 * gives a new solid and leaves the old one as it was, so any of them can be used again.
 *
 *   const wall = Solid.box({ width: 8, height: 3, depth: 0.3, part: "brick" });
 *   const window = Solid.box({ width: 1.2, height: 1.5, depth: 1, part: "reveal" });
 *   const front = wall
 *       .subtract(window.move([-2.4, 0.2, 0]).array({ count: 3, step: [2.4, 0, 0] }))
 *       .bevel(0.02);
 *
 *   Mesh3D({ geometry: front, fill: "#a4553a", parts: { reveal: { fill: "white" } } })
 *
 * It holds no mesh, only what to do. The renderer builds that when a frame draws it, once for equal steps.
 */
export class Solid {
    readonly type = "solid";
    /** @internal */
    private flat?: FlatSolid;
    private simple?: PlainSolid3D | null;
    private box?: Box3 | null;

    /** @internal Use the makers, such as {@link Solid.box}. */
    constructor(
        /** @internal */
        readonly op: string,
        /** @internal Other solids stand in it as they are. */
        readonly fields: Fields,
        /** @internal */
        readonly label?: string,
        /** @internal */
        readonly whole: Whole = {},
    ) {}

    // Shapes

    static box(o: BoxShape3D & SolidShapeOptions<"right" | "left" | "top" | "bottom" | "front" | "back"> = {}): Solid { return shape("box", o); }
    static sphere(o: SphereShape3D & SolidShapeOptions<Turned> = {}): Solid { return shape("sphere", o); }
    static cylinder(o: CylinderShape3D & SolidShapeOptions<Turned> = {}): Solid { return shape("cylinder", o); }
    static cone(o: ConeShape3D & SolidShapeOptions<Turned> = {}): Solid { return shape("cone", o); }
    static torus(o: TorusShape3D & SolidShapeOptions<Ends> = {}): Solid { return shape("torus", o); }
    static torusKnot(o: TorusKnotShape3D & SolidShapeOptions<"side"> = {}): Solid { return shape("torusKnot", o); }
    static capsule(o: CapsuleShape3D & SolidShapeOptions<"side"> = {}): Solid { return shape("capsule", o); }
    static polyhedron(o: PolyhedronShape3D & SolidShapeOptions<"side"> = {}): Solid { return shape("polyhedron", o); }
    static plane(o: PlaneShape3D & SolidShapeOptions<"front"> = {}): Solid { return shape("plane", o); }
    static circle(o: CircleShape3D & SolidShapeOptions<"front"> = {}): Solid { return shape("circle", o); }
    static ring(o: RingShape3D & SolidShapeOptions<"front"> = {}): Solid { return shape("ring", o); }
    static lathe(o: LatheShape3D & SolidShapeOptions<Turned>): Solid { return shape("lathe", o); }
    static tube(o: TubeShape3D & SolidShapeOptions<Ends>): Solid { return shape("tube", o); }
    static extrude(o: ExtrudeShape3D & SolidShapeOptions<"front" | "back" | "side">): Solid { return shape("extrude", o); }
    static sweep(o: SweepShape3D & SolidShapeOptions<Ends>): Solid { return shape("sweep", o); }
    static loft(o: LoftShape3D & SolidShapeOptions<Ends>): Solid { return shape("loft", o); }
    /** What has no edges to cut: animals, people, bones, fruit, rocks. Forms that flow into each other, then work on their surface, in order. For what starts from a solid, `solid.sculpt(…)`. */
    static sculpt(o: SculptShape3D): Solid { return step("sculpt", o); }

    /** One solid out of all of them. */
    static union(...solids: SolidArg[]): Solid { return combined("union", solids); }
    /** Side by side and not joined: the cheapest, and right for things that only stand next to each other. */
    static group(...solids: SolidArg[]): Solid { return combined("group", solids); }
    /** Only where all of them are. */
    static intersect(...solids: SolidArg[]): Solid { return combined("intersect", solids); }

    /** A step by its recipe name, for one these methods have no word for. A solid may stand anywhere another step is meant. */
    static step(op: string, fields: object = {}): Solid { return shapeRule(op) ? shape(op, fields) : step(op, fields); }

    /** The solid a recipe describes, with the defaults the makers here have. What is wrong in it is said where it is drawn. */
    static from(data: SolidRecipe): Solid {
        const made = new Map<string, Solid | null>();
        // Null where a name leads nowhere, or back to itself.
        const make = (name: string): Solid | null => {
            const known = made.get(name);
            if (known !== undefined) return known;
            made.set(name, null);
            const node: unknown = Object.hasOwn(data.nodes, name) ? data.nodes[name] : null;
            if (typeof node !== "object" || node === null || typeof (node as Fields).op !== "string") return null;
            const { op, name: stray, ...given } = node as Fields & { op: string };
            const fields: Record<string, unknown> = given;
            for (const key of USES) {
                const v = fields[key];
                const list = (Array.isArray(v) ? v : [v]).map((n) => (typeof n === "string" ? make(n) : n));
                if (list.includes(null)) return null;
                if (v !== undefined) fields[key] = Array.isArray(v) ? list : list[0];
            }
            const { op: as, fields: own } = shapeRule(op) ? shape(op, fields) : step(op, fields);
            const solid = new Solid(as, stray === undefined ? own : { ...own, name: stray }, name);
            made.set(name, solid);
            return solid;
        };
        const right = data?.v === 1 && typeof data.nodes === "object" && data.nodes !== null && Object.keys(data).every((key) => READ.has(key));
        const root = right ? make(data.root) : null;
        if (!root) return new Solid(UNREAD, { data });
        return new Solid(root.op, root.fields, root.label, data.levels !== undefined ? { levels: data.levels } : {});
    }

    // Combining

    /** Joins these to it. */
    union(...solids: SolidArg[]): Solid { return joined(this, "union", solids); }
    /** Cuts these out of it. The faces a cut leaves are the cutter's: its part and its texture. Let a cutter reach past the surface it cuts. */
    subtract(...cutters: SolidArg[]): Solid {
        const cut = listed(cutters) as Solid[];
        if (cut.length === 0) return this;
        if (this.op === "subtract" && this.isBare()) return new Solid("subtract", { from: this.fields.from, cut: [...this.fields.cut as Solid[], ...cut] }, undefined, this.whole);
        return new Solid("subtract", { from: this, cut }, undefined, this.whole);
    }
    /** Keeps only what lies in all of these too. */
    intersect(...solids: SolidArg[]): Solid { return joined(this, "intersect", solids); }
    /** Stands these beside it, not joined. */
    group(...solids: SolidArg[]): Solid { return joined(this, "group", solids); }

    // Repeating

    /** It and its reflection. To only flip it, use the `mirror` option of a step. */
    mirror(o: SolidAxis | SolidMirrorOptions): Solid { return this.then("mirror", typeof o === "string" ? { axis: o } : o); }
    /** Copies in a row. */
    array({ centered, ...o }: SolidArrayOptions): Solid {
        const row = this.then("array", o), step = vectorField(o.step);
        const n = Math.max(0, Math.floor(o.count + 1e-9) - 1) / 2;
        return centered && n > 0 && Array.isArray(step) ? row.move(step.map((v) => 0 - v * n) as [number, number, number]) : row;
    }
    /** Copies around an axis. Move it away from the axis first. */
    radial(o: number | SolidRadialOptions): Solid { return this.then("radial", typeof o === "number" ? { count: o } : o); }
    /** Copies along a line. */
    along(o: SolidAlongOptions): Solid { return this.then("along", { ...o, points: lineField(o.points, o.closed === true) }); }

    // Placing

    /** Moves it, from where it is. */
    move(by: Vector3Input): Solid {
        const by3 = vectorField(by), at = this.place("position", [0, 0, 0]);
        return this.placed({ position: !Array.isArray(at) ? at : Array.isArray(by3) ? at.map((v, i) => v + by3[i]) : by3 });
    }
    /** Turns it about the origin, in degrees. */
    rotate(by: Vector3Input): Solid {
        const free = this.fields.position === undefined && this.fields.rotation === undefined;
        return (free ? this : this.copied()).placed({ rotation: vectorField(by) });
    }
    /** Scales it from the origin; below 0 it mirrors. */
    scale(by: Vector3Input): Solid {
        const by3 = vectorField(by);
        if (!Array.isArray(by3) || !Array.isArray(this.place("scale", [])) || !Array.isArray(this.place("position", []))) return this.copied().placed({ scale: by3 });
        if (this.fields.rotation !== undefined && !(by3[0] === by3[1] && by3[1] === by3[2])) return this.copied().placed({ scale: by3 });
        const scale = this.place("scale", [1, 1, 1]).map((v, i) => v * by3[i]);
        return this.placed({ scale, ...(this.fields.position !== undefined && { position: this.place("position", [0, 0, 0]).map((v, i) => v * by3[i]) }) });
    }

    // How it looks

    /** Names the surfaces inside that have no name yet, for `parts` to give a material to. */
    part(name: string): Solid { return this.fields.part === undefined ? this.looking({ part: name }) : this; }
    uv(uv: SolidUv): Solid { return this.looking({ uv }); }
    /** Smooth over edges that turn by less than so many degrees. */
    crease(angle: number): Solid { return this.looking({ crease: angle }); }
    /** What an issue calls this step. */
    named(name: string): Solid { return new Solid(this.op, this.fields, name, this.whole); }

    // Edges, faces and form

    /** Eases its sharp edges; a number is the width. Nothing real is without. */
    bevel(o: number | SolidBevelOptions): Solid { return this.then("bevel", typeof o === "number" ? { width: o } : o); }
    /** Steps its flat faces in, or out, and leaves a rim. */
    inset(o: SolidInsetOptions): Solid { return this.then("inset", o); }
    /** Hollows it out; a number is the wall. */
    shell(o: number | SolidShellOptions): Solid { return this.then("shell", typeof o === "number" ? { thickness: o } : o); }
    /** Makes a flat or open surface solid. */
    solidify(o: number | SolidifyOptions): Solid { return this.then("solidify", typeof o === "number" ? { thickness: o } : o); }
    /** Rounds a coarse form, like a cushion out of a box; a number is `levels`. */
    subdivide(o: number | SolidSubdivideOptions = {}): Solid { return this.then("subdivide", typeof o === "number" ? { levels: o } : o); }
    bend(o: SolidBendOptions): Solid { return this.then("bend", o); }
    twist(o: number | SolidTwistOptions): Solid { return this.then("twist", typeof o === "number" ? { angle: o } : o); }
    /** Makes it narrower, or wider, toward one end. */
    taper(o: number | SolidTaperOptions): Solid { return this.then("taper", typeof o === "number" ? { factor: o } : o); }
    /** Moves its surface by noise: rock, bark, hammered metal. */
    displace(o: SolidDisplaceOptions): Solid { return this.then("displace", o); }
    simplify(o: SolidSimplifyOptions): Solid { return this.then("simplify", o); }
    /** Works on it as {@link Solid.sculpt} does, starting from what it is: chips on its edges (`mask: Mask.edges()`), a weld in its creases, carving, dents. Its parts stay. It needs a closed solid, and leaves no textures. */
    sculpt(o: SculptShape3D): Solid { return this.then("sculpt", o); }

    // The whole model

    /** @internal Simpler versions for farther away, as shares of the triangles. The renderer picks none of them yet. */
    levels(shares: readonly number[]): Solid { return new Solid(this.op, this.fields, this.label, { ...this.whole, levels: shares }); }

    /** Cuts it open to look inside. The faces the cut leaves are the part `"cut"`. */
    cutaway(o: SolidCutawayOptions = {}): Solid {
        const { axis = "x", at = 0, flip = false, part = "cut" } = o;
        const box = this.bounds;
        if (!box) return this;
        const k = (["x", "y", "z"] as const).indexOf(axis);
        if (k < 0) return this.mirror({ axis }).named("cutaway");
        const lo = [box.min.x, box.min.y, box.min.z], hi = [box.max.x, box.max.y, box.max.z];
        const slack = Math.max(...hi.map((v, i) => v - lo[i]), 1e-6) * 0.05;
        const from = lo.map((v) => v - slack), to = hi.map((v) => v + slack);
        if (flip) to[k] = at;
        else from[k] = at;
        if (from[k] >= to[k]) return this;
        const [width, height, depth] = to.map((v, i) => v - from[i]);
        return this.subtract(Solid.box({ width, height, depth, position: to.map((v, i) => (v + from[i]) / 2) as [number, number, number], part, name: "cutaway" }));
    }

    // As data

    /** Its steps as plain JSON. */
    get recipe(): SolidRecipe { return this.flattened().recipe; }
    /** @internal The recipe as text: equal solids have an equal key. */
    get key(): string { return this.flattened().key; }
    toJSON(): SolidData3D { return { type: "solid", ...this.recipe }; }
    /** @internal */
    flattened(): FlatSolid { return (this.flat ??= flatten(this)); }

    /** A box around it in its own space, never too small. Null where it makes nothing. */
    get bounds(): Box3 | null { return this.box !== undefined ? this.box : (this.box = stepBounds(this)); }
    /** A box around what is called `part` in it, as near as its steps tell without making it. Null where nothing is. */
    boundsOf(part: string): Box3 | null { return partBox(this, part); }
    /** Every name `parts` of its mesh may use. */
    get partNames(): readonly string[] { return partsOf(this); }

    /** @internal The shape it is, where it is only one and nothing was done to it but placing and naming; else null. */
    plain(): PlainSolid3D | null { return this.simple !== undefined ? this.simple : (this.simple = this.asPlain()); }
    private asPlain(): PlainSolid3D | null {
        if (this.whole.levels !== undefined) return null;
        const places: Fields[] = [];
        let part: string | undefined, s: Solid = this;
        for (;;) {
            const { fields } = s;
            if (fields.part !== undefined) part = fields.part as string;
            if (fields.position !== undefined || fields.rotation !== undefined || fields.scale !== undefined || fields.mirror !== undefined) places.push(fields);
            if (s.op !== "copy") break;
            for (const key in fields) if (key !== "of" && (key === "faces" || !COMMON[key]?.(fields[key]))) return null;
            if (!((s = fields.of as Solid) instanceof Solid)) return null;
        }
        const shape = plainShape(s.op, s.fields);
        if (!shape) return null;
        const faces = (s.fields.faces ?? UNNAMED) as Readonly<Record<string, string>>;
        if (faces !== UNNAMED && Object.keys(faces).some((f) => !SHAPES[s.op].faces.includes(f))) return null;
        return { shape, places, part, faces };
    }

    /** @internal A plain shape with each face named outright, so that the modeler keeps them apart as the renderer does. */
    faced(): Solid {
        const plain = this.plain();
        if (!plain) return this;
        const name = (s: Solid): Solid => new Solid(s.op, s.op === "copy"
            ? { ...s.fields, of: name(s.fields.of as Solid) }
            : { ...s.fields, faces: Object.fromEntries(facesOf(plain.shape).map((f) => [f, plain.faces[f] ?? plain.part ?? f])) }, s.label, s.whole);
        return name(this);
    }

    /** @internal Whether it has letters, which only a host with fonts can turn into outlines. */
    get texts(): readonly (SolidText & { fontFamily: string })[] {
        const out: (SolidText & { fontFamily: string })[] = [];
        for (const node of Object.values(this.recipe.nodes ?? {})) {
            const sections = Array.isArray(node?.sections) ? node.sections as SolidSection[] : [];
            for (const path of [node?.path, ...sections.map((s) => s?.path)]) {
                if (path !== undefined) for (const p of pathList(path)) out.push(...[solidTextOf(p) ?? []].flat());
            }
        }
        return out;
    }

    /** With another place. What is costly to make is wrapped, so that it is still made once. */
    private placed(fields: Fields): Solid {
        const own = shapeRule(this.op) !== undefined || this.op === "copy";
        return own ? new Solid(this.op, { ...this.fields, ...fields }, this.label, this.whole) : new Solid("copy", { of: this, ...fields }, undefined, this.whole);
    }
    private copied(): Solid { return new Solid("copy", { of: this }, undefined, this.whole); }
    /** On what is placed and not on its placing, where it would take the place of all looks inside. */
    private looking(fields: Fields): Solid {
        if (this.op !== "copy") return new Solid(this.op, { ...this.fields, ...fields }, this.label, this.whole);
        const of = this.fields.of as Solid;
        return new Solid("copy", { ...this.fields, of: fields.part === undefined ? of.looking(fields) : of.part(fields.part as string) }, this.label, this.whole);
    }
    private then(op: string, fields: object): Solid { return step(op, { of: this, ...fields }, this.whole); }
    private place(key: "position" | "scale", unset: readonly number[]): readonly number[] {
        const v = this.fields[key];
        return v === undefined || !(shapeRule(this.op) || this.op === "copy") ? unset : vectorField(v as Vector3Input);
    }
    /** @internal Nothing on it but what it combines. */
    isBare(): boolean {
        return this.label === undefined && Object.keys(this.fields).every((k) => (USES as readonly string[]).includes(k));
    }
}

/** @internal A {@link PlainShape3D} with where it lies (each inside the next) and what its faces are called. */
export interface PlainSolid3D {
    shape: PlainShape3D;
    places: readonly Pick<SolidStepOptions, "position" | "rotation" | "scale" | "mirror">[];
    part: string | undefined;
    faces: Readonly<Record<string, string>>;
}

/** @internal Every name `parts` of a plain shape's mesh may use. With `ever`, also those of faces it lacks at the moment, such as the two ends of a turn that is whole. */
export function plainNames({ shape, part, faces }: PlainSolid3D, ever = false): readonly string[] {
    const own = ever ? SHAPES[shape.op].faces : facesOf(shape);
    return part === undefined && faces === UNNAMED ? own : [...new Set(own.map((f) => faces[f] ?? part ?? f))];
}

function step(op: string, given: object, whole?: Whole): Solid {
    const bag = given as Fields, fields: Record<string, unknown> = {};
    for (const key in bag) if (key !== "name" && bag[key] !== undefined) fields[key] = key === "edits" ? sculptEdits(bag[key]) : stepField(key, bag[key]);
    return new Solid(op, fields, bag.name as string | undefined, whole);
}

const notBelow0 = (v: unknown) => (typeof v === "number" ? Math.max(0, v) : v);

function stepField(key: string, v: unknown): unknown {
    if (typeof v === "number") return SIZES.has(key) ? Math.max(0, v) : COUNTS.has(key) ? Math.max(0, Math.floor(v + 1e-9)) : VECTORS.has(key) ? vectorField(v) : v;
    if (VECTORS.has(key)) return vectorField(v as Vector3Input);
    return SIZES.has(key) && Array.isArray(v) ? v.map(notBelow0) : v;
}

/** @internal A shape by its name. `given` may hold more, which is not among the words it `takes`. In one pass, as a component makes all of its shapes each frame. */
export function shape(op: string, given: object, takes?: ReadonlySet<string>): Solid {
    const rule = SHAPES[op], bag = given as Fields;
    const own: Record<string, unknown> = { ...rule.unset };
    for (const key in bag) {
        const v = bag[key];
        if (v === undefined || key === "name" || (takes && (!takes.has(key) || isBesideFill(key, v)))) continue;
        if (key === "segments") {
            if (rule.segments) own.segments = segmentsField(rule.segments, v as number);
        } else if (key === "depth") own.depth = notBelow0(v);
        else if (key in TURNS) own[key] = typeof v === "number" ? Math.min(TURNS[key], Math.max(0, v)) : v;
        else if (key === "path") own.path = pathField(v as SolidPath, Array.isArray(bag.segments) ? bag.segments[0] : bag.segments);
        else if (key === "points") own.points = op === "lathe" && Array.isArray(v) ? v.map(flatPoint) : lineField(v, bag.closed === true);
        else if (key === "sections") own.sections = Array.isArray(v) ? v.map(sectionField) : v;
        else if (key === "bevel") {
            const b = bevelField(v as number | Bevel3D);
            if (b !== undefined) own.bevel = b;
        } else own[key] = stepField(key, v);
    }
    nearest(op, own);
    if (op === "tube" && Array.isArray(own.radius)) return tapered(own, bag.name as string | undefined);
    return new Solid(op, own, bag.name as string | undefined);
}

/** A tube with a radius at each end: a circle moved along the same line, whose size changes. */
function tapered(tube: Record<string, unknown>, name: string | undefined): Solid {
    const { radius, segments, ...own } = tube;
    const [from, to, ...more] = radius as unknown[];
    // The modeler has the words for what is wrong.
    if (more.length > 0 || typeof from !== "number" || typeof to !== "number" || !(from >= 0 && to >= 0)) return new Solid("tube", tube, name);
    const [along, around] = Array.isArray(segments) ? segments as (number | undefined)[] : [];
    const sides = typeof around === "number" && around >= 3 ? around : AROUND;
    // A sweep starts at its full size, so a point there is only nearly one.
    const start = Math.max(from, to / 1000);
    return new Solid("sweep", {
        ...own, smooth: true, path: { circle: start, segments: around ?? AROUND }, endScale: start === 0 ? 1 : to / start,
        ...(along !== undefined && { segments: along }),
        // A sweep turns hard edges where few sides meet, and a tube is round however few it has.
        ...(sides < 16 && own.crease === undefined && { crease: Math.min(80, 360 / sides + 10) }),
    }, name ?? "tube");
}
/** As many as a tube of one radius has. */
const AROUND = 8;

/** Moves what an ease can bring past where a shape can be made to the nearest that can. */
function nearest(op: string, own: Record<string, unknown>): void {
    if (op === "torus") {
        const { radius, thickness } = own as { radius: number; thickness: number };
        if (radius > 0 && thickness > radius * MOST_THICKNESS) own.thickness = radius * MOST_THICKNESS;
    } else if (op === "ring") {
        // The same ring, said the other way around.
        if ((own.innerRadius as number) > (own.radius as number)) [own.radius, own.innerRadius] = [own.innerRadius, own.radius];
    } else if (op === "torusKnot") {
        const { windings } = own;
        if (Array.isArray(windings)) own.windings = windings.map((w: unknown) => (typeof w === "number" ? Math.min(100, Math.max(1, Math.round(w))) : w));
    } else if (op === "lathe") {
        const { points } = own;
        // A point, or a line on the axis: nothing for a moment, as a size of 0 is.
        const still = Array.isArray(points) && points.length > 1 && points.every((p: unknown) => Array.isArray(p) && p.every(Number.isFinite));
        if (still && ((points as number[][]).every((p) => p[0] === 0) || (points as number[][]).every((p) => String(p) === String(points[0])))) [own.points, own.sweep] = [[[0, 0], [1, 0]], 0];
    } else if (own.points === NO_LINE) {
        // A line of no length: nothing for a moment, as a size of 0 is.
        own.points = [[0, 0, 0], [0, 1, 0]];
        own[op === "tube" ? "radius" : "path"] = op === "tube" ? 0 : { circle: 0 };
        delete own.closed;
    }
}
/** A ring this thick leaves no hole anybody sees. */
const MOST_THICKNESS = 0.999;

function sectionField(s: unknown): unknown {
    if (typeof s !== "object" || s === null) return s;
    const { path, position, rotation, scale, ...more } = s as SolidSection;
    return {
        ...more,
        ...(path !== undefined && { path: pathField(path) }),
        ...(position !== undefined && { position: vectorField(position) }),
        ...(rotation !== undefined && { rotation: vectorField(rotation) }),
        ...(scale !== undefined && { scale: vectorField(scale) }),
    };
}

function listed(solids: readonly SolidArg[]): Solid[] {
    return solids.flatMap((s): Solid[] => {
        if (Array.isArray(s)) return listed(s);
        // One a document holds is as good as one made here.
        return !s ? [] : [(s as Solid | SolidData3D).type === "solid" ? solidOf(s as Solid) : s as Solid];
    });
}

/** Of nothing, nothing; of one, that one. */
function combined(op: "union" | "group" | "intersect", solids: readonly SolidArg[]): Solid {
    const of = listed(solids);
    if (of.length === 0) return new Solid("box", { width: 0, height: 0, depth: 0 }, "nothing");
    return of.length === 1 && of[0] instanceof Solid ? of[0] : new Solid(op, { of });
}

/** `a.union(b).union(c)` is one step of three, however long it goes on. */
function joined(a: Solid, op: "union" | "group" | "intersect", solids: readonly SolidArg[]): Solid {
    const more = listed(solids);
    if (more.length === 0) return a;
    const of = a.op === op && a.isBare() ? [...a.fields.of as Solid[], ...more] : [a, ...more];
    return new Solid(op, { of }, undefined, a.whole);
}

/** The solid a geometry of type `"solid"` is, built or as a document holds it. */
export function solidOf(geometry: Solid | SolidData3D): Solid {
    if ("fields" in geometry) return geometry;
    let made = fromData.get(geometry);
    if (!made) fromData.set(geometry, (made = Solid.from(geometry)));
    return made;
}
const fromData = new WeakMap<object, Solid>();
