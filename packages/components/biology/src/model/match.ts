import type { Structure, StructureChain } from "../data/format"
import { centroid, placePoint, superpose, type Point } from "./matrix"
import { pointOf, residueName, sequenceOf, spineAtom } from "./residues"

/** How the parts of one structure answer to another's, both written out in full (`flatten`). */
export interface Match {
    /** Lays the second structure over the first. */
    readonly placement: number[]
    /** For each chain of the first its chain in the second, or `-1`. */
    readonly chains: readonly number[]
    /** For each residue of the first its residue in the second, or `-1`. */
    readonly residues: Int32Array
}

/** Two chains are readings of one molecule when this much of the shorter agrees. */
const ALIKE = 0.4

/** Two sequences side by side (Needleman and Wunsch): for each letter of the first its place in the second, or `-1`. */
export function align(a: readonly string[], b: readonly string[]): { pairs: Int32Array; same: number } {
    const [n, m] = [a.length, b.length]
    const pairs = new Int32Array(n).fill(-1)
    const width = m + 1
    const score = new Int32Array((n + 1) * width)
    const GAP = -2
    for (let i = 1; i <= n; i++) score[i * width] = i * GAP
    for (let j = 1; j <= m; j++) score[j] = j * GAP
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= m; j++) {
            const meet = (score[(i - 1) * width + j - 1] as number) + (a[i - 1] === b[j - 1] ? 3 : -1)
            score[i * width + j] = Math.max(meet, (score[(i - 1) * width + j] as number) + GAP, (score[i * width + j - 1] as number) + GAP)
        }
    }
    let same = 0
    for (let i = n, j = m; i > 0 && j > 0; ) {
        const here = score[i * width + j] as number
        if (here === (score[(i - 1) * width + j - 1] as number) + (a[i - 1] === b[j - 1] ? 3 : -1)) {
            pairs[i - 1] = j - 1
            if (a[i - 1] === b[j - 1]) same++
            i--
            j--
        } else if (here === (score[(i - 1) * width + j] as number) + GAP) i--
        else j--
    }
    return { pairs, same }
}

/** Matching spine points of two chains, and which residues they join. */
interface ChainMatch {
    readonly from: number[]
    readonly to: number[]
    readonly residues: readonly (readonly [number, number])[]
}

function matchChains(a: Structure, ca: StructureChain, b: Structure, cb: StructureChain): ChainMatch | null {
    if (ca.kind !== cb.kind || ca.kind === "ligand") return null
    const { pairs, same } = align(sequenceOf(a, ca), sequenceOf(b, cb))
    if (same < ALIKE * Math.min(ca.to - ca.from, cb.to - cb.from)) return null
    const out = { from: [] as number[], to: [] as number[], residues: [] as [number, number][] }
    pairs.forEach((j, i) => {
        if (j < 0) return
        const [ra, rb] = [ca.from + i, cb.from + j]
        out.residues.push([ra, rb])
        const [ia, ib] = [spineAtom(a, ca, ra), spineAtom(b, cb, rb)]
        if (ia < 0 || ib < 0) return
        out.from.push(...pointOf(b.positions, ib))
        out.to.push(...pointOf(a.positions, ia))
    })
    return out.from.length >= 9 ? out : null
}

/** Where a chain's middle lands. */
function middleOf(s: Structure, chain: StructureChain, placement?: readonly number[]): Point {
    const middle = centroid(s.positions.subarray((s.residueStarts[chain.from] as number) * 3, (s.residueStarts[chain.to] as number) * 3))
    if (!placement) return middle
    const out = new Float32Array(3)
    placePoint(placement, 0, middle, 0, out, 0)
    return [...out] as Point
}

function apart(a: Point, b: Point): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * The second structure laid over the first, chain by chain. Alike chains are told apart by where they stand: each
 * possible partner of the first chain is tried, the others fall to whichever is nearest, and the closest fit is kept.
 */
export function matchStructures(a: Structure, b: Structure): Match | null {
    const memo = new Map<string, ChainMatch | null>()
    const pair = (i: number, j: number) => {
        const key = `${i}:${j}`
        if (!memo.has(key)) memo.set(key, matchChains(a, a.chains[i] as StructureChain, b, b.chains[j] as StructureChain))
        return memo.get(key) as ChainMatch | null
    }
    const polymers = a.chains.map((_, i) => i).filter((i) => a.chains[i]?.kind !== "ligand")
    const seed = [...polymers].sort((i, j) => lengthOf(a, j) - lengthOf(a, i)).find((i) => b.chains.some((_, j) => pair(i, j)))
    if (seed === undefined) return null
    const middles = a.chains.map((chain) => middleOf(a, chain))

    let best: { error: number; chains: number[]; placement: number[] } | null = null
    for (let j = 0; j < b.chains.length; j++) {
        const start = pair(seed, j)
        if (!start) continue
        const first = superpose(start.from, start.to).placement
        const chains = a.chains.map(() => -1)
        chains[seed] = j
        const taken = new Set([j])
        for (const i of polymers) {
            if (i === seed) continue
            let nearest = -1
            let distance = Infinity
            b.chains.forEach((chain, k) => {
                if (taken.has(k) || !pair(i, k)) return
                const away = apart(middles[i] as Point, middleOf(b, chain, first))
                if (away < distance) [nearest, distance] = [k, away]
            })
            if (nearest >= 0) {
                chains[i] = nearest
                taken.add(nearest)
            }
        }
        const from: number[] = []
        const to: number[] = []
        chains.forEach((k, i) => {
            const match = k < 0 ? null : pair(i, k)
            if (match) for (let p = 0; p < match.from.length; p++) {
                from.push(match.from[p] as number)
                to.push(match.to[p] as number)
            }
        })
        const { placement, error } = superpose(from, to)
        if (!best || error < best.error) best = { error, chains, placement }
    }
    if (!best) return null

    const residues = new Int32Array(a.residueNames.length).fill(-1)
    const chains = [...best.chains]
    chains.forEach((k, i) => {
        if (k >= 0) for (const [ra, rb] of pair(i, k)?.residues ?? []) residues[ra] = rb
    })
    matchLigands(a, b, best.placement, middles, chains, residues)
    return { placement: best.placement, chains, residues }
}

/** What the chains carry, each with the nearest of its own kind. */
function matchLigands(a: Structure, b: Structure, placement: readonly number[], middles: readonly Point[], chains: number[], residues: Int32Array): void {
    const taken = new Set<number>()
    a.chains.forEach((chain, i) => {
        if (chain.kind !== "ligand") return
        let nearest = -1
        let distance = 1
        b.chains.forEach((other, k) => {
            if (other.kind !== "ligand" || taken.has(k) || residueName(a, chain.from) !== residueName(b, other.from)) return
            const away = apart(middles[i] as Point, middleOf(b, other, placement))
            if (away < distance) [nearest, distance] = [k, away]
        })
        if (nearest < 0) return
        taken.add(nearest)
        chains[i] = nearest
        const other = b.chains[nearest] as StructureChain
        for (let r = 0; r < Math.min(chain.to - chain.from, other.to - other.from); r++) residues[chain.from + r] = other.from + r
    })
}

function lengthOf(s: Structure, i: number): number {
    const chain = s.chains[i] as StructureChain
    return chain.to - chain.from
}
