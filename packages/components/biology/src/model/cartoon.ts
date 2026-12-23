import { HELIX, SHEET, type Structure, type StructureChain } from "../data/format"
import type { Point } from "./matrix"
import { atomNamed, pointOf, residueName, spineAtom } from "./residues"

const add = (a: Point, b: Point, k = 1): Point => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: Point): Point => {
    const l = Math.hypot(...a)
    return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]
}

/** One residue as a ribbon is drawn through it. */
export interface Joint {
    readonly at: Point
    /** Which way the ribbon's broad side faces along: a carbonyl, or a base. */
    readonly across: Point
    readonly fold: number
    /** Where a base ends, for a rung; `null` for an amino acid. */
    readonly tip: Point | null
    /** 0 where the structure this side is of has no such residue. */
    readonly present: number
}

/** A run of joints with no gap, and what its vertices say of it. */
export interface Strand {
    readonly joints: readonly Joint[]
    readonly nucleic: boolean
    /** How far along its whole chain each joint is, 0 to 1. */
    readonly order: readonly number[]
}

export interface Detail {
    /** Sections to a residue, and points round each. */
    readonly along: number
    readonly around: number
}

/** Joints this far apart have residues missing between them. */
export function gapLimit(nucleic: boolean): number {
    return nucleic ? 0.95 : 0.45
}

export function jointOf(s: Structure, chain: StructureChain, r: number): Joint | null {
    const spine = spineAtom(s, chain, r)
    if (spine < 0) return null
    const at = pointOf(s.positions, spine)
    if (chain.kind === "protein") {
        const oxygen = atomNamed(s, r, "O")
        return { at, across: oxygen < 0 ? [0, 0, 0] : sub(pointOf(s.positions, oxygen), at), fold: s.folds[r] as number, tip: null, present: 1 }
    }
    const purine = /^D?[AG]$/.test(residueName(s, r)) || atomNamed(s, r, "N9") >= 0
    const base = atomNamed(s, r, purine ? "N1" : "N3")
    const tip = base < 0 ? null : pointOf(s.positions, base)
    return { at, across: tip ? sub(tip, at) : [0, 0, 0], fold: 0, tip, present: 1 }
}

/** Half the ribbon's breadth and thickness by how it is folded. */
const CORD = 0.034
const BROAD = 0.134
const THIN = 0.028
const RNA = 0.078
const RUNG = 0.062
const ARROW = 0.235
/** Residues the point of an arrow takes. */
const ARROW_LENGTH = 2

/** Vertices of a run, three numbers each: where they are, which way they face and the line they close onto. */
export interface Swept {
    /** Which way the ribbon's broad side lies at each joint. */
    readonly sides: readonly Point[]
    readonly position: number[]
    readonly normal: number[]
    readonly middle: number[]
}

/** How many joints from here to the strand's last residue in its sheet, or `-1` outside one. */
function toArrowEnd(joints: readonly Joint[]): number[] {
    const out = joints.map(() => -1)
    for (let i = joints.length - 1; i >= 0; i--) {
        if (joints[i]?.fold !== SHEET) continue
        out[i] = joints[i + 1]?.fold === SHEET ? (out[i + 1] as number) + 1 : 0
    }
    return out
}

/**
 * A run swept as a ribbon: broad through a helix, flat with a point to a sheet's strand, a round cord between. `like`
 * is the ribbon it bends out of: either way over is the same ribbon, and only the same way over bends without folding.
 */
export function sweep({ joints, nucleic }: Strand, { along, around }: Detail, like?: Swept): Swept {
    const n = joints.length
    const at = joints.map((j) => j.at)
    const sides: Point[] = []
    for (let i = 0; i < n; i++) {
        const t = unit(sub(at[Math.min(n - 1, i + 1)] as Point, at[Math.max(0, i - 1)] as Point))
        const { across } = joints[i] as Joint
        let side = unit(add(across, t, -dot(across, t)))
        if (dot(side, side) < 0.5) side = sides[i - 1] ?? unit(cross(t, Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
        const before = like?.sides[i] ?? sides[i - 1]
        // A strand's carbonyls point to either side in turn; its ribbon does not.
        sides.push(before && dot(side, before) < 0 ? [-side[0], -side[1], -side[2]] : side)
    }
    const even = (list: Point[]) => list.map((v, i) => unit(add(add(v, list[Math.max(0, i - 1)] as Point, 0.6), list[Math.min(n - 1, i + 1)] as Point, 0.6)))
    const side = even(even(sides))
    const smooth = (values: number[]) => values.map((v, i) => (v + (values[i - 1] ?? v) + (values[i + 1] ?? v)) / 3)
    const broad = smooth(joints.map((j) => (j.fold === HELIX || j.fold === SHEET ? 1 : 0)))
    const toEnd = toArrowEnd(joints)
    const spline = (list: readonly Point[], i: number, f: number): Point => {
        const w = [(1 - f) ** 3, 3 * f ** 3 - 6 * f * f + 4, -3 * f ** 3 + 3 * f * f + 3 * f + 1, f ** 3]
        const out: Point = [0, 0, 0]
        for (let k = 0; k < 4; k++) {
            const p = list[Math.max(0, Math.min(n - 1, i + k - 1))] as Point
            for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + ((p[c] as number) * (w[k] as number)) / 6
        }
        return out
    }
    const out = { sides, position: [] as number[], normal: [] as number[], middle: [] as number[] }
    const steps = (n - 1) * along
    for (let s = 0; s <= steps; s++) {
        const i = Math.min(n - 2, Math.floor(s / along))
        const f = s / along - i
        const [a, b] = [joints[i] as Joint, joints[i + 1] as Joint]
        const c = spline(at, i, f)
        const t = unit(sub(spline(at, i, Math.min(1, f + 0.1)), spline(at, i, Math.max(0, f - 0.1))))
        let w = spline(side, i, f)
        w = unit(add(w, t, -dot(w, t)))
        const h = cross(t, w)
        const round = Math.min(1, (s + 0.4) / 3, (steps - s + 0.4) / 3) * (a.present + (b.present - a.present) * f)
        let [half, thick] = [RNA, RNA]
        if (!nucleic) {
            const k = (broad[i] as number) + ((broad[i + 1] as number) - (broad[i] as number)) * f
            const e = k * k * (3 - 2 * k)
            half = CORD + (BROAD - CORD) * e
            thick = CORD + (THIN - CORD) * e
            const left = (toEnd[i] as number) - f
            if (a.fold === SHEET && left >= -1 && left <= ARROW_LENGTH - 1) half = Math.max(CORD, ARROW * ((left + 1) / ARROW_LENGTH) + CORD * 0.5)
        }
        const [rw, rh] = [Math.max(half * round, 1e-4), Math.max(thick * round, 1e-4)]
        for (let k = 0; k < around; k++) {
            const angle = (k / around) * Math.PI * 2
            const [x, y] = [Math.cos(angle), Math.sin(angle)]
            out.position.push(...add(add(c, w, x * rw), h, y * rh))
            out.normal.push(...unit(add(add([0, 0, 0], w, x / rw), h, y / rh)))
            out.middle.push(...c)
        }
    }
    return out
}

/** The rung from a nucleotide's place on its cord to the end of its base: four rings, the outer two shut. */
export const RUNG_RINGS = 4

export function rung({ joints }: Strand, i: number, around: number): Swept {
    const joint = joints[i] as Joint
    const before = joints[Math.max(0, i - 1)] as Joint
    const after = joints[Math.min(joints.length - 1, i + 1)] as Joint
    const from = [0, 1, 2].map((k) => ((before.at[k] as number) + 4 * (joint.at[k] as number) + (after.at[k] as number)) / 6) as Point
    const to = joint.tip ?? from
    const t = unit(sub(to, from))
    const w = unit(cross(t, Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
    const h = cross(t, w)
    const out = { sides: [], position: [] as number[], normal: [] as number[], middle: [] as number[] }
    for (let ring = 0; ring < RUNG_RINGS; ring++) {
        const c = ring < 2 ? from : to
        const shut = ring === 0 || ring === RUNG_RINGS - 1
        const r = shut || !joint.tip ? 1e-4 : RUNG * joint.present
        for (let k = 0; k < around; k++) {
            const angle = (k / around) * Math.PI * 2
            const outward = add(add([0, 0, 0], w, Math.cos(angle)), h, Math.sin(angle))
            out.position.push(...add(c, outward, r))
            out.normal.push(...unit(shut ? add(outward, t, ring === 0 ? -3 : 3) : add(outward, t, ring === 1 ? -0.4 : 0.4)))
            out.middle.push(...c)
        }
    }
    return out
}

/** Triangles joining `rings` rings of `around` points, the first at vertex `from`. */
export function skin(from: number, rings: number, around: number, index: number[]): void {
    for (let ring = 0; ring < rings - 1; ring++) {
        for (let k = 0; k < around; k++) {
            const a = from + ring * around + k
            const b = from + ring * around + ((k + 1) % around)
            index.push(a, b, a + around, b, b + around, a + around)
        }
    }
}
