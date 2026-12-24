// Forward shading for every Scene3D drawable, in world space and linear light. The BRDF (GGX + DFG multiscatter)
// and the punctual lights are three.js r185's. geometryRoughness uses view-space normal derivatives, since its
// per-component max isn't rotation invariant.

const PI: f32 = 3.141592653589793;
const RECIPROCAL_PI: f32 = 0.3183098861837907;
const EPSILON: f32 = 1e-6;
const MAX_LIGHTS: u32 = 16u;

struct LightU {
    // x kind (0 ambient, 1 hemisphere, 2 directional, 3 point, 4 spot, 5 area), y shadow slot or -1
    // (area: position = centre, direction = half width, ground = half height)
    info: vec4<f32>,
    color: vec4<f32>,
    ground: vec4<f32>,
    // world position (point, spot), or the direction towards the light (directional,
    // hemisphere; normalized)
    position: vec4<f32>,
    // spot: normalized direction from target to light
    direction: vec4<f32>,
    // distance, decay, coneCos, penumbraCos
    params: vec4<f32>,
};

struct ShadowU {
    matrix: mat4x4<f32>,
    // bias, normalBias, radius, mapSize
    params: vec4<f32>,
    // kind (0 2D map, 1 point cube), near, far, first array layer
    extra: vec4<f32>,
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
    ambient: vec4<f32>,
    // what the environment is multiplied by; w = 1 when there is one
    env: vec4<f32>,
    // linear rgb (what lies behind everything; black without fog), w = kind (0 none, 1 linear, 2 exp2)
    fog: vec4<f32>,
    // near, far, density
    fog_params: vec4<f32>,
    // mapping, exposure, shadows on, light count
    tone: vec4<f32>,
    // width, height, 1/width, 1/height
    viewport: vec4<f32>,
    // where `layers` holds the indirect light, the mirror's picture and the opaque scene; -1 when this frame has none
    places: vec4<f32>,
    // a mirror pass's plane (normal, offset): what is under it is cut
    clip_plane: vec4<f32>,
    // screen-space reflections: reach (0 off), thickness, strength; w: a mirror pass's fade height (0 none)
    reflections: vec4<f32>,
    // world to panorama directions, columns
    env_turn: array<vec4<f32>, 3>,
    // its light on matt surfaces (`environment.wgsl`'s `basis`)
    env_light: array<vec4<f32>, 9>,
    lights: array<LightU, 16>,
    shadows: array<ShadowU, 4>,
};

struct DrawU {
    // linear rgb, opacity
    color: vec4<f32>,
    // linear rgb (times strength)
    emissive: vec4<f32>,
    // roughness, metalness, alphaTest, point size
    pbr: vec4<f32>,
    // x kind (0 basic, 1 standard, 2 normal, 3 shadow, 4 background, 5 phong,
    // 6 toon, 7 depth), y bits
    flags: vec4<u32>,
    // phong: specular (linear rgb), shininess
    spec: vec4<f32>,
    // the map's uv transform (three's Texture.matrix), rows of a 3x2
    map0: vec4<f32>,
    map1: vec4<f32>,
    // clearcoat, clearcoat roughness, transmission, thickness
    layer0: vec4<f32>,
    // ior, attenuation distance (-1 infinite), dashSize (a standard mesh: its mirror's strength), gapSize
    layer1: vec4<f32>,
    // attenuation colour (linear), dash scale
    layer2: vec4<f32>,
    // the other maps' uv offset and scale: normal, roughness, metalness,
    // emission, ao, alpha. map0.w and map1.w are normalScale, flags.w the ao
    // intensity's bits, flags.z which maps are flipped.
    maps: array<vec4<f32>, 6>,
    // The layers beyond three's core set: x the G_* bits, y which extra maps are flipped; z where the material's
    // stack starts in `stack` (vec4s), w its layers.
    feat: vec4<u32>,
    // sheen colour (linear, times its weight), sheen roughness
    sheen: vec4<f32>,
    // anisotropy times (cos, sin) of its rotation
    aniso: vec4<f32>,
    // iridescence, its ior, thickness min and max (nm)
    irid: vec4<f32>,
    // displacement scale, bias; triplanar sharpness
    disp: vec4<f32>,
    // per source (map, roughness, normal, displacement): noise scale, octaves, seed, kind
    noise: array<vec4<f32>, 4>,
    // a noise map's colours at 0 and 1 (linear)
    noise_lo: vec4<f32>,
    noise_hi: vec4<f32>,
    // uv offset and scale of the anisotropy, iridescence thickness and displacement maps
    xmaps: array<vec4<f32>, 3>,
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
const F_MAP: u32 = 4096u;
const F_MAP_FLIP_Y: u32 = 8192u;
const F_DASHED: u32 = 16384u;
const F_GRADIENT: u32 = 32768u;
const F_GRADIENT_FLIP_Y: u32 = 65536u;
const F_NORMAL_MAP: u32 = 131072u;
const F_ROUGHNESS_MAP: u32 = 262144u;
const F_METALNESS_MAP: u32 = 524288u;
const F_EMISSION_MAP: u32 = 1048576u;
const F_AO_MAP: u32 = 2097152u;
const F_ALPHA_MAP: u32 = 4194304u;
// In the depth and normal pass, so the indirect layer is about this surface.
const F_INDIRECT: u32 = 8388608u;
// Blended by its colour alone (subtractive, multiply): not premultiplied.
const F_STRAIGHT: u32 = 16777216u;

// draw.feat.x
const G_SHEEN: u32 = 1u;
const G_ANISOTROPY: u32 = 2u;
const G_ANISOTROPY_MAP: u32 = 4u;
const G_IRIDESCENCE: u32 = 8u;
const G_IRIDESCENCE_MAP: u32 = 16u;
const G_DISPLACEMENT: u32 = 32u;
// Per source, shifted by its index (map 0, roughness 1, normal 2, displacement 3): sampled triplanar, or noise.
const G_TRIPLANAR: u32 = 256u;
const G_NOISE: u32 = 4096u;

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
@group(1) @binding(0) var<uniform> draw: DrawU;
@group(2) @binding(0) var map_tex: texture_2d<f32>;
@group(2) @binding(1) var map_sampler: sampler;
@group(2) @binding(2) var grad_tex: texture_2d<f32>;
@group(2) @binding(3) var grad_sampler: sampler;
// @maps
@group(2) @binding(4) var normal_tex: texture_2d<f32>;
@group(2) @binding(5) var normal_sampler: sampler;
@group(2) @binding(6) var roughness_tex: texture_2d<f32>;
@group(2) @binding(7) var roughness_sampler: sampler;
@group(2) @binding(8) var metalness_tex: texture_2d<f32>;
@group(2) @binding(9) var metalness_sampler: sampler;
@group(2) @binding(10) var emission_tex: texture_2d<f32>;
@group(2) @binding(11) var emission_sampler: sampler;
@group(2) @binding(12) var ao_tex: texture_2d<f32>;
@group(2) @binding(13) var ao_sampler: sampler;
@group(2) @binding(14) var alpha_tex: texture_2d<f32>;
@group(2) @binding(15) var alpha_sampler: sampler;
// The frame's material stacks (paint_stack); a stack's pictures are an atlas in the gradient's slot.
@group(1) @binding(1) var<storage, read> stack: array<vec4<f32>>;

// @end

fn has(bit: u32) -> bool {
    return (draw.flags.y & bit) != 0u;
}
