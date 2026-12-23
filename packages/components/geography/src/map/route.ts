import { toLatitude, toLongitude, toWorld, type WorldPoint } from "./mercator"

export type LonLat = readonly [longitude: number, latitude: number]
/** Places in order, or GeoJSON holding them: a LineString, a MultiPoint, or a Feature of one. */
export type GeoRoute = readonly LonLat[] | { readonly type: string; readonly coordinates?: unknown; readonly geometry?: unknown }

function isPlace(value: unknown): value is LonLat {
    return Array.isArray(value) && Number.isFinite(value[0]) && Number.isFinite(value[1])
}

/** The places of a route, whatever it was written as; what is no place is left out. */
export function normalizeRoute(value: unknown): LonLat[] {
    if (Array.isArray(value)) return value.filter(isPlace).map(([longitude, latitude]) => [longitude, latitude])
    if (typeof value !== "object" || value === null) return []
    const { coordinates, geometry } = value as { coordinates?: unknown; geometry?: unknown }
    return normalizeRoute(coordinates ?? geometry)
}

/** Legs longer than this bend with the Earth. */
const FAR = 1.5
const RAD = Math.PI / 180

/** The way over the ground between two places, as points about a degree apart, without its first. */
function leg(a: LonLat, b: LonLat): LonLat[] {
    const unit = ([longitude, latitude]: LonLat) => {
        const c = Math.cos(latitude * RAD)
        return [c * Math.cos(longitude * RAD), c * Math.sin(longitude * RAD), Math.sin(latitude * RAD)] as const
    }
    const [p, q] = [unit(a), unit(b)]
    const angle = Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])))
    const parts = Math.ceil(angle / RAD)
    // Opposite ends of the Earth have no shortest way between them.
    if (angle < FAR * RAD || Math.PI - angle < 1e-6) return [b]
    return Array.from({ length: parts }, (_, i) => {
        if (i === parts - 1) return b
        const t = (i + 1) / parts
        const [u, v] = [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)]
        const [x, y, z] = [p[0] * u + q[0] * v, p[1] * u + q[1] * v, p[2] * u + q[2] * v]
        return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD]
    })
}

/** The route as world points, long legs bent the shortest way over the Earth and none crossing the map the long way round. */
export function routeLine(route: readonly LonLat[]): WorldPoint[] {
    if (route.length < 2) return []
    const places = [route[0], ...route.slice(1).flatMap((b, i) => leg(route[i], b))]
    const out: [number, number][] = []
    for (const [longitude, latitude] of places) {
        const [x, y] = toWorld(longitude, latitude)
        const last = out[out.length - 1]
        out.push(last ? [x - Math.round(x - last[0]), y] : [x, y])
    }
    return out
}

/** The stretch of a line from `start` to `end`, both 0 to 1 of its length on the map. */
export function trimLine(line: readonly WorldPoint[], start: number, end: number): WorldPoint[] {
    const [from, to] = [Math.max(0, Math.min(1, start)), Math.max(0, Math.min(1, end))]
    if (line.length < 2 || from >= to) return []
    if (from === 0 && to === 1) return [...line]
    const lengths = [0]
    for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]))
    const whole = lengths[lengths.length - 1]
    if (whole === 0) return []
    const [a, b] = [from * whole, to * whole]
    const at = (i: number, s: number): WorldPoint => {
        const t = (s - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1)
        return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t]
    }
    const out: WorldPoint[] = []
    for (let i = 1; i < line.length; i++) {
        if (lengths[i] <= a) continue
        if (out.length === 0) out.push(at(i, a))
        if (lengths[i] >= b) {
            out.push(at(i, b))
            break
        }
        out.push(line[i])
    }
    return out
}

/** Where a route is when `t` of it is drawn: what a marker riding it follows. */
export function geoRoutePoint(route: GeoRoute, t: number): LonLat | null {
    const line = routeLine(normalizeRoute(route))
    if (line.length === 0) return null
    const [x, y] = t <= 0 ? line[0] : trimLine(line, 0, t).at(-1) ?? line[0]
    return [toLongitude(x), toLatitude(y)]
}
