import type { DataSource } from "@motionscript/sdk"

import { countryFile, statesFile } from "./data"
import type { DecodedGeoFile, GeoFeature } from "./format"

export type GeoLevel = "country" | "state"
export type GeoFrame = "mainland" | "all"

/** An ISO code, whose subdivisions share one file; any other name is a file of its own. */
const SUBDIVISION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/
const NAME = /^[A-Z0-9_-]+$/

/** `"fr, de"`, `["FR", "de"]` → `["FR", "DE"]`; unique, in order, empties dropped. */
export function normalizeIso(value: unknown): string[] {
    const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,;]+/) : []
    const out: string[] = []
    for (const item of raw) {
        if (typeof item !== "string") continue
        const code = item.trim().toUpperCase()
        if (code && !out.includes(code)) out.push(code)
    }
    return out
}

/** Which file a code is in: `states/US` for `US-CA`, `countries/FR` for `FR`. */
function fileOf(code: string, level: GeoLevel): string {
    if (SUBDIVISION.test(code)) return `states/${code.slice(0, 2)}`
    return level === "state" ? `states/${code}` : `countries/${code}`
}

function filesOf(codes: readonly string[], level: GeoLevel): string[] {
    return [...new Set(codes.filter((code) => NAME.test(code)).map((code) => fileOf(code, level)))]
}

const sources = new Map<string, DataSource<DecodedGeoFile>>()

/** Every file a selection reads, in the order {@link selectGeoFeatures} takes them. */
export function geoFilesFor(codes: readonly string[], level: GeoLevel): DataSource<DecodedGeoFile>[] {
    return filesOf(codes, level).map((file) => {
        let source = sources.get(file)
        if (!source) {
            const [kind, code] = file.split("/")
            sources.set(file, (source = kind === "states" ? statesFile(code) : countryFile(code)))
        }
        return source
    })
}

export interface GeoSelection {
    features: GeoFeature[]
    /** Codes whose file came without them. */
    unknown: string[]
    /** Which files these are: a key built on it changes only when one of them does. */
    files: string
}

const serials = new WeakMap<DecodedGeoFile, number>()
let serial = 0

function serialOf(file: DecodedGeoFile): number {
    let own = serials.get(file)
    if (own === undefined) serials.set(file, (own = ++serial))
    return own
}

/**
 * The features a selection draws, out of the files `geoFilesFor` names for it. A bare country code at state level is
 * its first-level subdivisions — minus the remote ones when framing the mainland — or the country itself when it has
 * none. A file that may be missing is `null`.
 */
export function selectGeoFeatures(
    given: readonly (DecodedGeoFile | null)[], codes: readonly string[], level: GeoLevel, frame: GeoFrame
): GeoSelection {
    const files = new Map(filesOf(codes, level).map((name, i) => [name, given[i]]))
    const features: GeoFeature[] = []
    const seen = new Set<string>()
    const unknown: string[] = []

    const add = (feature: GeoFeature) => {
        if (seen.has(feature.code)) return
        seen.add(feature.code)
        features.push(feature)
    }

    for (const code of codes) {
        const file = files.get(fileOf(code, level))?.features
        const itself = file?.get(code)
        const children = !file || level === "country" || SUBDIVISION.test(code)
            ? []
            : [...file.values()].filter((f) => f.parent === code && f.first && !(frame === "mainland" && f.remote))
        if (children.length > 0) children.forEach(add)
        else if (itself) add(itself)
        else unknown.push(code)
    }

    return { features, unknown, files: given.map((file) => (file ? serialOf(file) : "-")).join() }
}
