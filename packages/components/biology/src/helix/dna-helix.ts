import {
    component3d, Geo, Graphics3D, Types, type Geometry3D, type GpuProgram3D, type NodeOf, type Values,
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

import { FRACTION, SPAN } from "../draw/entries"
import { tables } from "../draw/geometry"
import { CHAIN_FILLS, FLAT, flatColor, inkEntries, inkPasses, inkProgram, inkUniforms, outlineWeight } from "../draw/ink"
import { skin } from "../model/cartoon"

/** Nanometres from one pair to the next. */
const RISE = 0.34
/** Pairs a strand runs on past the last one, and how many of them its rounded end takes. */
const TAIL = 0.6
const DOME = 0.2
/** The longest strand drawn. */
const MOST_PAIRS = 600

const state = {
    /** The bases of one strand, 5' to 3', as letters: `A`, `T`, `G`, `C`, and `U` for RNA. The other strand is worked out. */
    sequence: Types.text("ATGGTGCATCTGACTCCTGAGGAG"),
    fill: Types.fill(CHAIN_FILLS[0], FLAT),
    /** The other strand; empty leaves a single strand, as RNA is. */
    pairFill: Types.fill(CHAIN_FILLS[1], FLAT),
    /** Bases A, T (or U), G and C, in that order. */
    baseFills: Types.palette(["#f2553d", "#f3b73f", "#1f8f86", "#eba0b6"]),
    /** From a flat ladder, at 0, to the helix, at 1. */
    twist: Types.number(1, FRACTION),
    /** The stretch where the two strands stand apart. From 0 the helix unzips from its end; the same value twice is closed. */
    openStart: Types.number(0, FRACTION),
    openEnd: Types.number(0, FRACTION),
    /** Where both strands are cut, along the helix. */
    cut: Types.number(0.5, FRACTION),
    /** How far the cut ends have moved apart, in nanometres; at 0 nothing is cut. */
    gap: Types.number(0, { min: 0, max: 5, step: 0.1, unit: "nm" }),
    ...inkEntries,
    ...SPAN,
}

/**
 * A double helix built from a typed sequence, lying along x: 2 nanometres across, 10.5 pairs to a turn, one scene unit to
 * the nanometre. For a measured one, atoms and all, give `macroMolecule` the structure `1BNA`.
 */
export const DnaHelix = component3d({
    key: "dnaHelix",
    state,
    // It hangs in the air, so a shadow on the ground under it says nothing.
    defaults: { shadow: false },
    commands: {
        fillTo: { args: ["fill"] },
        twistTo: { args: ["twist"] },
        /** Unzip or close a stretch. */
        openTo: { args: ["openStart", "openEnd"] },
        /** Cut both strands, or bring the ends back together with a gap of 0. */
        cutTo: { args: ["gap"] },
        progressTo: { args: ["start", "end"] },
    },
    render: (ctx, s) => ctx.draw(ctx.declaring ? new Graphics3D().sphere({ radius: 1 }) : drawHelix(s)),
})

export type DnaHelix = NodeOf<typeof DnaHelix>

const shared = (ink: string, functions: string) => `
struct Params {
  colors: array<vec4f, 7>, ${ink},
  twist: f32, openStart: f32, openEnd: f32, cut: f32, gap: f32, start: f32, end: f32, pairs: f32, paired: f32,
}
${functions}
/** Pairs the strands take to part over. */
const FORK: f32 = 4.0;
const TURN: f32 = 0.5984;

/** The part of a ramp from 0 to 1 passed by x. */
fn ramped(x: f32) -> f32 { return select(select(x - 0.5, x * x * 0.5, x < 1.0), 0.0, x <= 0.0); }
fn edge_at(open: f32) -> f32 { return -FORK * 0.5 + open * (u.pairs - 1.0 + FORK); }
/** The two ends of the parted stretch, in pairs. */
fn parted_from() -> f32 { return select(edge_at(u.openStart), -100.0, u.openStart <= 0.0); }
fn parted_to() -> f32 { return max(edge_at(u.openEnd), parted_from()); }
fn parted(s: f32) -> f32 {
  return clamp((s - parted_from()) / FORK + 0.5, 0.0, 1.0) - clamp((s - parted_to()) / FORK + 0.5, 0.0, 1.0);
}
/** Pairs still wound between the first and s: parted strands do not turn. */
fn wound(s: f32) -> f32 {
  let a = parted_from(); let b = parted_to();
  let loose = ramped((s - a) / FORK + 0.5) - ramped(-a / FORK + 0.5) - ramped((s - b) / FORK + 0.5) + ramped(-b / FORK + 0.5);
  return s - FORK * loose;
}
/** The angle of the first strand. The helix turns as it unzips, so the fork always opens up and down the picture. */
fn angle_at(s: f32) -> f32 {
  let middle = clamp((max(parted_from(), 0.0) + min(parted_to(), u.pairs - 1.0)) * 0.5, 0.0, u.pairs - 1.0);
  return 1.5708 + (wound(s) - wound(middle)) * TURN * u.twist;
}
fn cut_at() -> f32 { return floor(u.cut * (u.pairs - 1.0)) + 0.5; }
/** How far along x the cut has moved a part. */
fn cut_shift(s: f32) -> f32 { return sign(s - cut_at()) * u.gap * 0.5; }
fn strand_at(s: f32, strand: f32) -> vec3f {
  let open = smoothstep(0.0, 1.0, parted(s));
  // Wound strands stand 220 degrees apart, which is what makes one groove wide and the other narrow.
  let angle = angle_at(s) + strand * mix(3.1416, 3.84, u.twist * (1.0 - open));
  let out = 1.0 + 1.1 * open;
  let x = (s - (u.pairs - 1.0) * 0.5) * ${RISE} + cut_shift(s);
  return vec3f(x, sin(angle) * out, -cos(angle) * out);
}
fn between(s: f32) -> f32 {
  let at = s / max(u.pairs - 1.0, 1.0);
  let soft = min(2.0 / u.pairs, 0.3);
  let last = clamp((u.end * (1.0 + soft) - at) / soft, 0.0, 1.0);
  let first = clamp((at + soft - u.start * (1.0 + soft)) / soft, 0.0, 1.0);
  return smoothstep(0.0, 1.0, last) * smoothstep(0.0, 1.0, first);
}
/** The radius of a strand x short of its end, which is a half ball. */
fn domed(x: f32) -> f32 {
  let left = 1.0 - clamp(x / ${DOME}, 0.0, 1.0);
  return sqrt(max(1.0 - left * left, 0.0));
}
fn there(strand: f32) -> f32 { return select(1.0, u.paired, strand > 0.5); }
`

/** One row a vertex: how far along in pairs, round the strand, and which strand. */
const strandsWgsl = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let row = strands[in.vertex];
  let s = row.x; let strand = row.w;
  let at = strand_at(s, strand);
  // Read on this side of a cut.
  let step = select(0.04, -0.04, s < cut_at());
  let along = normalize((strand_at(s + step, strand) - at) * sign(step));
  let out_from = vec3f(0.0, at.y, at.z);
  let side = normalize(out_from - along * dot(out_from, along));
  let up = cross(along, side);
  let normal = side * row.y + up * row.z;
  let severed = mix(1.0, domed(abs(s - cut_at()) - 0.13), clamp(u.gap * 4.0, 0.0, 1.0));
  let size = 0.135 * between(clamp(s, 0.0, u.pairs - 1.0)) * there(strand) * severed * domed(min(s, u.pairs - 1.0 - s) + ${TAIL});
  v.position = at + normal * select(0.0, size + edge(at, size), size > 0.004);
  // The end of a strand faces along it.
  let past = max(-${(TAIL - DOME).toFixed(2)} - min(s, u.pairs - 1.0 - s), 0.0) / ${DOME};
  v.normal = normalize(normal + along * past * 2.0 * sign(s - u.pairs * 0.5));
  v.uv = vec2f(strand, 0.0);
  v.color = v.position - vec3f(cut_shift(s), 0.0, 0.0);
  return v;
}
fn shade(in: SurfaceIn) -> vec4f { return inked(to_linear(u.colors[u32(in.uv.x + 0.5)].rgb), in.normal, 0.0, in); }
`)

/** One row an instance: which pair, which strand, and the base. */
const basesWgsl = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let row = bases[in.instance];
  let foot = strand_at(row.x, row.y);
  let other = strand_at(row.x, 1.0 - row.y);
  let across = other - foot;
  let along = across / max(length(across), 1e-4);
  let long = min(length(across) * 0.5 - 0.012, 0.93) * between(row.x);
  let side = normalize(cross(vec3f(1.0, 0.0, 0.0), along));
  let up = cross(along, side);
  let size = between(row.x) * there(row.y);
  let half = vec2f(0.15, 0.085) * size;
  let at = foot + along * in.position.z * long;
  let normal = normalize(side * in.normal.x / 0.15 + up * in.normal.y / 0.085 + along * in.normal.z / 0.1);
  v.position = at + side * in.position.x * half.x + up * in.position.y * half.y + normal * select(0.0, edge(at, 0.1 * size), size > 0.02);
  v.normal = normal;
  v.uv = vec2f(row.z, 0.0);
  v.color = v.position - vec3f(cut_shift(row.x), 0.0, 0.0);
  return v;
}
fn shade(in: SurfaceIn) -> vec4f { return inked(to_linear(u.colors[u32(in.uv.x + 0.5)].rgb), in.normal, 0.0, in); }
`)

/** A bar of radius 1 from 0 to 1 along z, its ends rounded shut. */
const BAR: Geometry3D = (() => {
    const around = 16
    const rings = [[0, 0.001, -1], [0, 0.7, -1], [0.05, 1, 0], [0.95, 1, 0], [1, 0.7, 1], [1, 0.001, 1]] as const
    const position: number[] = []
    const normal: number[] = []
    const index: number[] = []
    for (const [z, r, faces] of rings) {
        for (let k = 0; k < around; k++) {
            const [x, y] = [Math.cos((k / around) * Math.PI * 2), Math.sin((k / around) * Math.PI * 2)]
            position.push(x * r, y * r, z)
            normal.push(x * (faces === 0 ? 1 : 0.35), y * (faces === 0 ? 1 : 0.35), faces)
        }
    }
    skin(0, rings.length, around, index)
    return Geo.buffer({ position, normal, index, staticData: true })
})()

const PAIR_OF: Readonly<Record<string, string>> = { A: "T", T: "A", U: "A", G: "C", C: "G" }
const BASE_SLOTS: Readonly<Record<string, number>> = { A: 2, T: 3, U: 3, G: 4, C: 5 }
const UNKNOWN_BASE = 6

/** The letters of a sequence that stand for a base, `N` and the like included; spaces and numbers are how files break lines. */
export function readSequence(text: string): string {
    return text.toUpperCase().replace(/[^A-Z]/g, "").slice(0, MOST_PAIRS)
}

interface HelixModel {
    readonly store: GpuProgram3D<"strands" | "bases", never>
    readonly geometry: Geometry3D
    readonly pairs: number
}

const models = new Map<string, HelixModel>()
const KEPT = 12

function helixModel(sequence: string): HelixModel {
    const found = models.get(sequence)
    if (found) return found
    const pairs = sequence.length
    const [along, around] = [pairs > 200 ? 5 : 8, 12]
    const end = [0, 0.02, 0.07, 0.15, 0.3, 0.55, 1].map((k) => k * DOME - TAIL)
    const between = Array.from({ length: (pairs - 1) * along + 1 }, (_, i) => i / along)
    const rings = [...end, ...between, ...end.map((s) => pairs - 1 - s).reverse()]
    const strands: number[] = []
    const index: number[] = []
    for (const strand of [0, 1]) {
        skin(strands.length / 4, rings.length, around, index)
        for (const at of rings) {
            for (let k = 0; k < around; k++) {
                const angle = (k / around) * Math.PI * 2
                strands.push(at, Math.cos(angle), Math.sin(angle), strand)
            }
        }
    }
    const bases = [...sequence].flatMap((base, i) => [
        i, 0, BASE_SLOTS[base] ?? UNKNOWN_BASE, 0,
        i, 1, BASE_SLOTS[PAIR_OF[base] ?? ""] ?? UNKNOWN_BASE, 0,
    ])
    const position = new Float32Array((strands.length / 4) * 3)
    const model: HelixModel = {
        store: tables({ strands: Float32Array.from(strands), bases: Float32Array.from(bases) }),
        geometry: Geo.buffer({ position, index, staticData: true }),
        pairs,
    }
    models.set(sequence, model)
    if (models.size > KEPT) models.delete(models.keys().next().value as string)
    return model
}

function drawHelix(s: Values<typeof state>): Graphics3D {
    const g3 = new Graphics3D()
    const sequence = readSequence(s.sequence)
    if (sequence.length < 2) return g3
    const { store, geometry, pairs } = helixModel(sequence)
    const pair = flatColor(s.pairFill)
    const bases = [0, 1, 2, 3].map((i) => (s.baseFills.length > 0 ? flatColor(s.baseFills[i % s.baseFills.length]) : flatColor(s.fill)))
    const uniforms = {
        ...inkUniforms(s.stroke, s.shading, s.finish),
        colors: [flatColor(s.fill), pair, ...bases, [0.62, 0.62, 0.62, 1]].flat(),
        twist: s.twist, openStart: Math.min(s.openStart, s.openEnd), openEnd: s.openEnd, cut: s.cut, gap: s.gap, start: s.start, end: s.end,
        pairs, paired: pair[3] > 0,
    }
    const weight = outlineWeight(s.stroke)
    const reach = (pairs * RISE) / 2 + s.gap + 3
    for (const { material, transform } of inkPasses(strandsWgsl(s.finish), { uniforms, buffers: { strands: store.buffers.strands }, reach }, weight)) g3.mesh(geometry, material, transform)
    for (const pass of inkPasses(basesWgsl(s.finish), { uniforms, buffers: { bases: store.buffers.bases }, reach }, weight)) {
        g3.particles({ count: pairs * 2, geometry: BAR, ...pass })
    }
    return g3
}
