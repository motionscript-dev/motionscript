import { describe, expect, it, vi } from "vitest"
import { EngineData } from "@motionscript/core"

import { compoundItem, structureItem } from "../data"
import { mmcif, SDF } from "./samples"

describe("the molecules", () => {
    it("finds one by its code or its name", () => {
        expect(structureItem(" 2dn2 ").id).toBe("2DN2")
        expect(structureItem("Hemoglobin").id).toBe("2DN2")
        expect(structureItem("my protein (v2)").id).toBe("MY-PROTEIN-V2-")
        expect(compoundItem("caffeine").id).toBe("CFF")
    })

    it("reads the files scientists trade, from wherever an app has them", async () => {
        const structures = vi.fn(async (id: string) => (id === "9XYZ" ? mmcif() : null))
        const data = new EngineData({ "biology/structures": [structures, "https://none.invalid/{id}"], "biology/compounds": () => SDF })
        expect(((await data.load(structureItem("9xyz"))) as { chains: { id: string }[] }).chains[0]?.id).toBe("A")
        expect(((await data.load(compoundItem("drop"))) as { elements: unknown[] }).elements).toHaveLength(3)
        await data.load(structureItem("9XYZ"))
        expect(structures).toHaveBeenCalledTimes(1)
        expect(data.credits).toEqual(["RCSB Protein Data Bank"])
    })

    it("says so when a small molecule stands where a large one goes", async () => {
        await expect(new EngineData({ "biology/structures": () => SDF }).load(structureItem("drop"))).rejects.toThrow('"DROP" is a small molecule')
    })
})
