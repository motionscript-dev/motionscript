import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bioLoader, bioLoaderSource, bioRegistry, bioUrlSource, clearBioFiles, compoundKey, loadBioFile, loadedCompound, loadedStructure, rcsbSource, structureKey } from "../data"
import { mmcif, SDF } from "./samples"

beforeEach(() => {
    bioRegistry.reset()
    clearBioFiles()
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe("bioRegistry", () => {
    it("finds a molecule by its code or its name", () => {
        expect(structureKey(" 2dn2 ")).toBe("v1/structures/2DN2")
        expect(structureKey("Hemoglobin")).toBe("v1/structures/2DN2")
        expect(compoundKey("caffeine")).toBe("v1/compounds/CFF")
    })

    it("asks sources in turn, and only for the file a node needs", async () => {
        const [first, second] = [vi.fn(async () => null), vi.fn(async () => mmcif())]
        bioRegistry.use(bioLoaderSource(first))
        bioRegistry.use(bioLoaderSource(second))
        await loadBioFile(structureKey("9XYZ"))
        expect(first.mock.calls).toEqual([["v1/structures/9XYZ"]])
        expect(second.mock.calls).toEqual([["v1/structures/9XYZ"]])
        expect(loadedStructure("9xyz")?.chains[0]?.id).toBe("A")
        await loadBioFile(structureKey("9XYZ"))
        expect(second).toHaveBeenCalledTimes(1)
    })

    it("fetches a key from a base url, and takes 404 for an answer", async () => {
        const fetched = vi.fn(async (url: string) => new Response(url.includes("9XYZ") ? mmcif() : "", { status: url.includes("9XYZ") ? 200 : 404 }))
        vi.stubGlobal("fetch", fetched)
        const source = bioUrlSource("https://data.example.com/bio/")
        expect(await source("v1/structures/9XYZ")).toContain("data_TEST")
        expect(await source("v1/structures/NOPE")).toBeNull()
        expect(fetched.mock.calls[0]?.[0]).toBe("https://data.example.com/bio/v1/structures/9XYZ.json")
        await rcsbSource()("v1/compounds/CFF")
        expect(fetched.mock.calls.at(-1)?.[0]).toBe("https://files.rcsb.org/ligands/download/CFF.cif")
    })

    it("draws what a file defines with no source at all", async () => {
        const remove = bioRegistry.define({ spike: mmcif(), drop: SDF })
        await loadBioFile(structureKey("spike"))
        expect(loadedStructure("Spike")).not.toBeNull()
        expect(loadedCompound("drop")?.elements).toHaveLength(3)
        remove()
        expect(loadedStructure("spike")).toBeNull()
    })

    it("never rejects, says so once, and tries again on the next load", async () => {
        const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
        let up = false
        bioRegistry.use(async () => {
            if (!up) throw new Error("offline")
            return mmcif()
        })
        await expect(loadBioFile(structureKey("9XYZ"))).resolves.toBeUndefined()
        await loadBioFile(structureKey("9XYZ"))
        expect(warned).toHaveBeenCalledTimes(1)
        expect(loadedStructure("9XYZ")).toBeNull()
        up = true
        await loadBioFile(structureKey("9XYZ"))
        expect(loadedStructure("9XYZ")).not.toBeNull()
    })

    it("hands every node one loader per file", () => {
        expect(bioLoader("v1/structures/2DN2")).toBe(bioLoader("v1/structures/2DN2"))
    })
})
