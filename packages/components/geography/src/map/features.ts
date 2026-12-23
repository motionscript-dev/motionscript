import { decodeMvt, polygonsOf, type MvtFeature, type MvtValue } from "./mvt"

/**
 * What the maps draw of a vector tile, whichever common schema it was cut in: OpenMapTiles (OpenFreeMap, MapTiler,
 * Planetiler), Protomaps' basemap, or Overture's buildings. Coordinates are fractions of the tile, y down.
 */

/** Roads from the widest to the narrowest; the first two are the `highway` paint, the rest `road`. */
export const ROAD_KINDS = ["motorway", "trunk", "primary", "secondary", "tertiary", "street", "service"] as const
export type RoadKind = (typeof ROAD_KINDS)[number]

export interface Road {
    readonly kind: RoadKind
    /** A slip road: narrower than the road it leads to. */
    readonly link: boolean
    readonly lines: readonly Float32Array[]
}

export interface Boundary {
    readonly level: "country" | "state"
    readonly lines: readonly Float32Array[]
}

export interface MapFeatures {
    readonly water: readonly Float32Array[][]
    /** The part of `water` that is sea, whose ground elevation data gives as the sea floor. */
    readonly sea: readonly Float32Array[][]
    readonly park: readonly Float32Array[][]
    readonly roads: readonly Road[]
    readonly boundaries: readonly Boundary[]
}

export interface Footprint {
    /** The outline, then its holes. */
    readonly rings: readonly Float32Array[]
    /** Metres from the ground to the roof, and to its underside (a bridge, a tower on a podium). */
    readonly height: number
    readonly base: number
    /** A number that stays the same for a building wherever it is drawn from. */
    readonly id: number
}

const MAP_LAYERS: ReadonlySet<string> = new Set([
    "water", "landcover", "landuse", "park", "transportation", "boundary",
    "roads", "boundaries",
])
const BUILDING_LAYERS: ReadonlySet<string> = new Set(["building", "buildings", "building_part"])

const PARKS: ReadonlySet<string> = new Set([
    // OpenMapTiles: `landcover` and `landuse` classes.
    "grass", "wood", "cemetery", "pitch",
    // Protomaps: `landuse` kinds.
    "park", "forest", "garden", "golf_course", "grassland", "meadow", "scrub", "zoo", "recreation_ground", "village_green",
])
const SEAS: ReadonlySet<string> = new Set(["ocean", "sea"])

/** OpenMapTiles' `class`, and Protomaps' `kind_detail`, to the road drawn. */
const ROADS: Readonly<Record<string, RoadKind>> = {
    motorway: "motorway",
    trunk: "trunk",
    primary: "primary",
    secondary: "secondary",
    tertiary: "tertiary",
    minor: "street",
    residential: "street",
    unclassified: "street",
    living_street: "street",
    pedestrian: "street",
    road: "street",
    busway: "service",
    service: "service",
}
/** Protomaps' `kind`, where the detail names no road drawn here. */
const ROAD_GROUPS: Readonly<Record<string, RoadKind>> = { highway: "motorway", major_road: "primary", minor_road: "street" }

function truthy(value: MvtValue | undefined): boolean {
    return value === true || value === 1 || value === "true" || value === "yes"
}

function number(...values: (MvtValue | undefined)[]): number | undefined {
    for (const value of values) {
        const n = typeof value === "string" ? parseFloat(value) : value
        if (typeof n === "number" && Number.isFinite(n)) return n
    }
    return undefined
}

function roadOf(p: MvtFeature["properties"]): Road | null {
    if (p.brunnel === "tunnel" || truthy(p.is_tunnel)) return null
    const name = String(p.class ?? "").replace(/_construction$/, "")
    const kind = ROADS[name.endsWith("_link") ? name.slice(0, -5) : name]
        ?? ROADS[String(p.kind_detail ?? "").replace(/_link$/, "")]
        ?? ROAD_GROUPS[String(p.kind ?? "")]
    if (!kind || String(p.class ?? "").endsWith("_construction")) return null
    return { kind, link: truthy(p.ramp) || truthy(p.is_link) || name.endsWith("_link"), lines: [] }
}

function levelOf(p: MvtFeature["properties"]): Boundary["level"] | null {
    if (truthy(p.maritime)) return null
    const level = number(p.admin_level, p.kind_detail)
    if (p.kind === "country" || level === 2) return "country"
    if (p.kind === "region" || level === 4 || level === 3) return "state"
    return null
}

/** Everything a map paints on the ground, from one tile's bytes. */
export function mapFeatures(bytes: Uint8Array): MapFeatures {
    const layers = decodeMvt(bytes, MAP_LAYERS)
    const water: Float32Array[][] = []
    const sea: Float32Array[][] = []
    const park: Float32Array[][] = []
    const roads = new Map<string, { kind: RoadKind; link: boolean; lines: Float32Array[] }>()
    const boundaries: Record<Boundary["level"], Float32Array[]> = { country: [], state: [] }
    for (const [name, features] of layers) {
        for (const f of features) {
            const p = f.properties
            if (name === "water") {
                if (f.type !== 3 || truthy(p.intermittent) || p.brunnel === "tunnel") continue
                const polygons = polygonsOf(f.parts)
                water.push(...polygons)
                if (SEAS.has(String(p.class ?? p.kind ?? ""))) sea.push(...polygons)
            } else if (name === "landcover" || name === "landuse") {
                // Protomaps' own `landcover` paints whole continents and ends at zoom 7, a flight's worth of green gone at once.
                if (name === "landcover" && p.class === undefined) continue
                if (f.type === 3 && PARKS.has(String(p.class ?? p.kind ?? ""))) park.push(...polygonsOf(f.parts))
            } else if (name === "park") {
                // National parks and reserves cover towns and lakes alike; a city's parks do not.
                if (f.type === 3 && /^(public_park|park|garden)$/.test(String(p.class ?? ""))) park.push(...polygonsOf(f.parts))
            } else if (f.type === 2 && (name === "transportation" || name === "roads")) {
                const road = roadOf(p)
                if (!road) continue
                const key = `${road.kind}${road.link ? "+" : ""}`
                const group = roads.get(key) ?? { kind: road.kind, link: road.link, lines: [] }
                group.lines.push(...f.parts)
                roads.set(key, group)
            } else if (f.type === 2 && (name === "boundary" || name === "boundaries")) {
                const level = levelOf(p)
                if (level) boundaries[level].push(...f.parts)
            }
        }
    }
    return {
        water,
        sea,
        park,
        roads: [...roads.values()],
        boundaries: (["country", "state"] as const).filter((l) => boundaries[l].length > 0).map((level) => ({ level, lines: boundaries[level] })),
    }
}

const STOREY = 3.2
/** A building whose height nobody mapped: two storeys and a roof. */
const UNKNOWN_HEIGHT = 7

/** Every building of one tile's bytes, its outline in fractions of the tile. */
export function footprints(bytes: Uint8Array): Footprint[] {
    const out: Footprint[] = []
    for (const [name, features] of decodeMvt(bytes, BUILDING_LAYERS)) {
        features.forEach((f, i) => {
            const p = f.properties
            // `hide_3d` and `has_parts`: an outline whose parts are drawn in its place.
            if (f.type !== 3 || truthy(p.hide_3d) || truthy(p.is_underground)) return
            if (name === "building" && truthy(p.has_parts) && p.render_height === undefined) return
            if (p.kind === "address") return
            const floors = number(p.num_floors)
            const base = Math.max(0, number(p.render_min_height, p.min_height) ?? 0)
            const height = number(p.render_height, p.height, floors === undefined ? undefined : floors * STOREY + 1) ?? UNKNOWN_HEIGHT
            const polygons = polygonsOf(f.parts)
            polygons.forEach((rings, part) => {
                out.push({ rings, height: Math.max(height, base + 1), base, id: (f.id || i * 31 + 7) + part * 0.618 })
            })
        })
    }
    return out
}
