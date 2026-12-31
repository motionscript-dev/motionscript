import {
    FINISH_PARAMS,
    Mat,
    Paint3D,
    Solid,
    Types,
    finishMaterial,
    finishUniforms,
    finishWgsl,
    PLAIN_FINISH,
    themeColor,
    type BufferGeometry3D,
    type Graphics3D,
    type FillResolved,
    type FinishResolved,
    type DataValues,
    type Material3D,
    type Quaternion,
    type StrokeResolved,
    type SurfaceTexture3D,
    type Values,
    // Named so the emitted types reach these through the sdk, not core.
    type Fill as _Fill,
    type Finish as _Finish,
    type Stroke as _Stroke,
} from "@motionscript/sdk"
import { snapValue } from "@motionscript/sdk/component"

import { geoChoice } from "../region/drawing"
import { geoOutlines, geoWorldMap, type GeoBorders, type GeoOutlines } from "../region/geometry"
import { Regions } from "../region/data"
import type { DecodedGeoFile } from "../region/format"
import { geoFilesFor, normalizeIso, selectGeoFeatures } from "../region/selection"
import { globeInk, globeLineSet, globeParts, globeSegments, graticuleLineSet, landMask, type GlobeLineSet } from "./lines"
import { globeMap } from "./surface"
import { GEO_WORLD } from "./world"

/** A command arg a row may leave out, keeping the globe's own value; `hint` is what an editor offers. */
export function hinted(hint: number) {
    return Types.custom<number | undefined>(undefined, { default: hint, step: 1, unit: "°" } as never)
}

/** `degrees` folded into `(-180, 180]`. */
export function wrapDegrees(degrees: number): number {
    const wrapped = ((degrees % 360) + 360) % 360
    return wrapped > 180 ? wrapped - 360 : wrapped
}

/** What both globes draw: the world painted on a sphere, its lines laid on it, turned to face `longitude`/`latitude`. */
export const globeState = {
    land: Types.fill("#e9e4d4"),
    coast: Types.stroke({ weight: 1, fill: "#1b3a57" }),
    borders: geoChoice(["all", "outline"], "outline"),
    graticule: Types.stroke([]),
    graticuleStep: Types.number(30, { min: 5, max: 90, step: 5, unit: "°" }),
    longitude: Types.number(0, { step: 1, unit: "°" }),
    latitude: Types.number(20, { min: -90, max: 90, step: 1, unit: "°" }),
    detail: Types.number(0.45, { min: 0, max: 1, step: 0.01 }),
    highlight: Types.custom<string | readonly string[], string[]>([], { resolve: normalizeIso, lerp: snapValue }),
    /** The theme's `accent`, else a vermilion. */
    highlightFill: Types.fill(themeColor("accent", "#e4572e")),
    /** `lit` shades the ball under a light; `flat` shows every colour exactly as set. */
    shading: geoChoice(["flat", "lit"], "flat"),
    /** What the sea, land and highlights are laid on in, in place of `shading`. A globe painted with a picture keeps it. */
    finish: Types.finish,
    /** `shown` sees through a translucent ocean to the far side, a glass globe. */
    farSide: geoChoice(["hidden", "shown"], "hidden"),
}

export const globeCommands = {
    landTo: { args: ["land"] },
    coastTo: { args: ["coast"] },
    graticuleTo: { args: ["graticule"] },
    highlightFillTo: { args: ["highlightFill"] },
} as const

export type GlobeValues = Values<typeof globeState> & {
    readonly fill: readonly FillResolved[]
    readonly start: number
    readonly end: number
}

const whole = GEO_WORLD.map((code) => Regions.item(`countries/${code}`, { optional: true }))
/** Every country, and what `highlight` picks out of them or adds. */
export const globeData = (s: { readonly highlight: readonly string[] }) => ({ world: whole, highlight: geoFilesFor(s.highlight, "country") })
export type GlobeData = DataValues<ReturnType<typeof globeData>>

/** How one globe sits in its scene. */
export interface GlobeView {
    readonly radius: number
    /** Scene units per stroke unit: a line's `weight` and a fill's pixels are this many units. */
    readonly unit: number
    /** How far inside the surface the horizon's depth-only sphere sits, and how far above it the lines run. */
    readonly gap: number
    /** The picture's height in px, where the globe is a picture of its own. */
    readonly stage?: number
}

interface Kept {
    map: { key: string; land: GeoOutlines; highlight: GeoOutlines | null; texture: SurfaceTexture3D } | null
    lineSets: { land: GeoOutlines; borders: GeoBorders; step: number; coast: GlobeLineSet; graticule: GlobeLineSet | null } | null
    lines: Map<string, { key: string; geometry: BufferGeometry3D }>
    readonly warned: Set<string>
}

const kept = new WeakMap<object, Kept>()

function keptBy(state: object): Kept {
    let entry = kept.get(state)
    if (!entry) kept.set(state, (entry = { map: null, lineSets: null, lines: new Map(), warned: new Set() }))
    return entry
}

/** A selection simplified. */
function outlinesOf(files: readonly (DecodedGeoFile | null)[], codes: readonly string[], borders: GeoBorders, detail: number, own: Kept): GeoOutlines | null {
    const selection = selectGeoFeatures(files, codes, "country", "all")
    for (const code of selection.unknown) {
        if (own.warned.has(code)) continue
        own.warned.add(code)
        console.warn(`[GeoGlobe] no region with code ${code}`)
    }
    if (selection.features.length === 0) return null
    return geoOutlines({
        selectionKey: `${selection.files}:${codes.join(",")}`,
        features: selection.features,
        frame: "all",
        borders,
        detail,
    })
}

/** The turn that brings `longitude`/`latitude` round to face +z, north up: about y, then about x. */
export function globeTurn(longitude: number, latitude: number): Quaternion {
    const half = Math.PI / 360
    const y = (-90 - longitude) * half
    const x = Math.max(-90, Math.min(90, latitude)) * half
    const sx = Math.sin(x)
    const cx = Math.cos(x)
    const sy = Math.sin(y)
    const cy = Math.cos(y)
    return { x: sx * cy, y: cx * sy, z: sx * sy, w: cx * cy }
}

/** Whether a fill hides what is under it everywhere: one solid colour layer at full alpha. */
function covers(fill: readonly FillResolved[]): boolean {
    return fill.some((layer) => layer.type === "solid" && layer.blend === undefined && (layer.color[3] ?? 1) >= 1 && (layer.opacity ?? 1) >= 1)
}

function mapOf(s: GlobeValues, view: GlobeView, land: GeoOutlines, highlight: GeoOutlines | null, own: Kept): SurfaceTexture3D {
    const width = (2 * Math.PI * view.radius) / view.unit
    const key = `${width}|${JSON.stringify(s.fill)}|${JSON.stringify(s.land)}|${JSON.stringify(s.highlightFill)}`
    const cached = own.map
    if (cached && cached.key === key && cached.land === land && cached.highlight === highlight) return cached.texture
    const texture = globeMap({ width, ocean: s.fill, land: s.land, landOutlines: land, highlight: s.highlightFill, highlightOutlines: highlight })
    own.map = { key, land, highlight, texture }
    return texture
}

const tracedLand = new WeakMap<GeoOutlines, { mask: Uint8Array; coast: GlobeLineSet }>()

function lineSetsOf(s: GlobeValues, land: GeoOutlines, own: Kept): NonNullable<Kept["lineSets"]> {
    const step = s.graticuleStep
    const cached = own.lineSets
    if (cached && cached.land === land && cached.borders === s.borders && cached.step === step) return cached
    let traced = tracedLand.get(land)
    if (!traced) tracedLand.set(land, (traced = { mask: landMask(geoWorldMap(land)), coast: globeLineSet(land.lines) }))
    const graticule = step > 0 ? graticuleLineSet(step, traced.mask) : null
    const sets = { land, borders: s.borders, step, coast: traced.coast, graticule }
    own.lineSets = sets
    own.lines.clear()
    return sets
}

function drawLines(
    g3: Graphics3D,
    name: string,
    set: GlobeLineSet,
    stroke: readonly StrokeResolved[],
    s: GlobeValues,
    view: GlobeView,
    turn: Quaternion,
    own: Kept,
): void {
    stroke.forEach((layer, i) => {
        const material = globeInk(layer)
        if (!material) return
        const radius = view.radius * (1 + view.gap) + (layer.weight * view.unit) / 2
        const stroke = Paint3D.lineStroke(layer, view.unit)
        const whole = s.start <= 0 && s.end >= 1
        let from = 0
        for (const [n, part] of (whole ? [set] : globeParts(set)).entries()) {
            const [start, end] = [s.start, s.end].map((at) => Math.min(1, Math.max(0, (at * set.length - from) / part.length)))
            from += part.length
            if (!(end > start)) continue
            const slot = `${name}:${i}:${n}`
            const key = `${whole}|${start}|${end}|${radius}`
            let entry = own.lines.get(slot)
            if (entry?.key !== key) own.lines.set(slot, (entry = { key, geometry: { type: "buffer", position: globeSegments(part, start, end, radius) } }))
            g3.line({ geometry: entry.geometry, segments: true, joined: true, stroke, material, quaternion: turn, renderOrder: 2 })
        }
    })
}

const finishedMaps = new Map<string, string>()

/** The painted map laid on in a finish. The sea is told from the land by its colour, and stands in more shade: in some finishes only that tells them apart. */
function finishedMap(finish: Pick<FinishResolved, "source">): string {
    let program = finishedMaps.get(finish.source)
    if (!program) {
        program = `struct Params { sea: vec4f, ${FINISH_PARAMS} }\n${finishWgsl(finish)}
fn shade(in: SurfaceIn) -> vec4f {
  // A picture painted by the renderer lies the other way up from a mesh's own.
  let c = sample_map(vec2f(in.uv.x, 1.0 - in.uv.y));
  let wet = u.sea.a * (1.0 - smoothstep(0.02, 0.08, distance(to_srgb(c.rgb), u.sea.rgb)));
  let o = finished(c.rgb, normalize(in.normal), wet * 0.55, in);
  return vec4f(o.rgb, o.a * c.a);
}`
        finishedMaps.set(finish.source, program)
    }
    return program
}

const PICTURES: ReadonlySet<string> = new Set(["image", "video", "shader", "canvas3D"])

/** The finish a globe is laid on in: none over a picture of the world. */
export function globeFinish(s: GlobeValues): FinishResolved | null {
    const pictured = [s.fill, s.land, s.highlightFill].some((fill) => (fill as readonly FillResolved[]).some((layer) => PICTURES.has(layer.type)))
    return pictured ? null : (s.finish ?? null)
}

/** What the sphere is made of: its map in the finish, or shaded as `shading` says. */
export function globeSurface(s: GlobeValues, view: GlobeView, map: SurfaceTexture3D): Material3D {
    const finish = globeFinish(s)
    if (finish) {
        const top = covers(s.fill) ? s.fill[s.fill.length - 1] : undefined
        const [r, g, b] = top?.type === "solid" ? top.color : [0, 0, 0]
        const shader = (laid: Pick<FinishResolved, "source">) => Mat.shader(finishedMap(laid), {
            uniforms: { ...finishUniforms(finish), ...(view.stage && { fxStage: view.stage }), sea: [r, g, b, top?.type === "solid" ? 1 : 0] },
            textures: { map },
            toneMapped: false,
        })
        return { ...shader(finish), fallback: shader(PLAIN_FINISH) }
    }
    return s.shading === "flat"
        ? { lighting: { type: "unlit" }, fill: map, toneMapped: false }
        : { fill: map, roughness: 0.85 }
}

/** The globe drawn into `g3` in its own space, or nothing while its data loads. */
export function drawGlobe(g3: Graphics3D, s: GlobeValues, data: GlobeData, view: GlobeView): void {
    const own = keptBy(s)
    const land = outlinesOf(data.world, GEO_WORLD, s.borders, s.detail, own)
    if (!land) return
    const highlight = s.highlight.length > 0 ? outlinesOf(data.highlight, s.highlight, "outline", s.detail, own) : null
    const turn = globeTurn(s.longitude, s.latitude)
    const glass = s.farSide === "shown"
    const solid = covers(s.fill)
    const map = mapOf(s, view, land, highlight, own)
    const surface = globeSurface(s, view, map)
    const segments = [360, 180] as const
    const blended = !solid
    g3.mesh(
        Solid.sphere({ radius: view.radius, segments }),
        {
            material: {
                ...surface,
                ...(blended ? { transparent: true } : {}),
                ...(glass && blended ? { faces: "both" } : {}),
            } as Material3D,
            quaternion: turn,
            renderOrder: 1,
        },
    )
    // A globe that is its own picture has a rim, its stroke.
    const finish = view.stage ? null : globeFinish(s)
    if (finish && finish.outline > 0 && solid) {
        const [, outline] = finishMaterial({ color: [0, 0, 0, 1], finish })
        g3.mesh(Solid.sphere({ radius: view.radius, segments }), { material: outline, renderOrder: 0, shadow: false })
    }
    if (blended && !glass) {
        // Depth only: hides the far side's lines behind an ocean that shows the background.
        g3.mesh(
            Solid.sphere({ radius: view.radius * (1 - view.gap), segments }),
            { material: { lighting: { type: "unlit" }, fill: [0, 0, 0, 1], opacity: 0.001, transparent: true, depthWrite: true, toneMapped: false }, renderOrder: 0 },
        )
    }
    const sets = lineSetsOf(s, land, own)
    if (sets.graticule) drawLines(g3, "graticule", sets.graticule, s.graticule as StrokeResolved[], s, view, turn, own)
    drawLines(g3, "coast", sets.coast, s.coast as StrokeResolved[], s, view, turn, own)
}
