/** The surfaces a GPU program asks about: what each is made of, and where it is as the node that draws the program sees it. */

import { placesOf3D } from "./copies";
import type { Geometry3D, ParametricGeometry3D } from "./geometry";
import type { GpuProgram3D, GpuSurface3D, GpuSurfaceSpec3D } from "./gpu";
import { identity4, invert4, multiply4, transformMatrix4, type Matrix4 } from "./matrix4";
import type { Scene3DOp } from "./scene3d";
import { framed } from "./surface3d";
import type { Transform3D } from "./transform";
import { resolveVector3 } from "./vector3";

/** One mesh, or one model's, of a surface, in the surface's own space. @internal */
export interface SurfacePiece3D {
    readonly geometry?: Geometry3D;
    readonly src?: string;
    readonly at: Matrix4;
}

/** A surface as a scene has it. @internal */
export interface FoundSurface3D {
    readonly name: string;
    readonly part: string;
    readonly pieces: readonly SurfacePiece3D[];
    /** Three rows that take its own space to that of the node that asks, which only turn and move. */
    readonly place: readonly number[];
    /** The same for the same shape. */
    readonly shape: string;
    /** Why there is none, in which case it has no pieces. */
    readonly problem?: string;
}

/** What a surface's place is called among a simulation's uniforms. No uniform has a dot in its name. @internal */
export const SURFACE_PLACE = "surface.";

const NONE: readonly FoundSurface3D[] = [];
const GPU_ONLY = new Set(["gpu", "edges", "wireframe"]);
/** What two moments of one shape may differ by, from rounding. */
const steady = (m: Matrix4): Matrix4 => m.map((v) => Math.round(v * 1e8) / 1e8 || 0) as unknown as Matrix4;

/** @internal */
export function surfaceSpec3D(given: GpuSurface3D): GpuSurfaceSpec3D {
    return "type" in given ? { geometry: given } : given;
}

interface Scope {
    readonly transform: Transform3D | undefined;
    readonly above: Scope | null;
    readonly inner: (Scope | Exclude<Scene3DOp, { kind: "push" | "pop" }>)[];
    world?: Matrix4;
}
const isScope = (of: Scope["inner"][number]): of is Scope => "inner" in of;

interface Tree { readonly length: number; readonly root: Scope; readonly byName: ReadonlyMap<string, Scope> }
const trees = new WeakMap<readonly Scene3DOp[], Tree>();

function treeOf(ops: readonly Scene3DOp[]): Tree {
    const known = trees.get(ops);
    if (known?.length === ops.length) return known;
    const root: Scope = { transform: undefined, above: null, inner: [], world: identity4() }, scopes: Scope[] = [], byName = new Map<string, Scope>();
    let open = root;
    for (const op of ops) {
        if (op.kind === "push") {
            const scope: Scope = { transform: op.transform, above: open, inner: [] };
            open.inner.push(scope);
            scopes.push(scope);
            open = scope;
        } else if (op.kind === "pop") open = open.above ?? root;
        else open.inner.push(op);
    }
    // An id before what an author calls another node.
    for (const name of ["key", "name"] as const) for (const scope of scopes) {
        const called = scope.transform?.[name];
        if (called !== undefined && !byName.has(called)) byName.set(called, scope);
    }
    const tree = { length: ops.length, root, byName };
    trees.set(ops, tree);
    return tree;
}

function worldOf(scope: Scope): Matrix4 {
    if (scope.world) return scope.world;
    const above = worldOf(scope.above!);
    return (scope.world = multiply4(above, transformMatrix4(scope.transform, above)));
}

/** The surfaces of `program` in what `scene` recorded, as node `node` that draws it sees them. @internal */
export function surfacesOf3D(scene: { ops(): readonly Scene3DOp[] }, node: string, program: GpuProgram3D): readonly FoundSurface3D[] {
    const { surfaces } = program.inputs;
    if (!surfaces) return NONE;
    const tree = treeOf(scene.ops()), self = node === "" ? tree.root : tree.byName.get(node) ?? tree.root, back = invert4(worldOf(self));
    return Object.keys(surfaces).map((name): FoundSurface3D => {
        const spec = surfaceSpec3D(surfaces[name]), part = spec.part ?? "";
        const none = (problem: string): FoundSurface3D => ({ name, part, pieces: [], place: [], shape: "", problem });
        const pieces: SurfacePiece3D[] = [];
        let at: Matrix4;
        if (spec.node === undefined) {
            at = transformMatrix4(spec, null);
            if (spec.geometry && GPU_ONLY.has(spec.geometry.type)) return none(`it is a geometry of type "${spec.geometry.type}", whose triangles only the GPU or no one knows. Give a \`Solid\`, a mesh, \`Geo.parametric\` or a model.`);
            pieces.push({ geometry: spec.geometry, src: spec.src, at });
        } else {
            const named = tree.byName.get(spec.node);
            if (!named) return none(`no node here is called "${spec.node}".`);
            if (!back) return none("the node that draws the program has a scale of 0.");
            at = multiply4(back, worldOf(named));
            const gather = (scope: Scope): void => {
                if (scope === self) return;
                for (const of of scope.inner) {
                    if (isScope(of)) { gather(of); continue; }
                    if ((of.kind !== "mesh" && of.kind !== "instances" && of.kind !== "model") || (of.kind !== "model" && GPU_ONLY.has(of.geometry.type))) continue;
                    const world = worldOf(scope), own = multiply4(multiply4(back, world), transformMatrix4(of.transform, world));
                    if (of.kind === "model") pieces.push({ src: of.src, at: own });
                    else for (const place of of.kind === "instances" ? placesOf3D(of.instances) : [undefined]) pieces.push({ geometry: of.geometry, at: place ? multiply4(own, transformMatrix4(place, null)) : own });
                }
            };
            gather(named);
            if (pieces.length === 0) return none(`"${spec.node}" draws nothing with a surface${named === self ? " but what this very node draws" : ""}.`);
        }
        const { frame, meshes: [, ...own] } = framed<{ at: Matrix4 | null; of?: SurfacePiece3D }>([{ at }, ...pieces.map((of) => ({ at: of.at, of }))]);
        const still = own.map((m, i): SurfacePiece3D => ({ ...pieces[i], at: steady(m.at!) })), f = frame ?? identity4();
        return {
            name, part, pieces: still,
            place: [f[0], f[4], f[8], f[12], f[1], f[5], f[9], f[13], f[2], f[6], f[10], f[14]],
            shape: JSON.stringify([part, still.map((p) => [p.src ?? shapeOf(p.geometry!), p.at])]),
        };
    });
}

const shapes = new WeakMap<object, string>();

/** The same for two that look the same as far as a few of their points say: enough to see that a shape changes. */
function shapeOf(g: Geometry3D): string {
    // Written into in place, a mesh's array stays the same one.
    const kept = g.type === "buffer" ? g.revision === undefined ? g.position as object : null : g;
    let known = kept && shapes.get(kept);
    if (!known) {
        known = g.type === "buffer" ? `buffer ${probed(g.position.length, (i) => g.position[i])} ${g.index?.length ?? 0} ${g.revision ?? ""}`
            : g.type === "parametric" ? `parametric ${JSON.stringify(g.segments)} ${parametricShape(g)}` : JSON.stringify(g);
        if (kept) shapes.set(kept, known);
    }
    return known;
}

function probed(length: number, at: (i: number) => number): string {
    const out: number[] = [length];
    for (let k = 0; k < Math.min(length, 97); k++) out.push(Math.fround(at(Math.floor((k * length) / Math.min(length, 97)))));
    return out.join();
}

function parametricShape(g: ParametricGeometry3D): string {
    return probed(64 * 3, (i) => {
        const k = Math.floor(i / 3), { x, y, z } = resolveVector3(g.vertex((k % 8) / 7, Math.floor(k / 8) / 7));
        return [x, y, z][i % 3];
    });
}

/** Whether two programs of one structure ask about the same surfaces. @internal */
export function sameSurfaces3D(a: GpuProgram3D, b: GpuProgram3D): boolean {
    const [of, other] = [a.inputs.surfaces, b.inputs.surfaces];
    if (of === other || !of || !other) return of === other;
    return Object.keys(of).every((name) => {
        const x = surfaceSpec3D(of[name]), y = surfaceSpec3D(other[name] ?? {});
        return x === y || (x.geometry === y.geometry || (!!x.geometry && !!y.geometry && shapeOf(x.geometry) === shapeOf(y.geometry)))
            && JSON.stringify({ ...x, geometry: 0 }) === JSON.stringify({ ...y, geometry: 0 });
    });
}
