import type { Solid } from "./solid";
import { facesOf, plainShape, shapeRule } from "./shapes";
import type { SolidRecipe, SolidStepData } from "./steps";

/** @internal A solid's steps by name, and what an author calls each. */
export interface FlatSolid {
    recipe: SolidRecipe;
    key: string;
    /** Per node, the steps that lead to it from the finished one: `bevel > from: subtract > cut 2: window (box)`. */
    path(node: string): string;
}

interface Node {
    solid: Solid;
    /** The solid's fields, with other nodes by number. */
    fields: Record<string, unknown>;
    uses: number[];
    times: number;
}

/** The op of a recipe that can't be taken apart, which is kept whole for the modeler to say why. */
export const UNREAD = "recipe";

class Ref {
    constructor(readonly to: number) {}
}

const LOOK = ["part", "uv", "crease"];
const PLACE = ["position", "rotation", "scale", "mirror"];

/** The names of its faces without those of faces it lacks at the moment: a turn that has come round has no ends. */
function facesNow({ op, fields }: Solid): unknown {
    const rule = shapeRule(op), faces = fields.faces as Record<string, unknown>;
    const shape = rule && typeof faces === "object" && faces !== null ? plainShape(op, fields) : null;
    if (!shape) return faces;
    const now = facesOf(shape);
    return Object.fromEntries(Object.entries(faces).filter(([face]) => now.includes(face) || !rule!.faces.includes(face)));
}

/** Equal steps become one, so that they are made once whether or not an author used the same value twice. */
export function flatten(root: Solid): FlatSolid {
    if (root.op === UNREAD) {
        const { type: _, ...recipe } = (root.fields.data ?? {}) as SolidRecipe & { type?: string };
        return { recipe, key: JSON.stringify(recipe), path: (node) => node };
    }
    const nodes: Node[] = [];
    const ids = new Map<Solid, number>();
    const equal = new Map<string, number>();

    const visit = (solid: Solid): number => {
        const known = ids.get(solid);
        if (known !== undefined) return known;
        const uses: number[] = [];
        const walk = (v: unknown): unknown => {
            if (isSolid(v)) {
                uses.push(visit(v));
                return new Ref(uses[uses.length - 1]);
            }
            return Array.isArray(v) && v.some((i) => isSolid(i) || Array.isArray(i)) ? v.map(walk) : v;
        };
        const fields: Record<string, unknown> = {};
        for (const [key, v] of Object.entries(solid.fields)) fields[key] = key === "faces" ? facesNow(solid) : walk(v);
        const text = JSON.stringify([solid.op, fields]);
        let id = equal.get(text);
        if (id === undefined) {
            id = nodes.push({ solid, fields, uses, times: 0 }) - 1;
            equal.set(text, id);
        }
        ids.set(solid, id);
        return id;
    };
    const top = visit(root);
    for (const n of nodes) for (const u of n.uses) nodes[u].times++;

    // A copy that is the only use of a step is that step at another place.
    const settled = new Map<number, number>();
    const settle = (id: number): number => {
        const known = settled.get(id);
        if (known !== undefined) return known;
        const node = nodes[id];
        let out = id;
        if (node.solid.op === "copy" && node.fields.of instanceof Ref) {
            const inner = settle(node.fields.of.to);
            const under = nodes[inner];
            const placed = PLACE.some((k) => under.fields[k] !== undefined);
            // Its own part would take the place of all those inside.
            if (nodes[node.fields.of.to].times === 1 && !placed && !LOOK.some((k) => node.fields[k] !== undefined)) {
                const { of: _, ...more } = node.fields;
                nodes[inner] = { ...under, fields: { ...under.fields, ...more }, solid: node.solid.label === undefined ? under.solid : under.solid.named(node.solid.label) };
                out = inner;
            }
        }
        settled.set(id, out);
        return out;
    };
    for (let id = 0; id < nodes.length; id++) settle(id);

    const names = new Map<number, string>();
    const taken = new Set<string>();
    const out: Record<string, SolidStepData> = {};
    const parents = new Map<string, { of: string; as: string }>();
    const name = (id: number): string => {
        const node = nodes[id];
        const word = node.solid.label ?? node.solid.op;
        let own = word;
        for (let i = 2; taken.has(own); i++) own = `${word}${i}`;
        taken.add(own);
        return own;
    };
    // From the finished one down, so that names count in the order an author reads.
    const queue = [settled.get(top)!];
    names.set(queue[0], name(queue[0]));
    for (let at = 0; at < queue.length; at++) {
        const id = queue[at], own = names.get(id)!, node = nodes[id];
        const refer = (v: unknown, as: string): unknown => {
            if (v instanceof Ref) {
                const to = settled.get(v.to)!;
                if (!names.has(to)) {
                    names.set(to, name(to));
                    parents.set(names.get(to)!, { of: own, as });
                    queue.push(to);
                }
                return names.get(to)!;
            }
            return Array.isArray(v) && v.some((i) => i instanceof Ref || Array.isArray(i)) ? v.map((i, k) => refer(i, `${as} ${k + 1}`)) : v;
        };
        const step: Record<string, unknown> = { op: node.solid.op };
        for (const [key, v] of Object.entries(node.fields)) step[key] = refer(v, key);
        out[own] = step as SolidStepData;
    }

    const recipe: SolidRecipe = { v: 1, root: names.get(settled.get(top)!)!, nodes: out, ...root.whole };
    const called = (n: string) => (out[n] === undefined || n.replace(/\d+$/, "") === out[n].op ? out[n]?.op ?? n : `${n} (${out[n].op})`);
    return {
        recipe,
        key: JSON.stringify(recipe),
        path(node) {
            const steps: string[] = [];
            for (let n: string | undefined = node; n !== undefined; n = parents.get(n)?.of) {
                const as = parents.get(n)?.as;
                steps.unshift(as === undefined || as === "of" ? called(n) : `${as}: ${called(n)}`);
            }
            return steps.join(" > ");
        },
    };
}

function isSolid(v: unknown): v is Solid {
    return typeof v === "object" && v !== null && (v as Solid).type === "solid" && "fields" in v;
}
