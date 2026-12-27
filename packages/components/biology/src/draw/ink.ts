import {
    FINISH_PARAMS, finishUniforms, finishWgsl, Mat, PLAIN_FINISH, seriesColor, Types, themeColor,
    type FillResolved, type FinishResolved, type Material3D, type ShaderOptions3D, type StrokeResolved, type Transform3D,
    // Named so the emitted types reach these through the sdk, not core.
    type Finish as _Finish,
    type Stroke as _Stroke,
} from "@motionscript/sdk"

/** A share of something, 0 to 1, as a slider of percentages. */
const SHARE = { min: 0, max: 1, step: 0.01, scale: 100, unit: "%" } as const

/** How far light crosses a part of glass, in the mesh's units (nanometres): about one atom. */
const GLASS_THICKNESS = 0.3

/** The ink every component outlines and shades with. Never the theme's `ink`, which is light on a dark theme: shade is dark on any. */
export const INK = "#16255c"

/** A fill a molecule can wear: one flat colour. */
export const FLAT = { types: ["solid"], blend: false, opacity: false } as const

/** What every molecule shares: its outline and how it takes the light. */
export const inkEntries = {
    /** The outline, its weight in pixels of a 1080-line picture; empty draws none. */
    stroke: Types.stroke({ weight: 2, fill: INK }, FLAT),
    /** `print` shades in dots of ink like a printed page, `soft` like clay, `flat` not at all; `lit` is a material under the scene's lights, as a mesh is. */
    shading: Types.oneOf(["print", "soft", "flat", "lit"], { default: "print" }),
    /** With `lit`: from a mirror gloss, at 0, to matt. */
    roughness: Types.number(0.5, SHARE),
    /** With `lit`: from plastic, at 0, to metal. */
    metalness: Types.number(0, SHARE),
    /** With `lit`: how much light passes through, tinted by each part's colour. */
    glass: Types.number(0, SHARE),
    /** How each colour is laid on under the scene's light, in place of `shading`: one of the theme's finishes. */
    finish: Types.finish,
}

export type Shading = "print" | "soft" | "flat" | "lit"

/** `u.shading` in the ink programs; `lit` has a program of its own, which reads none. */
const SHADING: Readonly<Record<Shading, number>> = { print: 0, soft: 1, flat: 2, lit: 1 }

/** What a node says of how its shapes are coloured. */
export interface InkLook {
    readonly stroke: readonly StrokeResolved[]
    readonly shading: Shading
    readonly finish?: FinishResolved | null
    readonly roughness: number
    readonly metalness: number
    readonly glass: number
}

export type Rgba = [number, number, number, number]

/** A fill's flat colour with its alpha; clear for an empty one. */
export function flatColor(fill: readonly FillResolved[] | undefined): Rgba {
    const layer = fill?.find((l) => l.type === "solid")
    if (layer?.type !== "solid") return [0, 0, 0, 0]
    return [layer.color[0], layer.color[1], layer.color[2], (layer.color[3] ?? 1) * (layer.opacity ?? 1)]
}

/** The colour to draw dots in with no outline to take it from: alpha 0 has the shader darken each colour itself. */
export function inkUniforms({ stroke, shading, finish, roughness, metalness }: InkLook) {
    const layer = stroke[0]
    const color = layer ? flatColor(layer.fill as readonly FillResolved[]) : ([0, 0, 0, 0] as Rgba)
    return { ink: color, shading: SHADING[shading], line: 0, roughness, metalness, ...(finish && finishUniforms(finish)) }
}

/** How thick an outline is drawn, `0` for none. */
export function outlineWeight(stroke: readonly StrokeResolved[]): number {
    const layer = stroke[0]
    return layer && flatColor(layer.fill as readonly FillResolved[])[3] > 0 ? Math.max(0, layer.weight) : 0
}

export type InkPass = { readonly material: Material3D; readonly transform?: Transform3D }

/** Each finished program's stand-in, for a finish that does not compile. */
const plainOf = new Map<string, string>()

/**
 * The passes of one shape: itself, then its outline, which is the shape again, a little larger, seen from behind. The
 * shader reads `u.line`, the outline's weight, and adds `edge(…)` to what it draws.
 * Only the shape casts a shadow, not the larger one behind it.
 */
export function inkPasses(
    program: InkProgram, look: InkLook, options: Omit<ShaderOptions3D, "uniforms"> & { readonly uniforms: Readonly<Record<string, unknown>>; readonly reach: number }, weight: number,
): InkPass[] {
    const paint = (source: string, line: number, more: object) => {
        const plain = plainOf.get(source)
        const shader = (code: string) => Mat.shader(code, { ...options, uniforms: { ...options.uniforms, line }, ...more } as never)
        return (plain ? { ...shader(source), fallback: shader(plain) } : shader(source)) as Material3D
    }
    const lit = look.shading === "lit" && !look.finish
    const glass = lit ? look.glass : 0
    const source = program(look.finish, look.shading)
    // A lit surface is brought onto the screen with the scene's light; ink is the very colour it says. Glass writes its
    // depth, so of a molecule's parts the nearest one is seen.
    const body = lit ? (glass > 0 ? { glass: { amount: glass, thickness: GLASS_THICKNESS }, depthWrite: true } : {}) : { toneMapped: false }
    const shape: InkPass = { material: paint(source, 0, body) }
    if (weight <= 0) return [shape]
    // Behind glass the larger shape would be seen through it: it is drawn after, and shows only around it.
    const outline = { faces: "back", toneMapped: false, ...(glass > 0 && { transparent: true, depthWrite: true }) }
    return [shape, { material: paint(lit ? program(null, "flat") : source, weight, outline), transform: { shadow: false } }]
}

const INK_PARAMS = "ink: vec4f, shading: f32, line: f32"
const LIT_PARAMS = "roughness: f32, metalness: f32"

const OUTLINE_WGSL = `
fn unit_scale() -> f32 { return length(to_world(vec3f(1.0, 0.0, 0.0)) - to_world(vec3f(0.0))); }

/** One pixel of a 1080-line picture at a world point, in the mesh's own units. */
fn pixel_at(world: vec3f) -> f32 {
  let right = billboard(vec3f(1.0, 0.0, 0.0), vec3f(0.0), 1.0);
  let step = 0.01 * max(distance(camera_position(), world), 0.01);
  let shown = abs(to_screen(world + right * step).x - to_screen(world).x) * viewport().x;
  return step / max(shown, 1e-4) * min(viewport().x, viewport().y) / 1080.0 / max(unit_scale(), 1e-6);
}

/** How far out an outline is pushed at a point of a part \`size\` thick: never so far that a small part is all ink. */
fn edge(at: vec3f, size: f32) -> f32 {
  if (u.line <= 0.0) { return 0.0; }
  return min(u.line * pixel_at(to_world(at)), size * 0.4);
}
`

/** Every program's `painted` says a point's colour, linear, and in w how little of any light reaches it, 0 to 1. */
const SHADE_WGSL = `
fn shade(in: SurfaceIn) -> vec4f {
  let p = painted(in);
  return inked(p.rgb, in.normal, p.w, in);
}
`

/** WGSL for a `Params` holding `ink: vec4f, shading: f32, line: f32`. */
export const INK_WGSL = `${OUTLINE_WGSL}
/** A colour under the scene's main light; \`buried\` is how little of any light reaches it, 0 to 1. */
fn inked(color: vec3f, normal: vec3f, buried: f32, in: SurfaceIn) -> vec4f {
  if (u.line > 0.0) { return vec4f(to_linear(u.ink.rgb), 1.0); }
  if (u.shading > 1.5) { return vec4f(color, 1.0); }
  let light = main_light(in);
  let n = normalize(normal);
  let facing = dot(n, light.direction) * mix(0.25, 1.0, light.shadow);
  if (u.shading > 0.5) {
    let wrapped = clamp(facing * 0.5 + 0.5, 0.0, 1.0);
    let lit = color * (0.34 + 0.76 * wrapped * wrapped) * (1.0 - 0.5 * buried);
    return vec4f(lit + vec3f(0.05) * pow(1.0 - max(dot(n, normalize(in.view)), 0.0), 3.0), 1.0);
  }
  let shade = facing - buried * 0.55;
  let grid = in.pixel * 1080.0 / min(viewport().x, viewport().y) / 7.0;
  let cell = fract(rotate(grid, 0.7)) - 0.5;
  let dark = smoothstep(0.34, -0.38, shade);
  let dots = 1.0 - smoothstep(-0.07, 0.07, length(cell) - dark * 0.74);
  let ink = mix(color * 0.42, mix(color, to_linear(u.ink.rgb), 0.62), step(0.001, u.ink.a));
  let printed = mix(color, ink, dots * step(0.001, dark));
  return vec4f(mix(printed, mix(color, sqrt(color), 0.5), smoothstep(0.8, 0.84, shade)), 1.0);
}
${SHADE_WGSL}`

const FINISHED_WGSL = `
fn inked(color: vec3f, normal: vec3f, buried: f32, in: SurfaceIn) -> vec4f {
  if (u.line > 0.0) { return vec4f(to_linear(u.ink.rgb), 1.0); }
  // in.local is a point of one ball or bar; the finish is laid over the molecule.
  var on = in;
  on.local = in.color;
  return finished(color, normal, buried, on);
}
${SHADE_WGSL}`

/** The colour as a material: the renderer lights it, as it does a mesh's. */
const LIT_WGSL = `
fn surface(in: SurfaceIn) -> Surface {
  let p = painted(in);
  var s = new_surface(in);
  s.color = p.rgb * (1.0 - 0.5 * p.w);
  s.alpha = 1.0;
  s.roughness = u.roughness;
  s.metalness = u.metalness;
  return s;
}
`

/** A program's source for a node's finish, or for its `shading` without one. */
export type InkProgram = (finish: FinishResolved | null | undefined, shading: Shading) => string

/**
 * The program `write` makes of the shared fields of `Params` and the shared functions. It declares
 * `fn painted(in: SurfaceIn) -> vec4f`, and its `vertex` sets `v.color` to where the point is on the molecule at rest,
 * in the mesh's units, so a finish's texture moves with its part. Each is written once: a source is its program's identity.
 */
export function inkProgram(write: (params: string, functions: string) => string): InkProgram {
    const plain = write(INK_PARAMS, INK_WGSL)
    const lit = write(`${INK_PARAMS}, ${LIT_PARAMS}`, `${OUTLINE_WGSL}${LIT_WGSL}`)
    const finishes = new Map<string, string>()
    const finished = (finish: Pick<FinishResolved, "source">) => {
        let source = finishes.get(finish.source)
        if (!source) finishes.set(finish.source, (source = write(`${INK_PARAMS}, ${FINISH_PARAMS}`, `${OUTLINE_WGSL}${finishWgsl(finish)}${FINISHED_WGSL}`)))
        return source
    }
    return (finish, shading) => {
        if (!finish) return shading === "lit" ? lit : plain
        const source = finished(finish)
        if (!plainOf.has(source)) plainOf.set(source, finished(PLAIN_FINISH))
        return source
    }
}

/** The colours a structure's chains take in turn: the theme's series, else ones apart in lightness as well as hue. */
export const CHAIN_FILLS = ["#2f4fa8", "#6d93e6", "#f3b73f", "#1f8f86", "#8e6fb0", "#eba0b6"].map((fill, i) => themeColor(seriesColor(i + 1), fill))
/** The theme's `accent`, else a vermilion: whatever the eye should go to. */
export const ACCENT = themeColor("accent", "#f2553d")
