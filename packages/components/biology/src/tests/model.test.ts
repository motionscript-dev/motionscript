import { describe, expect, it } from "vitest"

import { readMolecule, type Structure } from "../data"
import { canMorph, modelOf, readPicks, turnedLike } from "../macro"
import { align, beadsOf, burial, compose, flatten, IDENTITY, layFlat, matchStructures, placed, placePoint, superpose, traced } from "../model"
import { mmcif, PDB } from "./samples"

const read = (text: string, id: string): Structure => (readMolecule(text, id) as { structure: Structure }).structure
const quarter = [0, -1, 0, 1, 1, 0, 0, 2, 0, 0, 1, 3]

describe("placements", () => {
    it("lays one set of points over another", () => {
        const still = [0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3]
        const moving = new Float32Array(12)
        for (let i = 0; i < 12; i += 3) placePoint(quarter, 0, still, i, moving, i)
        const { placement, error } = superpose(moving, still)
        expect(error).toBeLessThan(1e-4)
        compose(placement, quarter).forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i] as number, 4))
    })

    it("turns the widest side of a molecule to the camera, never mirrored", () => {
        const points = [0, 0, 5, 0, 0, -5, 0, 2, 0, 0, -2, 0, 1, 0, 0, -1, 0, 0]
        const flat = layFlat(points)
        const out = new Float32Array(points.length)
        for (let i = 0; i < points.length; i += 3) placePoint(flat, 0, points, i, out, i)
        const spread = [0, 1, 2].map((axis) => Math.max(...out.filter((_, i) => i % 3 === axis)))
        expect(spread[0]).toBeCloseTo(5)
        expect(spread[2]).toBeCloseTo(1)
        const [a, b, c, , d, e, f, , g, h, i] = flat as number[] as [number, number, number, number, number, number, number, number, number, number, number]
        expect(a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)).toBeCloseTo(1)
    })
})

describe("matching", () => {
    it("aligns sequences across a gap", () => {
        const { pairs, same } = align([..."ACDEFG"], [..."ACEFG"])
        expect([...pairs]).toEqual([0, 1, -1, 2, 3, 4])
        expect(same).toBe(5)
    })

    it("lays a turned copy back over the first", () => {
        const a = flatten(read(mmcif({ shift: 0.3 }), "A"))
        const b = placed(a, quarter)
        const match = matchStructures(a, b)!
        expect([...match.chains]).toEqual(a.chains.map((_, i) => i))
        const back = placed(b, match.placement)
        a.positions.forEach((v, i) => expect(back.positions[i]).toBeCloseTo(v, 3))
    })
})

describe("burial", () => {
    it("is higher in the middle of a crowd than on its edge", () => {
        const points: number[] = []
        for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) for (let z = -3; z <= 3; z++) points.push(x * 0.3, y * 0.3, z * 0.3)
        const at = Float32Array.from([0, 0, 0, 0.9, 0.9, 0.9, ...points])
        const [middle, corner] = burial(at, 2, at) as unknown as [number, number]
        expect(middle).toBeGreaterThan(corner)
    })
})

describe("traced", () => {
    it("keeps what a ribbon and its beads need", () => {
        const s = read(mmcif(), "A")
        const t = traced(s)
        expect(t.detail).toBe("trace")
        expect(t.elements.length).toBeLessThan(s.elements.length)
        const chain = t.chains[0]!
        expect(beadsOf(t, chain, chain.from)).toHaveLength(1)
        expect(modelOf(t, null, []).ribbon).not.toBeNull()
    })
})

describe("modelOf", () => {
    const s = read(mmcif({ second: true }), "A")

    it("puts what the chains carry first, for it to be drawn alone", () => {
        const model = modelOf(s, null, [])
        expect(model).toMatchObject({ carried: 1, balls: 2 * 6 * 4 + 1, copies: 1, pieces: false })
        expect(modelOf(s, null, [])).toBe(model)
        expect(modelOf(s, null, ["A:2"])).not.toBe(model)
    })

    it("repeats a structure by its copies rather than its atoms", () => {
        expect(modelOf(read(PDB, "P"), null, [])).toMatchObject({ copies: 2, balls: 4 })
    })

    it("bends one shape into another of the same chains, and says when it cannot", () => {
        const other = read(mmcif({ second: true, shift: 0.4 }), "B")
        expect(canMorph(s, other)).toBe(true)
        expect(modelOf(s, other, []).balls).toBe(modelOf(s, null, []).balls)
        const turned = placed(other, quarter)
        const laid = turnedLike(turned, s)
        // Where the change ends is where the structure then stands.
        laid.positions.forEach((v, i) => expect(Math.abs(v - (turnedLike(other, s).positions[i] as number))).toBeLessThan(2e-3))
    })

    it("reads what to pick out, whole chains to single residues", () => {
        expect(readPicks("B:6, HEM")).toEqual(["B:6", "HEM"])
        expect(readPicks(null)).toEqual([])
    })
})
