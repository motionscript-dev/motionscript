// Solids on their way to the renderer: a plain shape as its numbers, which the renderer makes itself, anything more
// as the mesh the modeler made of it. Also which material each named part of a mesh gets.

import {
    placedMatrix, plainNames, resolveMaterialShorthand3D, solidOf, SOLID_FACES,
    type BufferGeometry3D, type Geometry3D, type Material3D, type MaterialParts3D, type PlainShape3D, type PlainSolid3D, type SolidOutlineData,
} from "@motionscript/core";

/** The writer's words, as far as shapes need them. */
interface Words {
    u(v: number): void;
    f(v: number | undefined): void;
}

const bytes = new TextEncoder();

/** Its length in bytes, then UTF-8 packed four to a word. */
export function writeText(w: Words, text: string): void {
    const b = bytes.encode(text);
    w.u(b.length);
    for (let i = 0; i < b.length; i += 4) w.u(b[i] | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16) | ((b[i + 3] ?? 0) << 24));
}

export function writeParts(w: Words, parts: NonNullable<BufferGeometry3D["parts"]>): void {
    w.u(parts.length);
    for (const p of parts) {
        w.u(p.start);
        w.u(p.count);
        writeText(w, p.name);
    }
}

/** What the modeler made of a solid. Its arrays never change, and equal solids share one. */
export interface SolidMesh extends BufferGeometry3D {
    readonly solid: string;
}

type ShapeOf<K extends PlainShape3D["op"]> = Extract<PlainShape3D, { op: K }>;
const KIND: Record<PlainShape3D["op"], number> = {
    box: 0, sphere: 1, plane: 2, cylinder: 3, torus: 5, torusKnot: 6, circle: 7, ring: 8, capsule: 10, polyhedron: 11, lathe: 12, tube: 13, extrude: 18,
};
const each = (w: Words, of: readonly number[]) => of.forEach((v) => w.f(v));
const counts = (w: Words, of: readonly number[]) => of.forEach((v) => w.u(v));
const flag = (w: Words, on: boolean) => w.u(on ? 1 : 0);

/** The numbers of each shape, as `read_shape` (crates/render3d/src/scene.rs) reads them. */
const WRITE: { [K in PlainShape3D["op"]]: (w: Words, s: ShapeOf<K>) => void } = {
    box: (w, s) => { each(w, s.size); w.f(s.cornerRadius); counts(w, s.segments); },
    sphere: (w, s) => { each(w, s.radius); counts(w, s.segments); each(w, s.turn); each(w, s.latitude); flag(w, s.capped); },
    plane: (w, s) => { each(w, s.size); counts(w, s.segments); },
    cylinder: (w, s) => { each(w, [s.top, s.bottom, s.height]); counts(w, s.segments); each(w, s.turn); flag(w, s.capped); },
    torus: (w, s) => { each(w, [s.radius, s.thickness]); counts(w, s.segments); each(w, s.turn); flag(w, s.capped); },
    torusKnot: (w, s) => { each(w, [s.radius, s.thickness]); counts(w, s.segments); each(w, s.windings); },
    circle: (w, s) => { w.f(s.radius); w.u(s.segments); each(w, s.turn); },
    ring: (w, s) => { each(w, [s.radius, s.inner]); counts(w, s.segments); each(w, s.turn); },
    capsule: (w, s) => { each(w, [s.radius, s.height]); counts(w, s.segments); },
    polyhedron: (w, s) => { counts(w, [s.shape, s.detail]); w.f(s.radius); },
    lathe: (w, s) => {
        flag(w, s.smooth);
        counts(w, [s.steps, s.segments]);
        each(w, s.turn);
        flag(w, s.capped);
        w.u(s.points.length);
        s.points.forEach((p) => each(w, p));
    },
    tube: (w, s) => {
        flag(w, s.closed);
        w.u(0);
        flag(w, s.capped);
        counts(w, s.segments);
        w.f(s.radius);
        w.u(s.points.length);
        s.points.forEach((p) => each(w, p));
    },
    extrude: (w, s) => {
        w.f(s.depth);
        flag(w, s.bevel !== null);
        if (s.bevel) {
            each(w, [s.bevel.size, s.bevel.thickness, s.bevel.offset]);
            w.u(s.bevel.segments);
        }
        w.u(s.outline.length);
        s.outline.forEach((o) => writeOutline(w, o));
    },
};

function writeOutline(w: Words, o: SolidOutlineData): void {
    if ("points" in o) {
        w.u(0);
        flag(w, o.smooth);
        w.u(o.segments);
        w.u(o.points.length);
        o.points.forEach((p) => each(w, p));
    } else if ("circle" in o) {
        w.u(1);
        each(w, o.circle);
        w.u(o.segments);
    } else {
        w.u(2);
        each(w, o.rect);
        w.f(o.cornerRadius);
        w.u(o.segments);
    }
}

export function writePlain(w: Words, { shape, places, part, faces }: PlainSolid3D): void {
    const at = placedMatrix(places);
    const renamed = Object.entries(faces);
    w.u(KIND[shape.op]);
    w.u((at ? 1 : 0) | (part !== undefined ? 2 : 0) | (renamed.length > 0 ? 4 : 0));
    (WRITE[shape.op] as (w: Words, s: PlainShape3D) => void)(w, shape);
    if (at) for (let c = 0; c < 4; c++) each(w, [at[c * 4], at[c * 4 + 1], at[c * 4 + 2]]);
    if (part !== undefined) writeText(w, part);
    if (renamed.length > 0) {
        w.u(renamed.length);
        for (const [face, name] of renamed) {
            w.u((SOLID_FACES as readonly string[]).indexOf(face));
            writeText(w, name);
        }
    }
}

/** The names `parts` of a mesh of `g` may use; null where a geometry can't have any. `ever`: with those of faces a plain shape lacks only at the moment. */
export function partNames(g: Geometry3D, ever = false): readonly string[] | null {
    if (g.type === "buffer") return [...new Set((g.parts ?? []).filter((p) => p.name !== "" && p.count > 0).map((p) => p.name))];
    if (g.type !== "solid") return null;
    const plain = solidOf(g).plain();
    return plain && plainNames(plain, ever);
}

/** What to say of a name nothing has. A shape's own names for its faces are only there while it is one shape. */
export function namesHave(name: string, names: readonly string[], solid: boolean): string {
    const has = names.length === 0 ? "It has no named parts." : `It has ${names.map((n) => `"${n}"`).join(", ")}.`;
    if (!solid || !(SOLID_FACES as readonly string[]).includes(name)) return has;
    return `${has} A shape's faces lose their own names at the first step after it: name the face where the shape is made, as in \`Solid.box({ faces: { ${name}: "${name}" } })\`.`;
}

/** What a part says of itself over what the mesh is made of. */
export function partMaterial(base: Material3D, part: MaterialParts3D[string]): Material3D {
    if (part.material !== undefined) return resolveMaterialShorthand3D(part) as Material3D;
    const { type, ...own } = resolveMaterialShorthand3D(part) as Material3D;
    // A colour takes the place of a picture and the other way around.
    const under = part.fill === undefined ? base : { ...base, color: undefined, map: undefined };
    const lit = type === "standard" && part.unlit !== false;
    return { ...under, ...own, type: lit ? base.type : type } as Material3D;
}

/** A list of materials by face, as three has it, by the names of the faces. */
const LISTED: Partial<Record<PlainShape3D["op"], readonly (readonly string[])[]>> = {
    box: [["right"], ["left"], ["top"], ["bottom"], ["front"], ["back"]], cylinder: [["side"], ["top"], ["bottom"]], extrude: [["front", "back"], ["side"]],
};

/** What a mesh is made of, and what each named part of it is instead. */
export function meshMaterials(g: Geometry3D, material: Material3D | readonly Material3D[], parts: MaterialParts3D | undefined): { base: Material3D; parts: [string, Material3D][] } {
    if (!Array.isArray(material)) {
        const base = material as Material3D;
        return { base, parts: Object.entries(parts ?? {}).map(([name, p]) => [name, partMaterial(base, p)]) };
    }
    const list = material as readonly Material3D[];
    const names = LISTED[(g.type === "solid" ? solidOf(g).plain()?.shape.op : undefined) ?? "sphere"] ?? [];
    return {
        base: list[0] ?? { type: "standard" },
        parts: names.flatMap((of, i) => of.map((name): [string, Material3D] => [name, list[i] ?? { type: "basic", visible: false } as Material3D])),
    };
}
