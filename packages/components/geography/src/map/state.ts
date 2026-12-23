import {
    Types,
    themeColor,
    type FillType,
    // Named so these entries' emitted types reach them through the sdk, not core.
    type Fill as _Fill,
    type FillResolved as _FillResolved,
    type Stroke as _Stroke,
    type StrokeResolved as _StrokeResolved,
} from "@motionscript/sdk"
import { snapValue } from "@motionscript/sdk/component"

import { buildingsAt } from "./buildings"
import { buildings } from "./cache"
import { tileKey, toWorld, type TileAddress } from "./mercator"
import { normalizeRoute, type GeoRoute } from "./route"

const SOLID = { types: ["solid"] as FillType[], blend: false } as const
export const FRACTION = { min: 0, max: 1, step: 0.01, scale: 100, unit: "%" } as const

// Kept as written, unfinished places too: a host's panel shows this over what it stored. The drawing skips them.
const PLACES = { resolve: (v: GeoRoute | null | undefined): GeoRoute => v ?? [], lerp: snapValue }

/** What both maps draw, and where. An empty paint leaves its part of the map out. */
export const mapPaints = {
    water: Types.fill("#b5cfd2", SOLID),
    park: Types.fill("#c9dab8", SOLID),
    road: Types.fill("#fffaf2", SOLID),
    /** Motorways and trunk roads. */
    highway: Types.fill("#d0cadf", SOLID),
    /** A linear gradient runs from the lowest roof to the tallest. */
    building: Types.fill("#f3ebe1", { types: ["solid", "linear-gradient"], blend: false }),
    /** How far the buildings have risen: 0 is a flat map, and between they rise in a wave from the middle. */
    rise: Types.number(1, FRACTION),
    /** Places whose buildings take `highlightFill`: `[longitude, latitude]` pairs, up to eight. */
    highlight: Types.custom<GeoRoute, GeoRoute>([], PLACES),
    /** The theme's `accent`, else a vermilion. */
    highlightFill: Types.fill(themeColor("accent", "#e4572e"), SOLID),
    /** Places a line runs through, in order: `[longitude, latitude]` pairs, or a GeoJSON LineString. */
    route: Types.custom<GeoRoute, GeoRoute>([], PLACES),
    routeStroke: Types.stroke({ weight: 6, fill: themeColor("accent", "#e4572e"), cap: "round", join: "round" }),
}

export const mapCommands = {
    waterTo: { args: ["water"] },
    parkTo: { args: ["park"] },
    roadTo: { args: ["road"] },
    highwayTo: { args: ["highway"] },
    buildingTo: { args: ["building"] },
    highlightFillTo: { args: ["highlightFill"] },
    routeStrokeTo: { args: ["routeStroke"] },
    /** Raise the buildings (1) or lay them flat (0), in a wave from the middle. */
    riseTo: { args: ["rise"] },
    /** Draw the route on. */
    progressTo: { args: ["start", "end"] },
} as const

const MOST_MARKS = 8

/** The highlighted buildings of one tile, as its shader finds them: eight `vec4f` of each one's centre. */
export function marksOf(places: GeoRoute, t: TileAddress): number[] {
    const out = new Array<number>(MOST_MARKS * 4).fill(0)
    const n = 2 ** t.z
    let count = 0
    for (const [longitude, latitude] of normalizeRoute(places)) {
        const [wx, wy] = toWorld(longitude, latitude)
        // The tile holding a building's centre draws it, and a building near an edge may be the next tile's.
        const x = wx * n - (((t.x % n) + n) % n)
        const z = wy * n - t.y
        if (x < -0.05 || z < -0.05 || x > 1.05 || z > 1.05) continue
        const mesh = buildings.peek(tileKey(t.z, t.x, t.y))
        for (const [bx, bz] of mesh ? buildingsAt(mesh, x, z) : []) {
            if (count >= MOST_MARKS) return out
            out.splice(count * 4, 3, bx, bz, 1)
            count++
        }
    }
    return out
}
