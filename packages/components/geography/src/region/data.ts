import { Data, type DataItem, type DataSource } from "@motionscript/sdk"
import { geoArea } from "d3-geo"

import {
    decodeGeoFile,
    GEO_DATA_FORMAT,
    type DecodedGeoFile,
    type GeoFeature,
    type GeoFileData,
    type GeoIndex,
    type GeoPolygon,
    type GeoRingRef,
} from "./format"
import { ringBuckets } from "./simplify"

type Position = readonly [number, number] | readonly number[]
type GeoGeometryShape =
    | { type: "Polygon"; coordinates: readonly (readonly Position[])[] }
    | { type: "MultiPolygon"; coordinates: readonly (readonly (readonly Position[])[])[] }
interface GeoShapeFeature {
    type: "Feature"
    geometry: GeoGeometryShape
    /** `code` names one of several in a collection; `parent` is the country a subdivision expands under. */
    properties?: { name?: string; code?: string; parent?: string } | null
}
/** GeoJSON in lon/lat: what an app may answer a region with, in place of our own files. */
export type GeoShape = GeoGeometryShape | GeoShapeFeature | { type: "FeatureCollection"; features: readonly GeoShapeFeature[] }

let shapes = 0

function shapeFeature(code: string, given: GeoGeometryShape | GeoShapeFeature): GeoFeature {
    const shape = given.type === "Feature" ? given.geometry : given
    const said = given.type === "Feature" ? given.properties : null
    const polygons: readonly (readonly (readonly Position[])[])[] =
        shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates
    const serial = ++shapes
    let arcIndex = 0

    /**
     * One ring, wound the way d3 reads it. d3 takes the *inside* of a ring to be
     * the side its points go clockwise around, so an exterior must be small
     * (`geoArea` under a hemisphere) and a hole its complement. GeoJSON (RFC 7946)
     * writes the opposite way round, counter-clockwise exteriors, and a ring
     * taken as written would fill the rest of the sphere; so a ring that reads
     * the wrong way for its place is reversed.
     */
    const toRing = (ring: readonly Position[], exterior: boolean): GeoRingRef => {
        const closed = ring.length > 0 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
        let coordinates = closed ? ring : [...ring, ring[0]]
        const encloses = geoArea({ type: "Polygon", coordinates: [coordinates as [number, number][]] }) <= 2 * Math.PI
        if (encloses !== exterior) coordinates = [...coordinates].reverse()
        const points = new Float64Array(coordinates.length * 2)
        coordinates.forEach(([lon, lat], i) => {
            points[i * 2] = lon
            points[i * 2 + 1] = lat
        })
        return { arc: { key: `shape:${serial}:${arcIndex++}`, points, buckets: ringBuckets(points) }, reversed: false }
    }

    const measured: GeoPolygon[] = polygons.map((rings) => {
        const resolved = rings.map((ring, i) => [toRing(ring, i === 0)])
        const ringAreas = rings.map((ring) => {
            const area = geoArea({ type: "Polygon", coordinates: [ring as [number, number][]] })
            return area > 2 * Math.PI ? 4 * Math.PI - area : area
        })
        const area = Math.max(0, ringAreas[0] - ringAreas.slice(1).reduce((a, b) => a + b, 0))
        return { rings: resolved, ringAreas, area, mainland: true }
    })

    const name = said?.name ?? code
    return {
        code,
        name,
        nameNl: name,
        parent: said?.parent ?? (code.includes("-") ? code.slice(0, 2) : null),
        first: true,
        listed: false,
        remote: false,
        polygons: measured,
    }
}

/** One region file, ours or GeoJSON; `id` names a shape that does not name itself. */
export function readRegions(file: GeoFileData | GeoShape, id: string): DecodedGeoFile {
    if (!("type" in file)) return decodeGeoFile(file)
    const own = id.slice(id.lastIndexOf("/") + 1).toUpperCase()
    const features = file.type === "FeatureCollection" ? file.features : [file]
    return {
        features: new Map(features.map((each) => {
            const code = (each.type === "Feature" ? each.properties?.code?.toUpperCase() : undefined) ?? own
            return [code, shapeFeature(code, each)] as const
        })),
    }
}

function listed(index: GeoIndex): DataItem[] {
    const names = new Map(index.regions.map(([code, name]) => [code, name]))
    return index.regions.map(([code, name, nameNl, parent]) => {
        const group = parent === null ? undefined : names.get(parent)
        return {
            id: code.includes("-") ? `states/${code.slice(0, 2)}` : `countries/${code}`,
            name,
            value: code,
            ...(group !== undefined && { group }),
            ...(nameNl !== name && { aliases: [nameNl] }),
        }
    })
}

/**
 * Every country (`countries/FR`) and each country's states (`states/US`), by ISO 3166 code. An app answers for it with
 * its own address or function in the engine's `data` option, and may answer with GeoJSON.
 */
export const Regions = Data.collection<DecodedGeoFile>({
    key: "geography/regions",
    url: `https://files.motionscript.dev/geo/v${GEO_DATA_FORMAT}/{id}.json`,
    index: "index",
    list: listed,
    credit: "Natural Earth",
    read: readRegions,
})

/** A country's file. */
export const countryFile = (code: string): DataSource<DecodedGeoFile> => Regions.item(`countries/${code}`)

/** The file of a country's states; one with none has no such file, and its outline stands in. */
export const statesFile = (country: string): DataSource<DecodedGeoFile> =>
    Regions.item(`states/${country}`, { or: `countries/${country}` })
