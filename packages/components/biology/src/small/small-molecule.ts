import {
    colorOps, component3d, Graphics3D, Types, type NodeOf, type Values,
    // Named so the emitted type reaches these through the sdk, not core.
    type Fill as _Fill,
    type FillResolved as _FillResolved,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
    type Node3D as _Node3D,
    type Node3DProps as _Node3DProps,
    type Stroke as _Stroke,
    type StrokeResolved as _StrokeResolved,
} from "@motionscript/sdk"

import { compoundId } from "../data/catalogue"
import type { Compound } from "../data/format"
import { bioLoader, loadedCompound } from "../data/loader"
import { compoundKey } from "../data/registry"
import { FRACTION, lerpSubject, readSubject, SPAN, subjectSources, type Subject } from "../draw/entries"
import { ballFor, ROD } from "../draw/geometry"
import { FLAT, flatColor, inkEntries, inkPasses, inkProgram, inkUniforms, outlineWeight, type Rgba } from "../draw/ink"
import { compoundLike, compoundModel, ELEMENT_COLORS, METAL_COLOR, type CompoundModel } from "./model"

const state = {
    /** A Protein Data Bank compound code (`CFF`), one of the catalogue's names (`caffeine`), or a name given to `bioRegistry.define`. */
    molecule: Types.custom<string | Subject, Subject>("CFF", { resolve: readSubject, lerp: lerpSubject, kind: "bioCompound" }),
    /** The carbon atoms. The rest keep the colours chemists read them by: oxygen red, nitrogen blue, sulphur yellow. */
    fill: Types.fill("#33406b", FLAT),
    /** The hydrogen atoms; empty leaves them out. */
    hydrogenFill: Types.fill("#fff4e2", FLAT),
    /** From balls and sticks, at 0, to every atom at the size it is, at 1. */
    atoms: Types.number(0, FRACTION),
    ...inkEntries,
    ...SPAN,
}

/**
 * A small molecule: its atoms and the bonds between them. One scene unit is one nanometre, as for `macroMolecule`, so
 * caffeine is 0.8 of a unit across; the node's `scale` fits it to the picture.
 */
export const SmallMolecule = component3d({
    key: "smallMolecule",
    state,
    // It hangs in the air, so a shadow on the ground under it says nothing.
    defaults: { shadow: false },
    load: (loader, s) => {
        for (const id of subjectSources(s.molecule)) loader.task(`bio:${compoundId(id)}`, bioLoader(compoundKey(id)))
    },
    commands: {
        fillTo: { args: ["fill"] },
        /** Change into another molecule: atoms both have slide across, the rest shrink and grow. */
        morphTo: { args: ["molecule"] },
        atomsTo: { args: ["atoms"] },
        /** With `shading: "lit"`: change what it is made of. */
        materialTo: { args: ["roughness", "metalness", "glass"] },
        progressTo: { args: ["start", "end"] },
    },
    render: (ctx, s) => ctx.draw(ctx.declaring ? new Graphics3D().sphere({ radius: 1 }) : drawCompound(s)),
})

export type SmallMolecule = NodeOf<typeof SmallMolecule>

const shared = (ink: string, functions: string) => `
struct Params { colors: array<vec4f, 8>, ${ink}, atoms: f32, start: f32, end: f32, shape: f32, hydrogens: f32 }
${functions}
/** An atom's ball at \`atoms: 0\`, as a part of its true size. */
const BALL: f32 = 0.27;
fn between(at: f32) -> f32 {
  let soft = 0.2;
  let last = clamp((u.end * (1.0 + soft) - at) / soft, 0.0, 1.0);
  let first = clamp((at + soft - u.start * (1.0 + soft)) / soft, 0.0, 1.0);
  return smoothstep(0.0, 1.0, last) * smoothstep(0.0, 1.0, first);
}
fn atom_at(i: u32) -> vec3f { return mix(atoms[i * 3u].xyz, atoms[i * 3u + 1u].xyz, u.shape); }
fn there(i: u32) -> f32 { return select(1.0, u.hydrogens, atoms[i * 3u + 2u].z > 0.5); }
`

const atomsWgsl = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let says = atoms[in.instance * 3u + 2u];
  let full = mix(atoms[in.instance * 3u].w, atoms[in.instance * 3u + 1u].w, u.shape);
  let size = full * mix(BALL, 1.0, u.atoms) * between(says.y) * there(in.instance);
  let at = atom_at(in.instance);
  v.position = at + in.position * select(0.0, size + edge(at, size), size > 0.001);
  v.uv = vec2f(says.x, 0.0);
  v.color = v.position;
  return v;
}
fn painted(in: SurfaceIn) -> vec4f { return vec4f(to_linear(u.colors[u32(in.uv.x + 0.5)].rgb), 0.0); }
`)

const sticksWgsl = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let row = in.instance * 3u;
  let bond = sticks[row]; let across = sticks[row + 1u].xyz; let size = sticks[row + 2u];
  let a = u32(bond.x + 0.5); let b = u32(bond.y + 0.5);
  let near = select(a, b, bond.z > 0.5); let far = select(b, a, bond.z > 0.5);
  let begin = atom_at(near); let finish = atom_at(far);
  let along = normalize(finish - begin);
  let aside = across * mix(size.z, size.w, u.shape);
  // The bond grows out of the end that is there first.
  let grown = between(bond.w);
  let thick = mix(size.x, size.y, u.shape) * there(a) * there(b) * smoothstep(0.0, 0.4, grown);
  let side = normalize(cross(along, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(along.y) > 0.9)));
  let up = cross(along, side);
  let out = side * in.position.x + up * in.position.y;
  let at = begin + along * in.position.z * distance(begin, finish) * 0.5 * grown + aside;
  v.position = at + out * select(0.0, thick + edge(at, thick * 1.6), thick > 0.004);
  v.normal = out;
  v.uv = vec2f(atoms[near * 3u + 2u].x, 0.0);
  v.color = v.position;
  return v;
}
fn painted(in: SurfaceIn) -> vec4f { return vec4f(to_linear(u.colors[u32(in.uv.x + 0.5)].rgb), 0.0); }
`)

const FIXED: readonly Rgba[] = [...ELEMENT_COLORS.map(({ color }) => color), METAL_COLOR].map((color) => colorOps.resolve(color) as Rgba)

function drawCompound(s: Values<typeof state>): Graphics3D {
    const g3 = new Graphics3D()
    const { source, like, blend } = s.molecule
    const to = turned(source, like)
    const from = blend ? turned(blend.from, like) : null
    if (blend && from && to) drawModel(g3, s, compoundModel(from, to), blend.t)
    else if (to ?? from) drawModel(g3, s, compoundModel((to ?? from) as Compound, null), 0)
    return g3
}

function turned(id: string, like: string | undefined): Compound | null {
    const own = loadedCompound(id)
    const other = like === undefined ? null : loadedCompound(like)
    return own && other ? compoundLike(own, other) : own
}

function drawModel(g3: Graphics3D, s: Values<typeof state>, model: CompoundModel, shape: number): void {
    const hydrogen = flatColor(s.hydrogenFill)
    const uniforms = {
        ...inkUniforms(s),
        colors: [flatColor(s.fill), hydrogen, ...FIXED].flat(),
        atoms: s.atoms, start: s.start, end: s.end, shape, hydrogens: hydrogen[3] > 0,
    }
    const { store, radius } = model
    const weight = outlineWeight(s.stroke)
    const reach = radius * 2
    for (const pass of inkPasses(atomsWgsl, s, { uniforms, buffers: { atoms: store.buffers.atoms }, reach }, weight)) {
        g3.particles({ count: model.atoms, geometry: ballFor(model.atoms), ...pass })
    }
    if (model.sticks === 0) return
    for (const pass of inkPasses(sticksWgsl, s, { uniforms, buffers: { atoms: store.buffers.atoms, sticks: store.buffers.sticks }, reach }, weight)) {
        g3.particles({ count: model.sticks, geometry: ROD, ...pass })
    }
}
