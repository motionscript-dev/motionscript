import { afterEach, describe, expect, it, vi } from "vitest"
import { EngineData } from "@motionscript/core"

import { readRegions, Regions } from "../data"
import { geoFilesFor, selectGeoFeatures } from "../selection"
import { fixture, selected } from "./fixtures"

const square = { type: "Polygon" as const, coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]] }

afterEach(() => vi.unstubAllGlobals())

describe("the regions", () => {
    it("reads one file a country, and one for all of a country's states", () => {
        const files = (codes: string[], level: "country" | "state" = "country") => geoFilesFor(codes, level).map(({ id, or }) => (or ? `${id} or ${or}` : id))
        expect(files(["FR", "DE", "FR"])).toEqual(["countries/FR", "countries/DE"])
        expect(files(["US-CA", "US-NV"])).toEqual(["states/US or countries/US"])
        expect(files(["US"], "state")).toEqual(["states/US or countries/US"])
        expect(files(["ATLANTIS", "not a code"])).toEqual(["countries/ATLANTIS"])
    })

    it("stands a country's outline in for its states when it has none", async () => {
        vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))
        const data = new EngineData({ "geography/regions": (id) => (id === "countries/CH" ? { ...square } : null) })
        const file = await data.load(geoFilesFor(["CH"], "state")[0]!) as ReturnType<typeof fixture>
        expect(selectGeoFeatures([file], ["CH"], "state", "mainland").features.map((f) => f.code)).toEqual(["CH"])
    })

    it("takes GeoJSON for a region of ours or of an app's own", () => {
        expect(readRegions(square, "countries/ATLANTIS").features.get("ATLANTIS")?.name).toBe("ATLANTIS")
        const several = readRegions({
            type: "FeatureCollection",
            features: ["XX-A", "XX-B"].map((code) => ({ type: "Feature" as const, geometry: square, properties: { code, name: `Part ${code}` } })),
        }, "states/XX")
        expect([...several.features.values()].map((f) => [f.code, f.name, f.parent])).toEqual([["XX-A", "Part XX-A", "XX"], ["XX-B", "Part XX-B", "XX"]])
        expect(selectGeoFeatures([several], ["XX"], "state", "all").features).toHaveLength(2)
    })

    it("names the codes its files do not have", () => {
        expect(selected(["FR", "US-ZZ"]).unknown).toEqual(["US-ZZ"])
        expect(selectGeoFeatures([null], ["ZZ"], "country", "all").unknown).toEqual(["ZZ"])
    })

    it("keys a selection on the files it is from", () => {
        expect(selected(["FR"]).files).toBe(selected(["FR"]).files)
        expect(selected(["FR"]).files).not.toBe(selected(["DE"]).files)
    })

    it("lists every region by name for a picker", () => {
        const list = Regions.spec.list!({ format: 1, regions: [["US", "United States", "Verenigde Staten", null, 0], ["US-CA", "California", "California", "US", 1]] })
        expect(list).toEqual([
            { id: "countries/US", name: "United States", value: "US", aliases: ["Verenigde Staten"] },
            { id: "states/US", name: "California", value: "US-CA", group: "United States" },
        ])
    })
})
