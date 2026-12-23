import { describe, expect, it } from "vitest"

import { decodeCompound, decodeStructure, encodeCompound, encodeStructure, placedPositions, readCif, readMolecule, type Compound, type Structure } from "../data"
import { COMPOUND, mmcif, PDB, SDF } from "./samples"

const structure = (text: unknown): Structure => {
    const read = readMolecule(text, "TEST")
    if (!("structure" in read)) throw new Error("not a structure")
    return read.structure
}
const compound = (text: unknown): Compound => {
    const read = readMolecule(text, "TEST")
    if (!("compound" in read)) throw new Error("not a compound")
    return read.compound
}

describe("readCif", () => {
    it("reads rows broken over lines, quoted values and blocks of text", () => {
        const tables = readCif(`data_x\nloop_\n_a.one\n_a.two\n'it's one'\n2\n;a block\n of text\n;\n"4"\n#\n_b.only alone\n`, new Set(["_a", "_b"]))
        const a = tables.get("_a")!
        expect(a.rows).toBe(2)
        expect([0, 1].map(a.column("one"))).toEqual(["it's one", "a block of text"])
        expect([0, 1].map(a.column("two"))).toEqual(["2", "4"])
        expect(tables.get("_b")!.column("only")(0)).toBe("alone")
    })
})

describe("a structure file", () => {
    const s = structure(mmcif())

    it("keeps the first model's atoms, without water or hydrogens", () => {
        expect(s.title).toBe("A chain of glycines; it's made up")
        expect(s.elements).toHaveLength(6 * 4 + 1)
        expect(s.chains.map((c) => [c.id, c.kind, c.to - c.from])).toEqual([["A", "protein", 6], ["C", "ligand", 1]])
    })

    it("is in nanometres about its own middle", () => {
        const [low, high] = [Math.min(...s.positions), Math.max(...s.positions)]
        expect(high - low).toBeGreaterThan(1.9)
        expect(high - low).toBeLessThan(2.3)
        expect(Math.abs(s.positions.filter((_, i) => i % 3 === 0).reduce((a, b) => a + b, 0) / s.elements.length)).toBeLessThan(0.05)
    })

    it("survives its own file format to a thousandth of a nanometre", () => {
        const back = decodeStructure(JSON.parse(JSON.stringify(encodeStructure(s))))
        expect(back.chains).toEqual(s.chains)
        expect([...back.residueNumbers]).toEqual([...s.residueNumbers])
        s.positions.forEach((v, i) => expect(Math.abs((back.positions[i] as number) - v)).toBeLessThan(0.0006))
    })

    it("reads a PDB file with the copies it lists, and calcium apart from an alpha carbon", () => {
        const pdb = structure(PDB)
        expect(pdb.copies).toHaveLength(24)
        expect(placedPositions(pdb)).toHaveLength(pdb.positions.length * 2)
        expect([...pdb.elements]).toEqual([6, 6, 6, 20])
        const all = placedPositions(pdb)
        // The second copy is the first half a turn about z.
        expect((all[0] as number) + (all[pdb.positions.length] as number)).toBeCloseTo((all[3] as number) + (all[pdb.positions.length + 3] as number), 5)
    })

    it("refuses text that is no molecule", () => {
        expect(() => readMolecule("hello", "X")).toThrow()
        expect(() => readMolecule({ format: 99, kind: "structure", id: "X" }, "X")).toThrow(/format 99/)
    })
})

describe("a compound file", () => {
    it("reads the dictionary's atoms, names and bond orders", () => {
        const c = compound(COMPOUND)
        expect(c).toMatchObject({ name: "FORMALDEHYDE", atomNames: ["C", "O", "H1", "H2"], bonds: [[0, 1, 2], [0, 2, 1], [0, 3, 1]] })
        expect([...c.elements]).toEqual([6, 8, 1, 1])
    })

    it("reads an SDF file", () => {
        const c = compound(SDF)
        expect([...c.elements]).toEqual([8, 1, 1])
        expect(c.bonds).toEqual([[0, 1, 1], [0, 2, 1]])
        expect(Math.hypot((c.positions[3] as number) - (c.positions[0] as number), (c.positions[4] as number) - (c.positions[1] as number))).toBeCloseTo(0.0957, 3)
    })

    it("survives its own file format", () => {
        const c = compound(COMPOUND)
        const back = decodeCompound(JSON.parse(JSON.stringify(encodeCompound(c))))
        expect(back.bonds).toEqual(c.bonds)
        c.positions.forEach((v, i) => expect(back.positions[i]).toBeCloseTo(v, 3))
    })
})
