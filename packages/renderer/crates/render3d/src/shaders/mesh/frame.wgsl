// Forward shading for every Scene3D drawable, in world space and linear light. The BRDF (GGX + DFG multiscatter)
// and the punctual lights are three.js r185's. geometryRoughness uses view-space normal derivatives, since its
// per-component max isn't rotation invariant.

const PI: f32 = 3.141592653589793;
const RECIPROCAL_PI: f32 = 0.3183098861837907;
const EPSILON: f32 = 1e-6;
const MAX_LIGHTS: u32 = 16u;

struct LightU {
    // x kind (0 ambient, 1 hemisphere, 2 directional, 3 point, 4 spot, 5 area, 6 a studio's panel), y shadow slot or -1
    // (area: position = centre, direction = half width, ground = half height), z and w by which of the scene's light scripts it is,
    // and its shadow looks, from 1 on
    info: vec4<f32>,
    // w: where that script has its values
    color: vec4<f32>,
    // w: the same of its shadow's; of a sun, a lamp and a spot xyz is up where it is aimed
    ground: vec4<f32>,
    // world position (point, spot), or the direction towards the light (directional,
    // hemisphere; normalized); w: which list of objects it is for, 0 where that is all
    position: vec4<f32>,
    // spot: normalized direction from target to light; w: how much of a light it is, where one was made two (`let_out`)
    direction: vec4<f32>,
    // distance, the nearest it gets brighter to (squared), coneCos, penumbraCos
    params: vec4<f32>,
};

struct ShadowU {
    // kind (0 a sun, 1 a cone, 2 all round), first layer, how many (a sun's: the finest first), filter (0 soft, 1 sharp, 2 few samples)
    info: vec4<f32>,
    // the way to the sun, or where the lamp is; of a soft box, whose map is seen from there, how much of its width and height the
    // map stands for: all in a preview, an export's sample a part
    at: vec4<f32>,
};

struct ShadowLayerU {
    // world to texels and depth
    matrix: mat4x4<f32>,
    // texels of blur for the whole depth between what blocks the light and what it falls on; the sharpest filter's width
    // and the most a blur reaches, in texels; a texel's own width, for a lamp at a distance of one
    reach: vec4<f32>,
    // how far from its middle a wider map begins to take over, and has; how much of this one there is; how deep a texel is wide. A soft
    // box's: how many times its share of an export's samples lies around there, the level its map was drawn into, and whether
    // something casts that is too far aside for it
    blend: vec4<f32>,
};

struct FrameU {
    view: mat4x4<f32>,
    proj: mat4x4<f32>,
    // view to world. A sampled lens shears the view, so its transpose is not its inverse.
    unview: mat4x4<f32>,
    // world position; w = 1 for an orthographic camera
    camera: vec4<f32>,
    // world-space +Z of the camera (the view direction three uses when orthographic); w = the background's blur
    camera_dir: vec4<f32>,
    // w: the main light's place, or -1
    ambient: vec4<f32>,
    // what the environment is multiplied by; w = 1 when there is one
    env: vec4<f32>,
    // linear rgb (what lies behind everything; black without fog), w = kind (0 none, 1 linear, 2 exp2)
    fog: vec4<f32>,
    // near, far, density; w: what the ground's missing light is raised to, to be as dark on what is painted under the scene
    fog_params: vec4<f32>,
    // mapping, exposure, shadows on, light count
    tone: vec4<f32>,
    // width, height, 1/width, 1/height
    viewport: vec4<f32>,
    // how many of those one pixel of the picture is wide and high (more where it is drawn larger, as for an export; not as many in a
    // grid of another shape), and one over each: scripts count in the picture's
    pixel: vec4<f32>,
    // which of `wide_tex` holds how much of the soft boxes is seen, and in the next how sharply it ends (x; `panels.wgsl`), and where
    // `layers` holds the mirror's picture (y) and the opaque scene (z), -1 when this frame has none;
    // w: how many of a studio's panels follow the lights
    places: vec4<f32>,
    // a mirror pass's plane (normal, offset): what is under it is cut
    clip_plane: vec4<f32>,
    // screen-space reflections: reach (0 off), thickness, strength; w: a mirror pass's fade height (0 none)
    reflections: vec4<f32>,
    // what is painted under the scene (linear, over the exposure); w = how much of it there is
    under: vec4<f32>,
    // the wide view (`prepass.wgsl`): how many texels it reaches past the picture to each side, and how many a pixel is; x
    // below 0 where there is none to read. While it is drawn: less that many and one, how many pixels a texel is, and how
    // large the picture is in it
    wide: vec4<f32>,
    // from its texels to view space at a distance of one: scale, offset
    wide_rays: vec4<f32>,
    // x: `wide_tex`'s second layer is what the sky lights, by rays (`bounced.wgsl`); y: while hits are drawn, how wide their squares are;
    // z: from 1, which of `layers` holds what rays found the smooth surfaces reflect (`reflected.wgsl`), 0 where none does;
    // w: the first of two layers of `wide_tex` with what lights the nearest thing light goes through, as the third and the second, or 0
    rays: vec4<f32>,
    // from 1, which of `layers` holds what rays found behind the glass, and which what that reflects; 0 where none does. z: in a pass over the picture, from 1, which of `wide_tex` holds what scripts pass on
    glass: vec4<f32>,
    // world to panorama directions, columns; w of the second: where the lamps past the first sixteen lights start in `stack`, from 1
    // on, 0 for none
    env_turn: array<vec4<f32>, 3>,
    // its light on matt surfaces (`environment.wgsl`'s `basis`)
    env_light: array<vec4<f32>, 9>,
    lights: array<LightU, 16>,
    shadows: array<ShadowU, 4>,
    shadow_layers: array<ShadowLayerU, 24>,
};

struct DrawU {
    // linear rgb, opacity
    color: vec4<f32>,
    // linear rgb (times strength), how much of the environment's light it takes
    emissive: vec4<f32>,
    // roughness, metalness, alphaTest, point size
    pbr: vec4<f32>,
    // x kind (0 unlit, 1 lit, 2 normal, 3 shadow, 4 background, 5 toon, 6 depth), y the F_* bits, z which pictures are
    // flipped by slot, and above bit 8 the object; w how many places in a tile, across and above bit 16 up, hide the repeat
    flags: vec4<u32>,
    // where all its pictures lie: rows of a 3x2, from uvs or a projection's metres to tiles; w how strong the normal
    // map is, and how dark the occlusion
    map0: vec4<f32>,
    map1: vec4<f32>,
    // coat, its roughness; glass, its thickness
    layer0: vec4<f32>,
    // ior, the depth its tint is for (0: its thickness), dashSize (a mesh: its mirror's strength), gapSize
    layer1: vec4<f32>,
    // the glass's tint (linear), dash scale
    layer2: vec4<f32>,
    // x the G_* bits; y how each channel of `orm_tex` goes on past its edge, and above bit 16 of `finish_tex` (`held`); z where the material's layers start in `stack` (vec4s), w `layer_count`, `for_others`
    feat: vec4<u32>,
    // sheen colour (linear, times its amount), sheen roughness
    sheen: vec4<f32>,
    // brushed: its amount times (cos, sin) of its angle, and which way v runs up its map
    brushed: vec4<f32>,
    // film: its amount, ior, thickness where its picture is black and white (nm)
    film: vec4<f32>,
    // height: scale, bias; how sharply a projection's sides hand over; which of the scene's materials it is, from 1
    disp: vec4<f32>,
    // per source (colour, roughness, normal, height): noise scale, octaves, seed, kind
    noise: array<vec4<f32>, 4>,
    // a noise colour's ends (linear)
    noise_lo: vec4<f32>,
    noise_hi: vec4<f32>,
    // how many metres a unit of the mesh's own space is, along each axis; 1 where it is shaded round, 0 where flat
    unit: vec4<f32>,
    // inside it: how far red, green and blue light goes, and how much gets in
    within: vec4<f32>,
    // the tint of what comes through (linear), and how far a lamp it lets out is from its box
    through: vec4<f32>,
    // Of scattered copies, `Field::uniform` (renderer/copies.rs): rows of what puts their set in the world; then
    // (3) the mesh's lowest point, how high it reaches, how far they have grown, whether they are tall; (4) how wide the finest
    // of it is and how high it is in the world, the time; (5) the wind's way, its strength, how many gusts have
    // gone by, how long one is
    copies: array<vec4<f32>, 6>,
    // where the colour picture lies by itself (`F_FILL`): rows of a 3x2, from uvs or (`F_FILL_OBJECT`) `local_pos.xy`
    fill0: vec4<f32>,
    fill1: vec4<f32>,
    // what it is to the rays (`renderer/rays.rs`)
    ray: vec4<u32>,
};

const F_VERTEX_COLORS: u32 = 1u;
const F_FLAT: u32 = 2u;
const F_TONE_MAPPED: u32 = 4u;
const F_RECEIVE_SHADOW: u32 = 8u;
const F_FOG: u32 = 16u;
const F_INSTANCE_COLOR: u32 = 32u;
const F_OPAQUE: u32 = 64u;
const F_BILLBOARD: u32 = 128u;
const F_FLIP_SIDED: u32 = 256u;
const F_DOUBLE_SIDED: u32 = 512u;
const F_SIZE_ATTENUATION: u32 = 1024u;
const F_POINTS: u32 = 2048u;
const F_DASHED: u32 = 4096u;
// Which pictures there are.
const F_MAP: u32 = 8192u;
const F_RAMP: u32 = 16384u;
const F_NORMAL_MAP: u32 = 32768u;
const F_EMISSION_MAP: u32 = 65536u;
// The channels of `orm_tex` that say something.
const F_OCCLUSION: u32 = 131072u;
const F_ROUGHNESS: u32 = 262144u;
const F_METALNESS: u32 = 524288u;
const F_OPACITY: u32 = 1048576u;
// The pictures are projected from three sides, along the mesh's own axes, or the world's.
const F_PROJECTED: u32 = 2097152u;
const F_WORLD: u32 = 4194304u;
// In the wide view.
const F_INDIRECT: u32 = 8388608u;
// Blended by its colour alone (subtractive, multiply): not premultiplied.
const F_STRAIGHT: u32 = 16777216u;
// Added to what is behind it, which it covers only as far as it is bright.
const F_LIGHT: u32 = 67108864u;
// Nobody can say how thick it is: it shuts nothing in.
const F_OPEN: u32 = 134217728u;
// Its colour picture lies by itself, not with the others, and over the mesh's box.
const F_FILL: u32 = 268435456u;
const F_FILL_OBJECT: u32 = 536870912u;
// What it reflects is found by rays, where any are sent.
const F_FACING: u32 = 1073741824u;
// Its pictures lie by metres on its surface.
const F_METRES: u32 = 33554432u;

// draw.feat.x
const G_SHEEN: u32 = 1u;
const G_BRUSHED: u32 = 2u;
const G_BRUSHED_MAP: u32 = 4u;
const G_FILM: u32 = 8u;
const G_FILM_MAP: u32 = 16u;
const G_HEIGHT: u32 = 32u;
// Of glass, or a layer on it is.
const G_GLASS: u32 = 64u;
// Noise, shifted by what it is of (colour 0, roughness 1, normal 2, height 3).
const G_NOISE: u32 = 256u;
// Each pixel looks for the heights (`sunk.wgsl`).
const G_SUNK: u32 = 128u;
// No shadow map has it in it.
const G_CASTS_NONE: u32 = 4096u;
// Its lights' places, shifted: lamps in it or as good as in it, whose maps leave it out.
const G_LETS_OUT: u32 = 65536u;

// A picture's slot: its bindings are twice this and the next, in group 2, and its bit in `draw.flags.z` says it is flipped, the one 16 above
// that it lies by the mesh's second uvs; the last says so of the occlusion.
const S_COLOR: u32 = 0u;
const S_RAMP: u32 = 1u;
const S_NORMAL: u32 = 2u;
const S_ORM: u32 = 3u;
const S_EMISSION: u32 = 4u;
const S_FINISH: u32 = 5u;
const S_HEIGHT: u32 = 6u;

// What a pipeline's materials have. A pipeline without compiles their code out, so a plain surface pays nothing for it. No
// switch has a default: a pipeline that doesn't say (`Switches` in renderer/pipelines.rs) isn't made at all.
// It takes light as a real surface does, in bands, or is the ground (or a mesh) that shows shadows alone. None of them: it takes none.
override LIT: bool;
override TOON: bool;
override GROUND: bool;
// Heights move its vertices.
override MOVED: bool;
// Or each pixel looks for them (`sunk.wgsl`).
override SUNK: bool;
// Any picture, or what lies by the mesh's uvs as one does.
override PICTURED: bool;
// Pictures beyond the colour's own.
override MAPPED: bool;
// Its mesh or its copies have colours of their own.
override COLORED: bool;
// Noise, of anything.
override NOISY: bool;
// Its pictures are projected from three sides.
override PROJECTED: bool;
// Each part of its light beside its own sheen.
override COATED: bool;
override GLASSY: bool;
override SHEENED: bool;
override BRUSHED: bool;
override FILMED: bool;
// Layers over it (`stack.wgsl`).
override STACKED: bool;
// One of them, or what they lie on, has more than a colour, a roughness and a metalness (`covers.wgsl`).
override RICH: bool;
// Those on its edges, in its creases or on top.
override WORN: bool;
// One of them lies under many masks, or an author's, or stands out where one that has no step of its own ends.
override MASKED: bool;
// Its pictures' repeat is hidden (`pattern.wgsl`).
override BROKEN: bool;
// One lies by the mesh's second uvs.
override SECOND: bool;
// Light inside it (`subsurface.wgsl`).
override SCATTER: bool;
// A cutout, dashes, or a mirror's clip plane. A shader that may discard keeps a GPU from telling what is in front before it shades.
override CUTS: bool;
// It is drawn for scattered copies: `VsIn` holds a set's (`stood`).
override COPIES: bool;
// There may be more than sixteen lights (`lamps.wgsl`).
override MANY: bool;
// It is shaded where a ray met it (`hit.wgsl`).
override HIT: bool;
// Only which way it faces and how rough it is are asked (`fs_facing`).
override FACING: bool;
// Its vertices come by clusters, whose stage has no room for `felt`.
override CLUSTERED: bool;

@group(0) @binding(0) var<uniform> frame: FrameU;
@group(0) @binding(1) var dfg_tex: texture_2d<f32>;
@group(0) @binding(2) var lin_sampler: sampler;
@group(0) @binding(3) var shadow_tex: texture_depth_2d_array;
@group(0) @binding(4) var shadow_sampler: sampler_comparison;
// What the frame's earlier passes drew, by `frame.places`: linear, premultiplied, with mips.
@group(0) @binding(5) var layers: texture_2d_array<f32>;
@group(0) @binding(6) var mip_sampler: sampler;
// The opaque scene's view distance.
@group(0) @binding(7) var depth_tex: texture_2d<f32>;
@group(0) @binding(8) var sky_tex: texture_2d<f32>;
@group(0) @binding(9) var sky_sampler: sampler;
// The wide view: `packed_shape`, then (2) the indirect light there, and (3, 4) the soft boxes' pictures.
@group(0) @binding(10) var wide_tex: texture_2d_array<f32>;
// Depths as they are.
@group(0) @binding(11) var depth_sampler: sampler;
@group(1) @binding(0) var<uniform> draw: DrawU;
// The frame's material layers (paint_stack; their pictures are an atlas in the ramp's slot), and after them its lamps (lamps.wgsl).
@group(1) @binding(1) var<storage, read> stack: array<vec4<f32>>;
@group(2) @binding(0) var map_tex: texture_2d<f32>;
@group(2) @binding(1) var map_sampler: sampler;
@group(2) @binding(2) var ramp_tex: texture_2d<f32>;
@group(2) @binding(3) var ramp_sampler: sampler;
// @maps
// The normal in tangent space, green up; in alpha the root of how much the normals a texel stands for differ.
@group(2) @binding(4) var normal_tex: texture_2d<f32>;
@group(2) @binding(5) var normal_sampler: sampler;
// Occlusion, roughness, metalness; opacity in alpha.
@group(2) @binding(6) var orm_tex: texture_2d<f32>;
@group(2) @binding(7) var orm_sampler: sampler;
@group(2) @binding(8) var emission_tex: texture_2d<f32>;
@group(2) @binding(9) var emission_sampler: sampler;
// Which way it is brushed, and how much in blue; the film's thickness in alpha.
@group(2) @binding(10) var finish_tex: texture_2d<f32>;
@group(2) @binding(11) var finish_sampler: sampler;
@group(2) @binding(12) var height_tex: texture_2d<f32>;
@group(2) @binding(13) var height_sampler: sampler;
// The pictures of its layers, as colours and as measurements.
@group(2) @binding(14) var cover_color: texture_2d_array<f32>;
@group(2) @binding(15) var cover_color_sampler: sampler;
@group(2) @binding(16) var cover_data: texture_2d_array<f32>;
@group(2) @binding(17) var cover_data_sampler: sampler;
// Where the mesh folds (`folds.rs`).
@group(1) @binding(2) var<storage, read> folds: array<vec4<u32>>;
// What `near_folds` says at each of its vertices, if anybody asked (`felt.wgsl`).
@group(1) @binding(3) var<storage, read> felt: array<vec4<u32>>;

// @end

// How many layers the material has, 64 at most; from the ninth bit on, by a light's place, whether that is for others only;
// where there are many lights, by the lists of objects some are for.
fn layer_count() -> u32 {
    return draw.feat.w & 255u;
}

fn has(bit: u32) -> bool {
    return (draw.flags.y & bit) != 0u;
}

// What a fragment is made of besides its colour, roughness and metalness: what the mesh is, then with its layers on it.
struct Made {
    // amount, roughness
    coat: vec2<f32>,
    ior: f32,
    // 1 where its colour is measured without a sheen, as a picture's is and glass's
    measured: f32,
    // amount, thickness, the depth its tint is for (0: its thickness)
    glass: vec3<f32>,
    tint: vec3<f32>,
    // colour times amount, roughness
    sheen: vec4<f32>,
    // amount times (cos, sin) of the angle
    brushed: vec2<f32>,
    // amount, ior, thickness
    film: vec3<f32>,
    // the tint of what comes through, how much light gets in
    body: vec4<f32>,
    // and only with layers
    emission: vec3<f32>,
    occlusion: f32,
    solid: f32,
    // how much rougher the bumps a pixel can't show make it
    unseen: f32,
};
var<private> made: Made;

fn made_itself() -> Made {
    return Made(
        draw.layer0.xy, draw.layer1.x, select(0.0, 1.0, has(F_MAP) || draw.layer0.z != 0.0), vec3<f32>(draw.layer0.zw, draw.layer1.y), draw.layer2.rgb,
        draw.sheen, draw.brushed.xy, draw.film.xyw, vec4<f32>(draw.through.rgb, draw.within.w), draw.emissive.rgb, 1.0, 1.0, 0.0,
    );
}
