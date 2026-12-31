// What a scatter's `near` masks measure to: the outside of other copies, and the surfaces of what a node draws. Asked in the
// space the scatter's own surface is in, so what moves with that surface has nothing placed anew.

import {
    askedSurface, Boxes, invert4, isScatterOf3D, multiply4, placesOf3D, steady, transformMatrix4,
    type BufferGeometry3D, type Geometry3D, type Matrix4, type ScatterMask3D, type ScatterOp3D, type Scene3DOp, type Transform3D,
} from "@motionscript/core";
import type { ModelFile } from "./gltf";
import type { NearTo } from "./scatter";
import { modelMeshes, nameOf, noMesh, numberOf, through, type Drawn, type Say, type Standing } from "./scattered";

const HERE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as unknown as Matrix4;

/** Where the scopes of a scene stand as its ops are gone through, and what each node drew so far. */
export class Scopes {
    private readonly locals: Matrix4[] = [];
    private readonly worlds: Matrix4[] = [HERE];
    private readonly nodes: { depth: number; drew: Drawn[] }[] = [{ depth: 0, drew: [] }];
    private readonly opened: boolean[] = [];

    get world(): Matrix4 { return this.worlds[this.worlds.length - 1]; }

    push(transform: Transform3D | undefined): void {
        const own = transformMatrix4(transform, this.world), node = transform?.key !== undefined;
        this.locals.push(own);
        this.worlds.push(multiply4(this.world, own));
        this.opened.push(node);
        if (node) this.nodes.push({ depth: this.locals.length, drew: [] });
    }

    pop(): void {
        if (this.locals.length === 0) return;
        this.locals.pop();
        this.worlds.pop();
        if (this.opened.pop()) this.nodes.pop();
    }

    private within(depth: number): Matrix4 { return through(this.locals.slice(depth)) ?? HERE; }

    drew(of: Drawn["of"], transform: Transform3D | undefined): void {
        const node = this.nodes[this.nodes.length - 1];
        node.drew.push({ of, at: multiply4(this.within(node.depth), transformMatrix4(transform, this.world)) });
    }

    /** What the nearest node around here draws, this one's own first, as seen from in here. */
    around(): Drawn[] | null {
        const node = this.nodes.findLast((n) => n.drew.length > 0), back = node && invert4(this.within(node.depth));
        return back ? node.drew.map((d) => ({ of: d.of, at: multiply4(back, d.at) })) : null;
    }
}

type Drawable = { op: Extract<Scene3DOp, { kind: "mesh" | "instances" | "model" }>; world: Matrix4; inside: readonly string[] };
type Copies = { op: ScatterOp3D; world: Matrix4; inside: readonly string[]; around: readonly Drawn[] | null };

export interface NearReading {
    mesh(g: Geometry3D): BufferGeometry3D | null;
    model(src: string): ModelFile | null;
    /** Where the copies of another scatter stand, as it is drawn. */
    stand(op: ScatterOp3D, world: Matrix4, around: () => readonly Drawn[] | null, slot: string): Standing | null;
    /** Whether node `id` is in the scene at another time. */
    elsewhen(id: string): boolean;
}

/** All of a scene a `near` mask may name. */
export class Nearby {
    private readonly ids = new Set<string>();
    private readonly drawn: Drawable[] = [];
    private readonly copies: Copies[] = [];
    /** The scatters being placed, each for the one before it. */
    private readonly placing: ScatterOp3D[] = [];
    /** The first of those is waited for by one of the others. */
    private circle = false;

    constructor(ops: readonly Scene3DOp[], private readonly read: NearReading) {
        const scopes = new Scopes(), inside: string[][] = [[]];
        for (const op of ops) {
            const own = inside[inside.length - 1];
            if (op.kind === "push") {
                const names = [op.transform?.key, op.transform?.name].filter((name) => name !== undefined);
                scopes.push(op.transform);
                for (const name of names) this.ids.add(name);
                inside.push(names.length === 0 ? own : [...own, ...names]);
            } else if (op.kind === "pop") {
                scopes.pop();
                if (inside.length > 1) inside.pop();
            } else if (op.kind === "scatter") {
                this.copies.push({ op, world: scopes.world, inside: own, around: op.on ? null : scopes.around() });
            } else if (op.kind === "mesh" || op.kind === "instances" || op.kind === "model") {
                this.drawn.push({ op, world: scopes.world, inside: own });
                if (op.kind === "model" || (op.kind === "mesh" && op.about === undefined)) scopes.drew(op.kind === "model" ? op : op.geometry, op.transform);
            }
        }
    }

    /** Has `op` placed by `place`, whose masks may come back here. */
    placed<T>(op: ScatterOp3D, place: () => T): T {
        this.placing.push(op);
        try { return place(); } finally { this.placing.pop(); }
    }

    private modelOf(src: string): BufferGeometry3D[] {
        const file = this.read.model(src);
        return file ? modelMeshes(file).map((m) => m.mesh) : [];
    }

    /** What `mask` of `asker` measures to, in the space that stands at `world`; `null` where there is nothing. */
    to({ near }: Extract<ScatterMask3D, { near: unknown }>, asker: ScatterOp3D, world: Matrix4, say: Say): NearTo | null {
        const back = invert4(world), named = typeof near === "string" ? `"${near}"` : "another scatter";
        if (!back) return null;
        const copies = this.copies.filter((c) => (typeof near === "string" ? c.inside.includes(near) : isScatterOf3D(c.op, near)));
        const drawn = typeof near === "string" ? this.drawn.filter((d) => d.inside.includes(near) && !("transform" in d.op && d.op.transform?.visible === false)) : [];
        if (copies.length + drawn.length === 0) {
            if (typeof near !== "string") say("near", "A mask is `near` options that no scatter here was given. Give `g.scatter` the very object the mask names, in the same drawing, or name the node of another scatter by its id.");
            else if (this.ids.has(near)) say("near", `A mask is \`near\` ${named}, which draws nothing with a surface.`);
            else if (!this.read.elsewhen(near)) say("near", `A mask is \`near\` ${named}, and no node has that id.`);
            return null;
        }
        const parts: NearTo[] = [];
        for (const { op, world: at, around } of copies) {
            if (op === asker && copies.length + drawn.length > 1) continue;
            if (this.placing.includes(op)) {
                if (op === asker) say("near", "A scatter's mask is `near` itself. For copies of one scatter that keep apart, give it a `spacing`.");
                else if (op === this.placing[0]) this.circle = true;
                continue;
            }
            const first = this.placing.length === 1;
            if (first) this.circle = false;
            const stands = this.placed(op, () => this.read.stand(op, at, () => around, `near|${this.copies.findIndex((c) => c.op === op)}`));
            if (first && this.circle) say("near", `This scatter's mask is \`near\` ${named}, whose own mask waits for this one. The one that is to stand first can't have such a mask: take it away there.`);
            if (stands) parts.push(...toCopies(stands, multiply4(back, stands.frame ? multiply4(at, stands.frame) : at)));
        }
        for (const { op, world: at } of drawn) {
            const own = multiply4(multiply4(back, at), transformMatrix4(op.transform, at));
            const meshes = op.kind === "model" ? this.modelOf(op.src) : noMesh(op.geometry) ? [] : [this.read.mesh(op.geometry)];
            const places = op.kind === "instances" ? placesOf3D(op.instances).map((t) => multiply4(own, transformMatrix4(t, null))) : [own];
            for (const mesh of meshes) if (mesh) for (const place of places) parts.push(toSurface(mesh, place));
        }
        if (parts.length === 0) return null;
        return {
            key: parts.map((p) => p.key).join(),
            far: (x, y, z, reach) => {
                let least = reach;
                for (const p of parts) least = Math.min(least, p.far(x, y, z, Math.max(least, 0)));
                return least;
            },
        };
    }
}

const rounded = (m: Matrix4) => m.map(steady) as unknown as Matrix4;

function toSurface(mesh: BufferGeometry3D, place: Matrix4): NearTo {
    const at = rounded(place), { frame, surface } = askedSurface(mesh, at), into = frame ? invert4(frame)! : HERE;
    return {
        key: `${nameOf(mesh)}@${at.join(" ")}`,
        far: (x, y, z, reach) => {
            const px = into[0] * x + into[4] * y + into[8] * z + into[12], py = into[1] * x + into[5] * y + into[9] * z + into[13], pz = into[2] * x + into[6] * y + into[10] * z + into[14];
            const found = surface.near(px, py, pz, reach);
            const far = found ? Math.sqrt((found.at[0] - px) ** 2 + (found.at[1] - py) ** 2 + (found.at[2] - pz) ** 2) : reach;
            return surface.holds(px, py, pz) ? -far : far;
        },
    };
}

/** What each copy keeps: where it stands, the way up, how far it reaches to its sides and how high. */
const EACH = 8;
const kept = new WeakMap<object, { boxes: Boxes; all: Float64Array }[]>();

/** Each copy as what goes up around the way it stands, as wide as its farthest corner, which is what `spacing` counts from. */
function toCopies({ sets, feet, of }: Standing, place: Matrix4): NearTo[] {
    const at = rounded(place), into = invert4(at);
    if (!into) return [];
    // How much larger things are there than in the space of the copies.
    const scale = Math.cbrt(Math.abs(at[0] * (at[5] * at[10] - at[6] * at[9]) - at[4] * (at[1] * at[10] - at[2] * at[9]) + at[8] * (at[1] * at[6] - at[2] * at[5])));
    let all = kept.get(of);
    if (!all) kept.set(of, (all = sets.flatMap(({ count, data }, i) => {
        if (count === 0) return [];
        const { min, max, wide = Math.sqrt(Math.max(-min[0], max[0]) ** 2 + Math.max(-min[2], max[2]) ** 2) } = feet[i], all = new Float64Array(count * EACH);
        for (let c = 0; c < count; c++) {
            const [x, y, z, size, a, b, d, w] = data.subarray(c * 12, c * 12 + 8);
            all.set([x, y, z, 2 * (a * b - w * d), 1 - 2 * (a * a + d * d), 2 * (b * d + w * a), wide * size, (max[1] - min[1]) * size], c * EACH);
        }
        return [{ all, boxes: new Boxes(count, (c, to) => {
            const o = c * EACH, r = Math.sqrt(all[o + 6] ** 2 + Math.max(all[o + 6], all[o + 7]) ** 2);
            for (let k = 0; k < 3; k++) { to[k] = all[o + k] - r; to[3 + k] = all[o + k] + r; }
        }) }];
    })));
    return all.map(({ all, boxes }, i) => ({
        key: `${numberOf(of)}.${i}@${at.join(" ")}`,
        far: (x, y, z, reach) => {
            const px = into[0] * x + into[4] * y + into[8] * z + into[12], py = into[1] * x + into[5] * y + into[9] * z + into[13], pz = into[2] * x + into[6] * y + into[10] * z + into[14];
            let least = reach / scale;
            boxes.near(px, py, pz, least * least, (c) => {
                const o = c * EACH, dx = px - all[o], dy = py - all[o + 1], dz = pz - all[o + 2], over = dx * all[o + 3] + dy * all[o + 4] + dz * all[o + 5];
                const aside = Math.sqrt(Math.max(dx * dx + dy * dy + dz * dz - over * over, 0)) - all[o + 6], along = Math.max(over - all[o + 7], -over - all[o + 6]);
                least = Math.min(least, aside > 0 || along > 0 ? Math.sqrt(Math.max(aside, 0) ** 2 + Math.max(along, 0) ** 2) : Math.max(aside, along));
                return Math.max(least, 0) ** 2;
            });
            return least * scale;
        },
    }));
}
