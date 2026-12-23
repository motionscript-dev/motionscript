import { residueLetter } from "../data/chemistry"
import type { Structure, StructureChain } from "../data/format"
import { compose, IDENTITY, placePoint, type Placement, type Point } from "./matrix"

/** The name a bead's middle goes by in a file kept without its atoms. */
export const BEAD = "*"

/** The atom of residue `r` with the first of `names` it has, or `-1`. */
export function atomNamed(s: Structure, r: number, ...names: readonly string[]): number {
    const [from, to] = [s.residueStarts[r] as number, s.residueStarts[r + 1] as number]
    for (const name of names) for (let i = from; i < to; i++) if (s.names[s.atomNames[i] as number] === name) return i
    return -1
}

export function pointOf(positions: ArrayLike<number>, atom: number): Point {
    return [positions[atom * 3] as number, positions[atom * 3 + 1] as number, positions[atom * 3 + 2] as number]
}

/** The atom a chain is followed by: the alpha carbon, or a nucleotide's sugar. */
export function spineAtom(s: Structure, chain: StructureChain, r: number): number {
    return chain.kind === "protein" ? atomNamed(s, r, "CA") : atomNamed(s, r, "C4'", "P", "C1'")
}

export function residueName(s: Structure, r: number): string {
    return s.names[s.residueNames[r] as number] as string
}

export function sequenceOf(s: Structure, chain: StructureChain): string[] {
    return Array.from({ length: chain.to - chain.from }, (_, i) => residueLetter(residueName(s, chain.from + i)))
}

/** Heavy atoms in each amino acid, which is how big its bead is. */
const HEAVY: Readonly<Record<string, number>> = {
    G: 4, A: 5, S: 6, C: 6, T: 7, P: 7, V: 7, D: 8, N: 8, I: 8, L: 8, M: 8, E: 9, Q: 9, K: 9, H: 10, F: 11, R: 11, Y: 12, W: 14,
}

/** A bead takes the room its atoms do: 0.02 nm³ each. */
function beadRadius(atoms: number): number {
    return Math.cbrt((3 * 0.02 * atoms) / (4 * Math.PI))
}

const PHOSPHATE_SUGAR = new Set(["P", "OP1", "OP2", "O1P", "O2P", "O5'", "C5'", "C4'", "O4'", "C3'", "O3'", "C2'", "O2'", "C1'"])

export interface Bead {
    readonly at: Point
    readonly radius: number
}

/** One bead for an amino acid, two for a nucleotide: its backbone and its base. */
export function beadsOf(s: Structure, chain: StructureChain, r: number): Bead[] {
    const [from, to] = [s.residueStarts[r] as number, s.residueStarts[r + 1] as number]
    const radius = chain.kind === "protein" ? beadRadius(HEAVY[residueLetter(residueName(s, r))] ?? 8) : beadRadius(10.5)
    const marked: Bead[] = []
    for (let i = from; i < to; i++) if (s.names[s.atomNames[i] as number] === BEAD) marked.push({ at: pointOf(s.positions, i), radius })
    if (marked.length > 0) return marked
    const middle = (keep: (name: string) => boolean): Bead[] => {
        const sum: Point = [0, 0, 0]
        let n = 0
        for (let i = from; i < to; i++) {
            if (!keep(s.names[s.atomNames[i] as number] as string)) continue
            pointOf(s.positions, i).forEach((v, k) => (sum[k] = (sum[k] as number) + v))
            n++
        }
        return n === 0 ? [] : [{ at: [sum[0] / n, sum[1] / n, sum[2] / n], radius }]
    }
    if (chain.kind !== "nucleic") return middle(() => true)
    return [...middle((name) => PHOSPHATE_SUGAR.has(name)), ...middle((name) => !PHOSPHATE_SUGAR.has(name))]
}

/** The structure with every copy written out as chains of its own. */
export function flatten(s: Structure): Structure {
    const copies = s.copies.length / 12
    if (copies === 1) return s
    const residues = s.residueNames.length
    const atoms = s.elements.length
    const repeat = <T extends Uint8Array | Uint16Array | Int32Array>(array: T, into: T): T => {
        for (let c = 0; c < copies; c++) into.set(array as never, c * array.length)
        return into
    }
    const positions = new Float32Array(atoms * 3 * copies)
    const residueStarts = new Uint32Array(residues * copies + 1)
    for (let c = 0; c < copies; c++) {
        for (let i = 0; i < atoms * 3; i += 3) placePoint(s.copies, c * 12, s.positions, i, positions, c * atoms * 3 + i)
        for (let r = 0; r <= residues; r++) residueStarts[c * residues + r] = c * atoms + (s.residueStarts[r] as number)
    }
    return {
        ...s,
        positions,
        elements: repeat(s.elements, new Uint8Array(atoms * copies)),
        atomNames: repeat(s.atomNames, new Uint16Array(atoms * copies)),
        residueNames: repeat(s.residueNames, new Uint16Array(residues * copies)),
        residueNumbers: repeat(s.residueNumbers, new Int32Array(residues * copies)),
        residueStarts,
        folds: repeat(s.folds, new Uint8Array(residues * copies)),
        chains: Array.from({ length: copies }, (_, c) => s.chains.map((chain) => ({ ...chain, from: chain.from + c * residues, to: chain.to + c * residues }))).flat(),
        copies: Float32Array.from(IDENTITY),
    }
}

/** The whole structure turned and shifted by `placement`, its copies with it. */
export function placed(s: Structure, placement: Placement): Structure {
    const positions = new Float32Array(s.positions.length)
    for (let i = 0; i < positions.length; i += 3) placePoint(placement, 0, s.positions, i, positions, i)
    // Undoing a turn is its transpose; its shift is turned back the same way.
    const m = placement as readonly number[]
    const at = (r: number, c: number) => m[r * 4 + c] as number
    const back: number[] = []
    for (let r = 0; r < 3; r++) back.push(at(0, r), at(1, r), at(2, r), -(at(0, r) * at(0, 3) + at(1, r) * at(1, 3) + at(2, r) * at(2, 3)))
    const copies = new Float32Array(s.copies.length)
    for (let c = 0; c < copies.length; c += 12) copies.set(compose(placement, compose(Array.from(s.copies.subarray(c, c + 12)), back)), c)
    return { ...s, positions, copies }
}

/** Only what a ribbon and a bead for each residue need, for a structure too large to keep whole. */
export function traced(s: Structure): Structure {
    const keep = { protein: ["CA", "O"], nucleic: ["C4'", "P", "C1'", "N1", "N3"] }
    const names = [...s.names]
    if (!names.includes(BEAD)) names.push(BEAD)
    const bead = names.indexOf(BEAD)
    const positions: number[] = []
    const elements: number[] = []
    const atomNames: number[] = []
    const residueNames: number[] = []
    const residueNumbers: number[] = []
    const residueStarts = [0]
    const folds: number[] = []
    const chains: StructureChain[] = []
    for (const chain of s.chains) {
        if (chain.kind === "ligand") continue
        const from = residueNames.length
        for (let r = chain.from; r < chain.to; r++) {
            for (const name of keep[chain.kind]) {
                const i = atomNamed(s, r, name)
                if (i < 0) continue
                positions.push(...pointOf(s.positions, i))
                elements.push(s.elements[i] as number)
                atomNames.push(s.atomNames[i] as number)
            }
            for (const { at } of beadsOf(s, chain, r)) {
                positions.push(...at)
                elements.push(0)
                atomNames.push(bead)
            }
            residueNames.push(s.residueNames[r] as number)
            residueNumbers.push(s.residueNumbers[r] as number)
            residueStarts.push(elements.length)
            folds.push(s.folds[r] as number)
        }
        chains.push({ ...chain, from, to: residueNames.length })
    }
    return {
        ...s, detail: "trace", names, chains,
        positions: Float32Array.from(positions), elements: Uint8Array.from(elements), atomNames: Uint16Array.from(atomNames),
        residueNames: Uint16Array.from(residueNames), residueNumbers: Int32Array.from(residueNumbers),
        residueStarts: Uint32Array.from(residueStarts), folds: Uint8Array.from(folds),
    }
}
