/// <reference types="node" />
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { AssetDeclaration, EngineData, ManifestAssetCatalog, type StorageAdapter } from "@motionscript/core"

import { readRegions } from "../data"
import type { DecodedGeoFile } from "../format"
import { geoFilesFor, selectGeoFeatures, type GeoFrame, type GeoLevel } from "../selection"

// Cut from generated data by `scripts/fixture.mjs`: FR, DE and CH whole, and US-CA, US-NV and US-OR out of `states/US`.
const root = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "v1")

function read(id: string): string | null {
    try {
        return readFileSync(join(root, `${id}.json`), "utf8")
    } catch {
        return null
    }
}

const decoded = new Map<string, DecodedGeoFile>()
export function fixture(id: string): DecodedGeoFile {
    let file = decoded.get(id)
    if (!file) decoded.set(id, (file = readRegions(JSON.parse(read(id) ?? "null"), id)))
    return file
}

/** What a selection draws from the fixtures. */
export const selected = (codes: readonly string[], level: GeoLevel = "country", frame: GeoFrame = "all") =>
    selectGeoFeatures(geoFilesFor(codes, level).map((file) => fixture(file.id!)), codes, level, frame)

export const catalog = () =>
    new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} }, new EngineData({ "geography/regions": [read, "file:///nowhere/{id}"] }))

/** `node` with the data it draws from there. */
export async function withData<N extends { attach(to: never): unknown; declareAssets(assets: never): void }>(node: N): Promise<N> {
    const assets = catalog()
    node.attach({ assets, context: new Map(), time: 0 } as never)
    const scope = new AssetDeclaration(assets)
    node.declareAssets(scope as never)
    for (const each of scope.declarations.values()) if (each.type === "loader") await each.load({ getDecodePolicy: () => "exact" } as StorageAdapter, () => {})
    return node
}
