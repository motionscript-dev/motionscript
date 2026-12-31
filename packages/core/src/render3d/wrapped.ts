import type { MaterialCommon3D, SurfaceMaterial3D } from "./material";
import { shaderSource3D } from "./shader";
import type { Texture3D } from "./texture";
import { wrappedLook3D, type WrappedLook3D } from "./wrapped-maps";

/** How the picture of a wrap is cut up: square tiles, each with a rim that repeats what lies beside it, so that it may be drawn smaller. */
export const WRAP_TILE = { size: 64, rim: 4, inner: 56 } as const;
/** Pixels in a row of a wrap's map, and how many the numbers of one piece take at its start. */
export const WRAP_MAP = { width: 1024, piece: 8 } as const;

/** What {@link wrapped3D} takes. */
export interface WrappedOptions3D extends Omit<MaterialCommon3D, "type">, Pick<WrappedLook3D, "emission" | "emissionStrength"> {
    /** The two pictures the CLI's `wrap` writes. */
    color: Texture3D;
    map: Texture3D;
    /** Which mesh of the model this is, where it has several. Default 0. */
    piece?: number;
    /**
     * The surface's own relief under the photos' colour: `normal`, a picture or a noise, `orm`, `occlusion`,
     * `roughness`, `metalness` and `emission`, and how they lie, as a lit material has them. With a `size` they are
     * projected from three sides, so the mesh needs no UVs. `color`, `opacity` and `height` are not drawn.
     */
    maps?: WrappedLook3D["maps"];
    /** How strongly `maps.normal` and `maps.occlusion` count. `photo` is how much higher, in the mesh's own units, a light spot of the photos stands than a dark one: bark, stone, plaster. Default 0. */
    relief?: { normal?: number; occlusion?: number; photo?: number };
    /** Default 0.85, or 1 where `maps` has a picture of it. */
    roughness?: number;
    metalness?: number;
    /** Multiplies the colour. Default 1. */
    brightness?: number;
}

/**
 * A place on the mesh is looked up by where it is and which of six ways it faces, so the mesh needs no UVs. The map
 * says in which tile of the picture that is; neighbouring tiles hold the same colours along their seam.
 */
const sourceOf = ({ functions, body, params }: ReturnType<typeof wrappedLook3D>) => `
struct Params { piece: f32, relief: f32, roughness: f32, metalness: f32, brightness: f32${params.map((param) => `, ${param}`).join("")} }${functions}
const TILE = ${WRAP_TILE.size}.0;
const RIM = ${WRAP_TILE.rim}.0;
const INNER = ${WRAP_TILE.inner}.0;
struct Grid { origin: vec3f, cell: f32, size: vec3i, base: i32 }
struct Place { at: vec2f, found: bool }
fn entry(i: i32) -> vec3f {
  return floor(load_map(vec2u(u32(i % ${WRAP_MAP.width}), u32(i / ${WRAP_MAP.width}))).rgb * 255.0 + 0.5);
}
fn number(i: i32) -> f32 {
  let e = entry(i);
  return ((e.g * 256.0 + e.b) / 32768.0 - 1.0) * exp2(e.r - 128.0);
}
fn grid() -> Grid {
  let i = i32(u.piece) * ${WRAP_MAP.piece};
  let n = entry(i + 4);
  let b = entry(i + 5);
  return Grid(vec3f(number(i), number(i + 1), number(i + 2)), number(i + 3), vec3i(n), i32(b.r * 65536.0 + b.g * 256.0 + b.b));
}
fn place(g: Grid, p: vec3f, axis: i32, up: bool) -> Place {
  let q = (p - g.origin) / g.cell;
  let c = clamp(vec3i(floor(q)), vec3i(0), g.size - 1);
  let e = entry(g.base + (((axis * 2 + select(1, 0, up)) * g.size.z + c.z) * g.size.y + c.y) * g.size.x + c.x);
  let f = q - vec3f(c);
  let uv = select(select(f.xy, f.xz, axis == 1), f.zy, axis == 0);
  return Place(e.rg * TILE + RIM + clamp(uv, vec2f(-0.03), vec2f(1.03)) * INNER, e.b > 0.0);
}
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let dx = dpdx(in.local);
  let dy = dpdy(in.local);
  let across = cross(dpdx(in.world), dpdy(in.world));
  let faces = cross(dx, dy) * select(-1.0, 1.0, dot(across, in.normal) > 0.0);
  let g = grid();
  var n = abs(faces);
  var at = Place(vec2f(0.0), false);
  var axis = 0;
  for (var k = 0; k < 3 && !at.found; k++) {
    axis = select(select(2, 1, n.y >= n.z), 0, n.x >= n.y && n.x >= n.z);
    at = place(g, in.local, axis, faces[axis] > 0.0);
    // Whole, as FXC writes no element that a loop picks.
    n = select(n, vec3f(-1.0), vec3i(axis) == vec3i(0, 1, 2));
  }
  let whole = vec2f(size_color());
  let texel = g.cell / INNER;
  let level = clamp(log2(max(sqrt(length(dx) * length(dy)) / texel, 1.0)), 0.0, 3.0);
  let c = sample_color_level(at.at / whole, level).rgb;
  s.color = c * u.brightness;
  s.roughness = u.roughness;
  s.metalness = u.metalness;
  if (u.relief != 0.0) {
    let e = exp2(level);
    let h = vec4f(
      height(sample_color_level((at.at + vec2f(e, 0.0)) / whole, level).rgb), height(sample_color_level((at.at - vec2f(e, 0.0)) / whole, level).rgb),
      height(sample_color_level((at.at + vec2f(0.0, e)) / whole, level).rgb), height(sample_color_level((at.at - vec2f(0.0, e)) / whole, level).rgb));
    let d = clamp(vec2f(h.x - h.y, h.z - h.w) * u.relief / (2.0 * e * texel), vec2f(-1.5), vec2f(1.5));
    let slope = select(select(vec3f(d, 0.0), vec3f(d.x, 0.0, d.y), axis == 1), vec3f(0.0, d.y, d.x), axis == 0);
    let steep = length(slope);
    if (steep > 0.0001) { s.normal = normalize(in.normal - world_normal(slope) * steep); }
  }${body}
  return s;
}
fn height(c: vec3f) -> f32 { return sqrt(max(dot(c, vec3f(0.2126, 0.7152, 0.0722)), 0.0)); }`;

export function wrapped3D({ color, map, piece = 0, maps, relief: { photo = 0, ...relief } = {}, roughness, metalness, brightness = 1, emission, emissionStrength, ...common }: WrappedOptions3D): SurfaceMaterial3D {
    const look = wrappedLook3D({ maps, relief, emission, emissionStrength });
    return {
        type: "surface", ...common,
        ...shaderSource3D("Mat.wrapped", sourceOf(look), {
            uniforms: { piece, relief: photo, roughness: roughness ?? (maps?.orm ?? maps?.roughness ? 1 : 0.85), metalness: metalness ?? (maps?.orm ?? maps?.metalness ? 1 : 0), brightness, ...look.uniforms },
            textures: { color: asWritten(color, COLOR), map: asWritten(map, MAP), ...look.textures },
        }),
    };
}

// Read from the top, as they were written: the places in the map count from there.
const COLOR = { flipY: false } as const, MAP = { flipY: false, colorSpace: "linear", magFilter: "nearest", minFilter: "nearest" } as const;
const written = new Map<object, WeakMap<object, Texture3D>>([COLOR, MAP].map((as) => [as, new WeakMap()]));

/** One object for one picture: a picture given as data is sent to the GPU once for each object that holds it. */
function asWritten(texture: Texture3D, as: typeof COLOR | typeof MAP): Texture3D {
    if (typeof texture === "string") return { src: texture, ...as };
    const known = written.get(as)!;
    let made = known.get(texture);
    if (!made) known.set(texture, (made = { ...texture, ...as } as Texture3D));
    return made;
}

/** A number as the red, green and blue the shader reads it from, to 1 in 65,000. */
export function wrapNumber(value: number): [number, number, number] {
    if (value === 0) return [128, 128, 0];
    const power = Math.ceil(Math.log2(Math.abs(value)) + 1e-4), m = Math.min(65535, Math.max(0, Math.round((value / 2 ** power + 1) * 32768)));
    return [power + 128, m >> 8, m & 255];
}

/** What the shader makes of {@link wrapNumber}. */
export const wrapNumberRead = ([r, g, b]: readonly [number, number, number]) => ((g * 256 + b) / 32768 - 1) * 2 ** (r - 128);
