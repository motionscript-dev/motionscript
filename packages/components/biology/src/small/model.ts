import type { GpuProgram3D } from "@motionscript/sdk"

import { CARBON, HYDROGEN, isMetal, vanDerWaalsRadius } from "../data/chemistry"
import type { Compound } from "../data/format"
import { tables } from "../draw/geometry"
import { placePoint, superpose, type Point } from "../model/matrix"
import { pointOf } from "../model/residues"

/** Colour slots in the shader: carbon and hydrogen are the author's, the rest what chemists expect. */
export const ELEMENT_COLORS: readonly { readonly elements: readonly number[]; readonly color: string }[] = [
    { elements: [7], color: "#5f8cf0" },
    { elements: [8], color: "#f2553d" },
    { elements: [15], color: "#ff9d3f" },
    { elements: [16], color: "#f6c945" },
    { elements: [9, 17, 35, 53], color: "#1f8f86" },
]
const METAL_SLOT = 2 + ELEMENT_COLORS.length
export const METAL_COLOR = "#8e6fb0"

function slotOf(element: number): number {
    if (element === CARBON) return 0
    if (element === HYDROGEN) return 1
    const i = ELEMENT_COLORS.findIndex(({ elements }) => elements.includes(element))
    return i >= 0 ? i + 2 : isMetal(element) ? METAL_SLOT : 0
}

export interface CompoundModel {
    readonly store: GpuProgram3D<"atoms" | "sticks", never>
    readonly atoms: number
    /** Half bonds: each takes the colour of the atom it leaves. */
    readonly sticks: number
    readonly radius: number
}

const models = new WeakMap<Compound, WeakMap<Compound, CompoundModel>>()

/** What a molecule, or one on its way to another, is drawn from. */
export function compoundModel(from: Compound, to: Compound | null): CompoundModel {
    let held = models.get(from)
    if (!held) models.set(from, (held = new WeakMap()))
    let model = held.get(to ?? from)
    if (!model) held.set(to ?? from, (model = buildModel(from, to ?? from)))
    return model
}

/** For each atom of the first, the atom of the second with its name and element, or `-1`. */
function matchAtoms(a: Compound, b: Compound): number[] {
    return a.atomNames.map((name, i) => {
        const j = b.atomNames.indexOf(name)
        return j >= 0 && b.elements[j] === a.elements[i] ? j : -1
    })
}

const turns = new WeakMap<Compound, WeakMap<Compound, Compound>>()

/** `c` laid over `like` by the atoms they share, or as it is where they share too few to say. */
export function compoundLike(c: Compound, like: Compound): Compound {
    if (c === like) return c
    let held = turns.get(like)
    if (!held) turns.set(like, (held = new WeakMap()))
    let out = held.get(c)
    if (!out) held.set(c, (out = laidOver(c, like)))
    return out
}

function laidOver(c: Compound, like: Compound): Compound {
    // Hydrogens swing freely: they say nothing of how two molecules lie.
    const pairs = matchAtoms(like, c).flatMap((j, i) => (j >= 0 && like.elements[i] !== HYDROGEN ? [[i, j] as const] : []))
    if (pairs.length < 3) return c
    const { placement } = superpose(pairs.flatMap(([, j]) => pointOf(c.positions, j)), pairs.flatMap(([i]) => pointOf(like.positions, i)))
    const positions = new Float32Array(c.positions.length)
    for (let i = 0; i < positions.length; i += 3) placePoint(placement, 0, c.positions, i, positions, i)
    return { ...c, positions }
}

function buildModel(a: Compound, b: Compound): CompoundModel {
    const partner = matchAtoms(a, b)
    const extra = b.atomNames.map((_, j) => j).filter((j) => !partner.includes(j))
    // The molecule's atoms, then those only the second has.
    const atoms = [
        ...partner.map((j, i) => ({ i, j })),
        ...extra.map((j) => ({ i: -1, j })),
    ].map(({ i, j }) => {
        const [c, k] = i >= 0 ? [a, i] : [b, j]
        const element = c.elements[k] as number
        const radius = vanDerWaalsRadius(element)
        return {
            element, i, j,
            from: pointOf(c.positions, k), to: j >= 0 ? pointOf(b.positions, j) : pointOf(c.positions, k),
            radius: i >= 0 ? radius : 0, radiusTo: j >= 0 ? radius : 0,
        }
    })
    const ofFirst = (i: number) => i
    const ofSecond = (j: number) => atoms.findIndex((atom) => atom.j === j)
    const bonds = new Map<string, { a: number; b: number; from: number; to: number }>()
    const list = (c: Compound, place: (i: number) => number, side: "from" | "to") => {
        for (const [p, q, order] of c.bonds) {
            const [x, y] = [place(p), place(q)].sort((m, n) => m - n) as [number, number]
            const bond = bonds.get(`${x}:${y}`) ?? { a: x, b: y, from: 0, to: 0 }
            bond[side] = order
            bonds.set(`${x}:${y}`, bond)
        }
    }
    list(a, ofFirst, "from")
    list(b, ofSecond, "to")

    const neighbours = atoms.map(() => [] as number[])
    for (const bond of bonds.values()) {
        neighbours[bond.a]?.push(bond.b)
        neighbours[bond.b]?.push(bond.a)
    }
    const order = reachedFrom(atoms.map((atom) => atom.from), neighbours)
    const rows = atoms.flatMap((atom, i) => [
        ...atom.from, atom.radius, ...atom.to, atom.radiusTo, slotOf(atom.element), order[i] as number, atom.element === HYDROGEN ? 1 : 0, 0,
    ])
    const sticks = [...bonds.values()].flatMap((bond) => {
        const across = acrossBond(bond.a, bond.b, atoms.map((atom) => atom.from), neighbours)
        const lines = Math.max(bond.from, bond.to)
        const late = Math.max(order[bond.a] as number, order[bond.b] as number)
        return Array.from({ length: lines }, (_, line) => {
            // Where a bond has two or three lines they stand to either side of its middle.
            const aside = (n: number) => (line < n ? (line - (n - 1) / 2) * STICK_GAP : 0)
            const thick = (n: number) => (line < n ? (n > 1 ? STICK_THIN : STICK) : 0)
            return [0, 1].flatMap((half) => [bond.a, bond.b, half, late, ...across, 0, thick(bond.from), thick(bond.to), aside(bond.from), aside(bond.to)])
        }).flat()
    })
    const radius = atoms.reduce((far, atom) => Math.max(far, Math.hypot(...atom.from), Math.hypot(...atom.to)), 0) + 0.2
    return { store: tables({ atoms: Float32Array.from(rows), sticks: Float32Array.from(sticks) }), atoms: atoms.length, sticks: sticks.length / 12, radius }
}

const STICK = 0.02
const STICK_THIN = 0.0125
const STICK_GAP = 0.042

/** How soon each atom is met going out along the bonds from the leftmost one, 0 to 1. */
function reachedFrom(points: readonly Point[], neighbours: readonly (readonly number[])[]): number[] {
    const steps = points.map(() => -1)
    let last = 0
    for (;;) {
        const waiting = points.map((_, i) => i).filter((i) => steps[i] === -1)
        if (waiting.length === 0) break
        const first = waiting.reduce((best, i) => ((points[i] as Point)[0] < (points[best] as Point)[0] ? i : best))
        steps[first] = 0
        for (let queue = [first]; queue.length > 0; ) {
            const i = queue.shift() as number
            for (const j of neighbours[i] ?? []) {
                if (steps[j] !== -1) continue
                steps[j] = (steps[i] as number) + 1
                last = Math.max(last, steps[j] as number)
                queue.push(j)
            }
        }
    }
    return steps.map((step) => (last > 0 ? step / last : 0))
}

/** Which way a double bond's two lines stand apart: in the plane its neighbours lie in. */
function acrossBond(a: number, b: number, points: readonly Point[], neighbours: readonly (readonly number[])[]): Point {
    const minus = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
    const cross = (p: Point, q: Point): Point => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
    const unit = (p: Point): Point => {
        const l = Math.hypot(...p)
        return l > 1e-6 ? [p[0] / l, p[1] / l, p[2] / l] : [0, 0, 0]
    }
    const along = unit(minus(points[b] as Point, points[a] as Point))
    for (const [end, other] of [[a, b], [b, a]] as const) {
        for (const near of neighbours[end] ?? []) {
            if (near === other) continue
            const face = unit(cross(along, minus(points[near] as Point, points[end] as Point)))
            if (Math.hypot(...face) > 0.5) return unit(cross(face, along))
        }
    }
    return unit(cross([0, 0, 1], along)).some((v) => v !== 0) ? unit(cross([0, 0, 1], along)) : [1, 0, 0]
}
