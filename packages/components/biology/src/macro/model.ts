import type { Geometry3D, GpuProgram3D } from "@motionscript/sdk"
import { Geo } from "@motionscript/sdk"

import { isMetal, vanDerWaalsRadius } from "../data/chemistry"
import type { Structure, StructureChain } from "../data/format"
import { ballFor, tables } from "../draw/geometry"
import { burial } from "../model/burial"
import { gapLimit, jointOf, rung, RUNG_RINGS, skin, sweep, type Detail, type Joint, type Strand, type Swept } from "../model/cartoon"
import { matchStructures } from "../model/match"
import { centroid, placePoint, type Point } from "../model/matrix"
import { beadsOf, flatten, placed, pointOf, residueName } from "../model/residues"

/** More atoms than this, copies counted, and each residue is one bead. */
const MOST_ATOMS = 40_000
/** The most atoms two structures may have between them to change into each other atom by atom. */
const MOST_MOVING = 60_000
/** From this many parts on, a structure builds part by part rather than along its chains. */
const MANY_PIECES = 20

/** Colour slots in the shader: the chains' own, then what is not a chain. */
export const CHAIN_SLOTS = 12
export const LIGAND_SLOT = 12
export const ION_SLOT = 13
/** Added to a slot the author has picked out, and again for one residue on its own: a ribbon hides it, so its atoms show. */
export const PICKED = 32
export const SHOWN = 64

/** Everything one structure, or one on its way to another, is drawn from. */
export interface Model {
    readonly store: GpuProgram3D<"atoms" | "ribbon" | "chains" | "copies", never>
    readonly copies: number
    /** Balls to a copy; the first `carried` are ligands and single residues picked out, which show with the ribbon too. */
    readonly balls: number
    readonly carried: number
    readonly ball: Geometry3D
    readonly carriedBall: Geometry3D
    readonly ribbon: Geometry3D | null
    /** From the middle to the farthest atom, in nanometres. */
    readonly radius: number
    /** Whether it is built part by part. */
    readonly pieces: boolean
}

/** `B`, `B:6`, `A:50-60` or `HEM`: a chain, part of one, or a residue by its name. */
export interface Highlight {
    readonly name: string
    readonly from: number
    readonly to: number
}

export function readPicks(value: string | readonly string[] | null | undefined): string[] {
    const list = typeof value === "string" ? value.split(",") : (value ?? [])
    return list.map((item) => String(item).trim())
}

function parsePicks(picks: readonly string[]): Highlight[] {
    return picks.flatMap((text) => {
        const found = /^([\w-]+?)(?::(-?\d+)(?:-(-?\d+))?)?$/.exec(text)
        if (!found) return []
        const from = found[2] === undefined ? -Infinity : Number(found[2])
        return [{ name: (found[1] as string).toUpperCase(), from, to: found[3] === undefined ? (found[2] === undefined ? Infinity : from) : Number(found[3]) }]
    })
}

function picked(picks: readonly Highlight[], s: Structure, chain: StructureChain, r: number): number {
    if (picks.length === 0) return 0
    const number = s.residueNumbers[r] as number
    const name = residueName(s, r).toUpperCase()
    const own = picks.filter((pick) => {
        const ownChain = chain.kind !== "ligand" && chain.id.toUpperCase() === pick.name
        return (ownChain || (pick.name.length > 1 && name === pick.name)) && number >= pick.from && number <= pick.to
    })
    if (own.length === 0) return 0
    return chain.kind !== "ligand" && own.some((pick) => pick.from === pick.to) ? PICKED + SHOWN : PICKED
}

const models = new WeakMap<Structure, Map<string, { to: Structure | null; model: Model }>>()
/** Models kept for one structure: its highlights, and the shapes it changes to. */
const KEPT = 6

export function modelOf(from: Structure, to: Structure | null, highlight: readonly string[]): Model {
    let held = models.get(from)
    if (!held) models.set(from, (held = new Map()))
    const key = `${to?.id ?? ""}|${highlight.join(",")}`
    const found = held.get(key)
    if (found && found.to === to) return found.model
    const model = buildModel(from, to, parsePicks(highlight))
    held.delete(key)
    held.set(key, { to, model })
    if (held.size > KEPT) held.delete(held.keys().next().value as string)
    return model
}

/** Whether two structures are small and alike enough for one to bend into the other; otherwise one shrinks as the other grows. */
export function canMorph(from: Structure, to: Structure): boolean {
    const size = (s: Structure) => (s.elements.length * s.copies.length) / 12
    return from.detail === "atoms" && to.detail === "atoms" && size(from) + size(to) <= MOST_MOVING && laidOver(from, to) !== null
}

interface Pairing {
    readonly from: Structure
    readonly to: Structure
    readonly match: NonNullable<ReturnType<typeof matchStructures>>
}

const pairings = new WeakMap<Structure, WeakMap<Structure, Pairing | { none: true }>>()

/** Both written out in full, the second turned to lie over the first. */
function laidOver(from: Structure, to: Structure): Pairing | null {
    let held = pairings.get(from)
    if (!held) pairings.set(from, (held = new WeakMap()))
    let pairing = held.get(to)
    if (!pairing) {
        const [a, b] = [flatten(from), flatten(to)]
        const match = matchStructures(a, b)
        held.set(to, (pairing = match ? { from: a, to: placed(b, match.placement), match } : { none: true }))
    }
    return "none" in pairing ? null : pairing
}

/** `s` turned to lie over `like`, as it does at the end of a change from it; `s` itself where they have nothing in common. */
export function turnedLike(s: Structure, like: Structure): Structure {
    if (s === like || !canMorph(like, s)) return s
    const pairing = laidOver(like, s)
    return pairing ? placed(s, pairing.match.placement) : s
}

interface Ball {
    readonly from: Point
    readonly to: Point
    readonly radius: number
    readonly radiusTo: number
    readonly order: number
    readonly chain: number
    readonly slot: number
}

function buildModel(first: Structure, second: Structure | null, picks: readonly Highlight[]): Model {
    const pairing = second ? laidOver(first, second) : null
    const a = pairing?.from ?? first
    const b = pairing?.to ?? null
    const match = pairing?.match ?? null
    const copies = a.copies.length / 12
    const whole = a.detail === "atoms" && a.elements.length * copies <= MOST_ATOMS

    // The second's chains with no partner stand after the first's own.
    const partner = new Map<number, number>()
    match?.chains.forEach((k, i) => k >= 0 && partner.set(k, i))
    const extra = b ? b.chains.map((_, k) => k).filter((k) => !partner.has(k)) : []
    const parts = [
        ...a.chains.map((chain, i) => ({ a: chain as StructureChain | null, b: (b?.chains[match?.chains[i] ?? -1] ?? null) as StructureChain | null })),
        ...extra.map((k) => ({ a: null as StructureChain | null, b: (b as Structure).chains[k] as StructureChain | null })),
    ]
    const slots = new Map<number, number>()
    for (const chain of a.chains) if (chain.kind !== "ligand" && !slots.has(chain.entity)) slots.set(chain.entity, slots.size)
    const slotOf = (part: (typeof parts)[number], s: Structure, chain: StructureChain, r: number, element: number): number => {
        const mark = picked(picks, s, chain, r)
        if (chain.kind === "ligand") return (isMetal(element) ? ION_SLOT : LIGAND_SLOT) + mark
        return ((part.a ? (slots.get(part.a.entity) as number) : chain.entity + slots.size) % CHAIN_SLOTS) + mark
    }

    const balls: Ball[] = []
    const chains: number[] = []
    const strands: { from: Strand; to: Strand; slots: number[]; chain: number }[] = []
    const spines: { at: Point; order: number }[] = []
    parts.forEach((part, index) => {
        const chain = (part.a ?? part.b) as StructureChain
        const s = part.a ? a : (b as Structure)
        const middle = (of: Structure, c: StructureChain) => centroid(of.positions.subarray((of.residueStarts[c.from] as number) * 3, (of.residueStarts[c.to] as number) * 3))
        const middleFrom = middle(s, chain)
        chains.push(...middleFrom, 0, ...(part.a && part.b ? middle(b as Structure, part.b) : middleFrom), 0)
        if (chain.kind === "ligand") return
        // Every residue either has, in order: the first's, each followed by what the second has past it.
        const rows = part.a && part.b && match ? bothResidues(part.a, part.b, match.residues) : Array.from({ length: chain.to - chain.from }, (_, i) => (part.a ? [chain.from + i, -1] : [-1, chain.from + i]) as [number, number])
        const order = rows.map((_, i) => (i + 0.5) / rows.length)
        rows.forEach(([ra, rb], i) => {
            const at = ra >= 0 ? jointOf(a, part.a as StructureChain, ra)?.at : jointOf(b as Structure, part.b as StructureChain, rb)?.at
            if (at) spines.push({ at, order: order[i] as number })
        })
        const slot = rows.map(([ra, rb]) => slotOf(part, ra >= 0 ? a : (b as Structure), (ra >= 0 ? part.a : part.b) as StructureChain, ra >= 0 ? ra : rb, 0))
        strands.push(...strandsOf(a, part.a, b, part.b, rows, order, slot, index))
        rows.forEach(([ra, rb], i) => {
            for (const ball of residueBalls(a, part.a, ra, b, part.b, rb, whole)) {
                balls.push({ ...ball, order: order[i] as number, chain: index, slot: slot[i] as number })
            }
        })
    })
    const own = balls.splice(0)
    parts.forEach((part, index) => {
        const chain = (part.a ?? part.b) as StructureChain
        if (chain.kind !== "ligand") return
        for (let i = 0; i < Math.max(lengthOf(part.a), lengthOf(part.b)); i++) {
            const ra = part.a && i < lengthOf(part.a) ? part.a.from + i : -1
            const rb = part.b && i < lengthOf(part.b) ? part.b.from + i : -1
            const s = ra >= 0 ? a : (b as Structure)
            const r = ra >= 0 ? ra : rb
            for (const ball of residueBalls(a, part.a, ra, b, part.b, rb, true)) {
                balls.push({ ...ball, order: nearestOrder(ball.from, spines), chain: index, slot: slotOf(part, s, chain, r, ball.element) })
            }
        }
    })
    const shown = own.filter((ball) => ball.slot >= SHOWN)
    for (const ball of shown) balls.push(ball)
    const carried = balls.length
    for (const ball of own) if (ball.slot < SHOWN) balls.push(ball)

    const at = Float32Array.from(balls.flatMap((ball) => ball.from))
    const everywhere = copies === 1 ? at : placedAll(at, a.copies)
    const buried = burial(at, balls.length, everywhere)
    const atoms = new Float32Array(balls.length * 12)
    let radius = 0
    balls.forEach((ball, i) => atoms.set([...ball.from, ball.radius, ...ball.to, ball.radiusTo, ball.order, ball.chain, ball.slot, buried[i] as number], i * 12))
    for (let i = 0; i < everywhere.length; i += 3) radius = Math.max(radius, Math.hypot(everywhere[i] as number, everywhere[i + 1] as number, everywhere[i + 2] as number))
    const residues = strands.reduce((n, strand) => n + strand.from.joints.length, 0) * copies
    const detail: Detail = residues > 12_000 ? { along: 3, around: 6 } : residues > 3_000 ? { along: 4, around: 8 } : { along: 6, around: 12 }
    const ribbon = ribbonOf(strands, detail)
    return {
        store: tables({ atoms, ribbon: ribbon.rows, chains: Float32Array.from(chains), copies: a.copies }),
        copies,
        balls: balls.length,
        carried,
        ball: ballFor(balls.length * copies),
        carriedBall: ballFor(carried * copies),
        ribbon: ribbon.geometry,
        radius: radius + 0.2,
        pieces: copies * parts.filter((part) => (part.a ?? part.b)?.kind !== "ligand").length >= MANY_PIECES,
    }
}

function lengthOf(chain: StructureChain | null): number {
    return chain ? chain.to - chain.from : 0
}

function placedAll(at: Float32Array, copies: Float32Array): Float32Array {
    const n = copies.length / 12
    const out = new Float32Array(at.length * n)
    for (let c = 0; c < n; c++) for (let i = 0; i < at.length; i += 3) placePoint(copies, c * 12, at, i, out, c * at.length + i)
    return out
}

function bothResidues(a: StructureChain, b: StructureChain, residues: Int32Array): [number, number][] {
    const out: [number, number][] = []
    let next = b.from
    for (let r = a.from; r < a.to; r++) {
        const partner = residues[r] as number
        if (partner >= 0) for (; next < partner; next++) out.push([-1, next])
        out.push([r, partner])
        if (partner >= 0) next = partner + 1
    }
    for (; next < b.to; next++) out.push([-1, next])
    return out
}

/** A residue's balls on both sides: an atom only one side has swells or shrinks where it stands. */
function residueBalls(
    a: Structure, ca: StructureChain | null, ra: number, b: Structure | null, cb: StructureChain | null, rb: number, whole: boolean,
): Shifted[] {
    const read = (s: Structure | null, chain: StructureChain | null, r: number) => {
        const out = new Map<string, { at: Point; radius: number; element: number }>()
        if (!s || !chain || r < 0) return out
        if (!whole) beadsOf(s, chain, r).forEach((bead, i) => out.set(String(i), { ...bead, element: 0 }))
        else for (let i = s.residueStarts[r] as number; i < (s.residueStarts[r + 1] as number); i++) {
            const element = s.elements[i] as number
            out.set(s.names[s.atomNames[i] as number] as string, { at: pointOf(s.positions, i), radius: vanDerWaalsRadius(element), element })
        }
        return out
    }
    const [from, to] = [read(a, ca, ra), read(b, cb, rb)]
    const out: Shifted[] = []
    for (const [name, ball] of from) {
        const other = to.get(name)
        out.push({ from: ball.at, to: other?.at ?? ball.at, radius: ball.radius, radiusTo: other ? other.radius : b ? 0 : ball.radius, element: ball.element })
        to.delete(name)
    }
    for (const ball of to.values()) out.push({ from: ball.at, to: ball.at, radius: 0, radiusTo: ball.radius, element: ball.element })
    return out
}

/** A ball before it is known which chain it is in. */
type Shifted = Pick<Ball, "from" | "to" | "radius" | "radiusTo"> & { readonly element: number }

/** How far along its chain the residue nearest a point is, for what the chain carries to come in with it. */
function nearestOrder(at: Point, spines: readonly { readonly at: Point; readonly order: number }[]): number {
    let nearest = Infinity
    let order = 0.5
    for (const spine of spines) {
        const away = (spine.at[0] - at[0]) ** 2 + (spine.at[1] - at[1]) ** 2 + (spine.at[2] - at[2]) ** 2
        if (away < nearest) [nearest, order] = [away, spine.order]
    }
    return order
}

function strandsOf(
    a: Structure, ca: StructureChain | null, b: Structure | null, cb: StructureChain | null,
    rows: readonly (readonly [number, number])[], order: readonly number[], slot: readonly number[], chain: number,
): { from: Strand; to: Strand; slots: number[]; chain: number }[] {
    const nucleic = (ca ?? cb)?.kind === "nucleic"
    const limit = gapLimit(nucleic)
    const runs: { from: Joint[]; to: Joint[]; order: number[]; slots: number[] }[] = []
    let last: { from: Joint; to: Joint } | null = null
    rows.forEach(([ra, rb], i) => {
        const [ja, jb] = [ca && ra >= 0 ? jointOf(a, ca, ra) : null, cb && b && rb >= 0 ? jointOf(b, cb, rb) : null]
        if (!ja && !jb) return void (last = null)
        const from = ja ?? { ...(jb as Joint), present: 0 }
        const to = jb ?? { ...(ja as Joint), present: b ? 0 : 1 }
        const far = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > limit
        const broken = last === null || (last.from.present + from.present === 2 && far(last.from.at, from.at)) || (b !== null && last.to.present + to.present === 2 && far(last.to.at, to.at))
        if (broken) runs.push({ from: [], to: [], order: [], slots: [] })
        const run = runs[runs.length - 1] as (typeof runs)[number]
        run.from.push(from)
        run.to.push(to)
        run.order.push(order[i] as number)
        run.slots.push(slot[i] as number)
        last = { from, to }
    })
    return runs.filter((run) => run.from.length > 1).map((run) => ({
        from: { joints: run.from, nucleic, order: run.order }, to: { joints: run.to, nucleic, order: run.order }, slots: run.slots, chain,
    }))
}

/** Rows of the ribbon's table: where, which way and what it closes onto, for each of the two shapes. */
export const RIBBON_ROWS = 6

function ribbonOf(strands: readonly { from: Strand; to: Strand; slots: number[]; chain: number }[], detail: Detail): { rows: Float32Array; geometry: Geometry3D | null } {
    const rows: number[] = []
    const position: number[] = []
    const index: number[] = []
    const put = (from: Swept, to: Swept, rings: number, around: number, says: (ring: number) => { order: number; slot: number }, chain: number, light: number) => {
        skin(position.length / 3, rings, around, index)
        for (let v = 0; v < rings * around; v++) {
            const { order, slot } = says(Math.floor(v / around))
            const at = (list: readonly number[]) => [list[v * 3] as number, list[v * 3 + 1] as number, list[v * 3 + 2] as number]
            rows.push(...at(from.position), slot, ...at(from.normal), order, ...at(from.middle), chain, ...at(to.position), light, ...at(to.normal), 0, ...at(to.middle), 0)
            position.push(...at(from.position))
        }
    }
    for (const { from, to, slots, chain } of strands) {
        const n = from.joints.length
        const swept = sweep(from, detail)
        put(swept, to === from ? swept : sweep(to, detail, swept), (n - 1) * detail.along + 1, detail.around, (ring) => {
            const i = Math.min(n - 1, ring / detail.along)
            const low = Math.floor(i)
            const [a, b] = [from.order[low] as number, from.order[Math.min(n - 1, low + 1)] as number]
            return { order: a + (b - a) * (i - low), slot: slots[Math.min(n - 1, Math.round(i))] as number }
        }, chain, 0)
        if (!from.nucleic) continue
        for (let i = 0; i < n; i++) {
            put(rung(from, i, 8), rung(to, i, 8), RUNG_RINGS, 8, () => ({ order: from.order[i] as number, slot: slots[i] as number }), chain, 1)
        }
    }
    if (position.length === 0) return { rows: new Float32Array(0), geometry: null }
    return { rows: Float32Array.from(rows), geometry: Geo.buffer({ position: Float32Array.from(position), index, staticData: true }) }
}
