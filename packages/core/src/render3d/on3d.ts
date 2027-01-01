/** Things that stand on others: where a scene's `on` puts them, worked out once all of it is recorded. */

import type { RenderIssue } from "@/render/render-issue";
import { placesOf3D } from "./copies";
import type { BufferGeometry3D, Geometry3D } from "./geometry";
import { applyMatrix4, identity4, invert4, multiply4, transformMatrix4, type Matrix4 } from "./matrix4";
import type { Scene3DOp } from "./scene3d";
import { askedSurface, type SurfacePoint } from "./surface3d";
import type { Transform3D } from "./transform";
import { lerpVector3, resolveVector3, type Quaternion, type Vector3Input } from "./vector3";

/**
 * What a thing stands on: a node by its id, a geometry in the space its own `position` is in, or a model's file. It goes
 * straight down (or up) from its `position` until its own lowest point touches.
 */
export interface On3D {
    /** A node by its id or `key`: all that it and its children draw, but what stands on it. */
    node?: string;
    geometry?: Geometry3D;
    /** A glTF/GLB file. */
    src?: string;
    /** Only this named part of it. */
    part?: string;
    /** The way to it, looked along both ways. Default `[0, -1, 0]`; `null` is whichever point is nearest. */
    dir?: Vector3Input | null;
    /** 0 leans with the surface, 1 keeps the turn it was given. Default 0. */
    upright?: number;
    /** How deep it is set in, in metres. Default 0. */
    sink?: number;
}

/** The triangles a host has, at rest; `null` for what isn't there. @internal */
export interface Meshes3D {
    /** `parts` for one whose faces are asked for by name. */
    geometry(geometry: Geometry3D, parts: boolean): BufferGeometry3D | null;
    model(src: string): readonly BufferGeometry3D[] | null;
}

type Vec = readonly [number, number, number];
const DOWN: Vec = [0, -1, 0];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vec): Vec | null => { const l = Math.sqrt(dot(v, v)); return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null; };
/** `v` turned and scaled by `m`, not moved. */
const turned = (m: Matrix4, [x, y, z]: Vec): Vec => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
/** What `m` takes along `v`, asked of its own space: `v` times `m`. */
const asked = (m: Matrix4, [x, y, z]: Vec): Vec => [m[0] * x + m[1] * y + m[2] * z, m[4] * x + m[5] * y + m[6] * z, m[8] * x + m[9] * y + m[10] * z];

/** The shortest turn that takes one way to another. */
function turnTo(a: Vec, b: Vec): Quaternion {
    const w = 1 + dot(a, b);
    if (w < 1e-9) {
        const side = unit(Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [a[2], 0, -a[0]])!;
        return { x: side[0], y: side[1], z: side[2], w: 0 };
    }
    const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0], l = Math.sqrt(x * x + y * y + z * z + w * w);
    return { x: x / l, y: y / l, z: z / l, w: w / l };
}

/** The turn of a matrix whose three axes are at right angles and of length 1. */
function quaternionOf(m: Matrix4): Quaternion {
    const [a, b, c, , d, e, f, , g, h, i] = m;
    const q = a + e + i > 0 ? [f - h, g - c, b - d, a + e + i + 1]
        : a > e && a > i ? [1 + a - e - i, d + b, g + c, f - h]
            : e > i ? [d + b, 1 + e - a - i, h + f, g - c] : [g + c, h + f, 1 + i - a - e, b - d];
    const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return { x: q[0] / l, y: q[1] / l, z: q[2] / l, w: q[3] / l };
}

const farthest = new WeakMap<object, { way: Vec; least: number }>();

/** How far along `way` the first of a mesh's corners comes. The last answer is kept, as most things don't turn. */
function leastAlong(mesh: BufferGeometry3D, way: Vec): number {
    const p = mesh.position, known = farthest.get(p);
    if (known && mesh.revision === undefined && known.way.every((v, k) => v === way[k])) return known.least;
    let least = Infinity;
    for (let i = 0; i < p.length; i += 3) least = Math.min(least, p[i] * way[0] + p[i + 1] * way[1] + p[i + 2] * way[2]);
    farthest.set(p, { way, least });
    return least;
}

type Drawable = Exclude<Scene3DOp, { kind: "push" | "pop" | "light" | "camera" }>;

interface Scope {
    readonly above: Scope | null;
    /** Where its op is; -1 for the scene itself. */
    readonly at: number;
    readonly transform: Transform3D | undefined;
    readonly inner: (Scope | { readonly at: number; readonly op: Drawable })[];
    /** Being worked out, for what waits for it to see. */
    busy: boolean;
    settled?: Transform3D | undefined;
    world?: Matrix4;
}

const isScope = (of: Scope["inner"][number]): of is Scope => "inner" in of;
const onOf = (t: Transform3D | undefined): On3D | undefined => t?.on ?? undefined;
const GPU_ONLY = new Set(["gpu", "edges", "wireframe"]);

/**
 * `ops` with everything that stands on something put there and its `on` gone. What waits for a mesh that isn't here yet keeps its
 * `on`, and is drawn at its `position` until then. @internal
 */
export function settleOn3D(ops: readonly Scene3DOp[], meshes: Meshes3D, say: (issue: RenderIssue) => void): Scene3DOp[] {
    const root: Scope = { above: null, at: -1, transform: undefined, inner: [], busy: false, world: identity4() }, byName = new Map<string, Scope>(), scopes: Scope[] = [], own: { scope: Scope; at: number; op: Drawable }[] = [];
    let open = root;
    ops.forEach((op, at) => {
        if (op.kind === "push") {
            const scope: Scope = { above: open, at, transform: op.transform, inner: [], busy: false };
            open.inner.push(scope);
            scopes.push(scope);
            open = scope;
        } else if (op.kind === "pop") open = open.above ?? root;
        else if (op.kind !== "light" && op.kind !== "camera") {
            open.inner.push({ at, op });
            own.push({ scope: open, at, op });
        }
    });

    // An id before what an author calls another node.
    for (const name of ["key", "name"] as const) for (const scope of scopes) {
        const called = scope.transform?.[name];
        if (called !== undefined && !byName.has(called)) byName.set(called, scope);
    }

    const placed = new Map<number, Transform3D>(), busy = new Set<number>();
    const read = new Map<object, BufferGeometry3D | null>();
    const meshOf = (g: Geometry3D, parts = false): BufferGeometry3D | null => {
        if (GPU_ONLY.has(g.type)) return null;
        const known = parts ? undefined : read.get(g);
        if (known !== undefined) return known;
        const mesh = meshes.geometry(g, parts);
        if (!parts) read.set(g, mesh);
        return mesh;
    };

    const worldOf = (scope: Scope): Matrix4 => {
        if (scope.world) return scope.world;
        const above = worldOf(scope.above!), at = multiply4(above, transformMatrix4(settled(scope), above));
        // What waits for itself is not where it will be, nor is anything in it.
        if (!scope.busy && scope.above!.world) scope.world = at;
        return at;
    };

    /** The meshes drawn in `scope` that `takes` lets in, each with where it is in the space `into` leads to. */
    type Piece = { mesh: BufferGeometry3D; at: Matrix4 };
    const piecesOf = (op: Drawable, world: Matrix4, parts: boolean): Piece[] | "waits" => {
        if ((op.kind !== "mesh" && op.kind !== "instances" && op.kind !== "model") || op.transform?.visible === false) return [];
        const at = multiply4(world, transformMatrix4(op.transform, world));
        const all = op.kind === "model" ? meshes.model(op.src) : [meshOf(op.geometry, parts)];
        if (op.kind !== "model" && GPU_ONLY.has(op.geometry.type)) return [];
        if (!all || all.some((m) => !m)) return "waits";
        const places = op.kind === "instances" ? placesOf3D(op.instances).map((t) => multiply4(at, transformMatrix4(t, null))) : [at];
        return places.flatMap((place) => all.map((mesh) => ({ mesh: mesh!, at: place })));
    };

    /** What `on` names, in the space that stands at `parent`. `self`: whose `on` it is. */
    const surfaceOf = (on: On3D, parent: Matrix4, self: number, tell: (message: string) => void): Piece[] | "waits" | null => {
        const parts = !!on.part;
        if (on.node === undefined) {
            if (on.geometry && GPU_ONLY.has(on.geometry.type)) { tell(`it is \`on\` a geometry of type "${on.geometry.type}", whose triangles only the GPU or no one knows. Give a \`Solid\`, a mesh, \`Geo.parametric\` or a model.`); return null; }
            const all = on.geometry ? [meshOf(on.geometry, parts)] : on.src ? meshes.model(on.src) : null;
            if (!on.geometry && !on.src) { tell("its `on` names nothing. Give it a `node` by its id, a `geometry` or a model's `src`."); return null; }
            return !all || all.some((m) => !m) ? "waits" : all.map((mesh) => ({ mesh: mesh!, at: identity4() }));
        }
        const named = byName.get(on.node), back = invert4(parent);
        if (!named) { tell(`it is \`on\` "${on.node}", and no node here has that id.`); return null; }
        if (!back) return null;
        const pieces: Piece[] = [];
        let waits = false, circle = false, itself = false;
        const gather = (scope: Scope) => {
            if (scope.at === self) { itself = true; return; }
            if (scope.busy) { circle = true; return; }
            if (scope.transform?.visible === false) return;
            let world: Matrix4 | null = null;
            for (const of of scope.inner) {
                if (of.at === self) { itself = true; continue; }
                const theirs = onOf(isScope(of) ? of.transform : of.op.transform);
                if (theirs?.node === on.node) continue;
                if (busy.has(of.at)) { circle = true; return; }
                if (isScope(of)) { gather(of); continue; }
                world ??= worldOf(scope);
                if (scope.busy) { circle = true; return; }
                const placed = theirs ? { ...of.op, transform: settledOp(of.op, of.at, scope) } as Drawable : of.op;
                const found = piecesOf(placed, multiply4(back, world), parts);
                if (found === "waits") waits = true;
                else pieces.push(...found);
            }
        };
        for (let above = named.above; above; above = above.above) circle ||= above.busy && above.at !== self;
        gather(named);
        if (waits) return "waits";
        if (circle) { tell(`it is \`on\` "${on.node}", which stands on it in turn. One of the two has to stand by itself.`); return null; }
        if (pieces.length === 0) {
            tell(itself ? `it is \`on\` "${on.node}", which draws nothing else.` : `it is \`on\` "${on.node}", which draws nothing with a surface, or is hidden.`);
            return null;
        }
        return pieces;
    };

    /** `given` put on what its `on` names. `holds`: the meshes that are to touch, in the thing's own space. */
    const stand = (given: Transform3D, on: On3D, parent: Matrix4, self: number, holds: () => Piece[] | "waits", node: string | undefined): Transform3D => {
        const { on: _, ...still } = given;
        if (given.visible === false) return still;
        const tell = (message: string) => say({ kind: "data", feature: "3d:on", message: `This stays where its \`position\` puts it: ${message}`, ...(node !== undefined && { nodeId: node }) });
        const surface = surfaceOf(on, parent, self, tell);
        if (surface === "waits") return given;
        if (!surface) return still;
        const away = on.dir === null ? null : unit(on.dir === undefined ? DOWN : vec(on.dir));
        if (on.dir !== null && !away) { tell("the `dir` of its `on` has no length. Give a way to look, as in `[0, -1, 0]`."); return still; }
        const from = vec(given.position), named = on.part ? surface.filter(({ mesh }) => mesh.parts?.some((p) => p.name === on.part)) : surface;
        if (named.length === 0) { tell(`nothing it is \`on\` is called "${on.part}".`); return still; }
        const met = away ? along(named, from, away, on.part) : nearest(named, from, on.part);
        if (!met) { tell(`nothing of what it is \`on\` lies along \`[${away!.join(", ")}]\` from there, either way. Move it over the surface, or give another \`dir\`.`); return still; }

        const own = transformMatrix4({ ...still, position: met.at }, parent), share = Math.min(Math.max(on.upright ?? 0, 0), 1), rest: Vec = away ? [-away[0], -away[1], -away[2]] : [0, 1, 0];
        const up = unit([0, 1, 2].map((k) => met.up[k] * (1 - share) + rest[k] * share) as unknown as Vec) ?? rest;
        const turn = given.lookAt === undefined ? turnTo(rest, up) : { x: 0, y: 0, z: 0, w: 1 }, tilt = transformMatrix4({ quaternion: turn }, null), off = away ? up : met.up;
        const pieces = holds();
        if (pieces === "waits") return given;
        // Asked of the thing before it leans, each mesh in its own space.
        const way = asked(own, asked(tilt, off));
        let lowest = Infinity;
        for (const { mesh, at } of pieces) lowest = Math.min(lowest, leastAlong(mesh, asked(at, way)) + dot([at[12], at[13], at[14]], way));
        const by = (Number.isFinite(lowest) ? -lowest : 0) - (on.sink ?? 0);
        const position = { x: met.at[0] + off[0] * by, y: met.at[1] + off[1] * by, z: met.at[2] + off[2] * by };
        if (given.lookAt !== undefined) return { ...still, position };
        return { ...still, position, quaternion: quaternionOf(multiply4(tilt, transformMatrix4({ rotation: given.rotation, quaternion: given.quaternion }, null))) };
    };

    /** What is drawn in `scope` and stands by itself, in the space it draws in. */
    const holdsOf = (scope: Scope): Piece[] | "waits" => {
        const out: Piece[] = [];
        const gather = (of: Scope, at: Matrix4): boolean => of.inner.every((inner) => {
            const t = isScope(inner) ? inner.transform : inner.op.transform;
            if (onOf(t) || t?.visible === false) return true;
            if (isScope(inner)) return gather(inner, multiply4(at, transformMatrix4(t, null)));
            const pieces = piecesOf(inner.op, at, false);
            return pieces !== "waits" && (out.push(...pieces), true);
        });
        return gather(scope, identity4()) ? out : "waits";
    };

    function settled(scope: Scope): Transform3D | undefined {
        const on = onOf(scope.transform);
        if (!on || scope.busy) return scope.transform;
        if ("settled" in scope) return scope.settled;
        scope.busy = true;
        const done = stand(scope.transform!, on, worldOf(scope.above!), scope.at, () => holdsOf(scope), scope.transform!.key);
        scope.busy = false;
        return (scope.settled = done);
    }

    function settledOp(op: Drawable, at: number, scope: Scope): Transform3D | undefined {
        const on = onOf(op.transform), known = placed.get(at);
        if (!on || known) return known ?? op.transform;
        if (busy.has(at)) return op.transform;
        busy.add(at);
        const done = stand(op.transform!, on, worldOf(scope), at, () => piecesOf({ ...op, transform: undefined } as Drawable, identity4(), false), nodeOf(scope));
        busy.delete(at);
        placed.set(at, done);
        return done;
    }

    const out = [...ops];
    for (const scope of scopes) if (onOf(scope.transform)) out[scope.at] = { kind: "push", transform: settled(scope) };
    for (const { scope, at, op } of own) {
        if (onOf(op.transform)) out[at] = { ...op, transform: settledOp(op, at, scope) } as Scene3DOp;
    }
    return out;
}

function nodeOf(scope: Scope | null): string | undefined {
    for (let at = scope; at; at = at.above) if (at.transform?.key !== undefined) return at.transform.key;
    return undefined;
}

const vec = (v: Vector3Input | undefined): Vec => { const { x, y, z } = resolveVector3(v); return [x, y, z]; };

type Met = SurfacePoint & { far: number };
const rigid = (frame: Matrix4 | null, met: Met): Met => {
    if (!frame) return met;
    const { x, y, z } = applyMatrix4(frame, { x: met.at[0], y: met.at[1], z: met.at[2] });
    return { far: met.far, at: [x, y, z], up: [...turned(frame, met.up)] };
};

/** What the line through `from` meets nearest, either way: a side turned against it before a back. The way up there is against `way`. */
function along(pieces: readonly { mesh: BufferGeometry3D; at: Matrix4 }[], from: Vec, way: Vec, part?: string): Met | null {
    let best: Met | null = null, against = false;
    for (const { mesh, at } of pieces) {
        const { frame, surface } = askedSurface(mesh, at, part), back = frame && invert4(frame)!;
        const met = surface.along(back ? moved(back, from) : from, back ? turned(back, way) : way);
        if (!met || (best && (against !== met.against ? against : Math.abs(met.far) >= Math.abs(best.far)))) continue;
        // On the line to the last digit, so that only what `way` moves moves.
        best = { ...rigid(frame, met), at: [from[0] + way[0] * met.far, from[1] + way[1] * met.far, from[2] + way[2] * met.far] };
        against = met.against;
    }
    if (best && dot(best.up, way) > 0) best = { ...best, up: [-best.up[0], -best.up[1], -best.up[2]] };
    return best;
}

function nearest(pieces: readonly { mesh: BufferGeometry3D; at: Matrix4 }[], from: Vec, part?: string): Met | null {
    let best: Met | null = null;
    for (const { mesh, at } of pieces) {
        const { frame, surface } = askedSurface(mesh, at, part), p = frame ? moved(invert4(frame)!, from) : from;
        const met = surface.near(p[0], p[1], p[2], best?.far);
        if (!met) continue;
        const far = Math.sqrt((met.at[0] - p[0]) ** 2 + (met.at[1] - p[1]) ** 2 + (met.at[2] - p[2]) ** 2);
        if (!best || far < best.far) best = rigid(frame, { ...met, far });
    }
    return best;
}

const moved = (m: Matrix4, [x, y, z]: Vec): Vec => { const p = applyMatrix4(m, { x, y, z }); return [p.x, p.y, p.z]; };

/** Between two on the same thing how it stands moves; to another it changes at the end. @internal */
export function lerpOn3D(from: On3D | undefined, to: On3D | undefined, t: number): On3D | undefined {
    const same = from && to && from.node === to.node && from.geometry === to.geometry && from.src === to.src && from.part === to.part && from.dir !== null && to.dir !== null;
    if (!same) return t < 1 ? from : to;
    const mix = (a = 0, b = 0) => a + (b - a) * t;
    return {
        ...to, upright: mix(from.upright, to.upright), sink: mix(from.sink, to.sink),
        ...((from.dir ?? to.dir) && { dir: lerpVector3(resolveVector3(from.dir ?? DOWN), resolveVector3(to.dir ?? DOWN), t) }),
    };
}
