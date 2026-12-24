// Making an environment's map: a studio painted from its panels, a picture blurred for each roughness, two mixed into
// one, and its light on matt surfaces as nine colours.

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> Out {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return Out(vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}

struct BlurU {
    roughness: f32,
    samples: f32,
    // of the source's first level
    texels: f32,
    pad: f32,
};
struct MixU {
    level: vec4<f32>,
    // World to panorama directions, columns; the first's w is how much of it there is.
    a: array<vec4<f32>, 3>,
    b: array<vec4<f32>, 3>,
};
struct PanelU {
    // w: softness
    position: vec4<f32>,
    // w: half the width, half the height
    right: vec4<f32>,
    up: vec4<f32>,
    color: vec4<f32>,
};
struct StudioU {
    // w: panels
    floor: vec4<f32>,
    backdrop: vec4<f32>,
    panels: array<PanelU>,
};
const ROWS: u32 = 16u;
struct LightS {
    colours: array<vec4<f32>, 9>,
    // Nine to a thread, while they are added up. In workgroup memory a software adapter takes seconds to compile them.
    rows: array<vec4<f32>, 9u * ROWS>,
};
@group(0) @binding(0) var<uniform> blur: BlurU;
@group(0) @binding(0) var<uniform> mixing: MixU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var other: texture_2d<f32>;
@group(0) @binding(3) var src_sampler: sampler;
@group(0) @binding(4) var<storage, read> studio: StudioU;
@group(0) @binding(5) var<storage, read_write> light: LightS;
@group(0) @binding(6) var<storage, read> from_a: array<vec4<f32>, 9>;
@group(0) @binding(7) var<storage, read> from_b: array<vec4<f32>, 9>;

const PI: f32 = 3.141592653589793;

fn sky_uv(d: vec3<f32>) -> vec2<f32> {
    return vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

fn sky_dir(uv: vec2<f32>) -> vec3<f32> {
    let phi = (uv.x - 0.5) * 2.0 * PI;
    let theta = uv.y * PI;
    return vec3<f32>(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
}

// ─── The photo studio ───────────────────────────────────────────────────────

@fragment
fn fs_studio(o: Out) -> @location(0) vec4<f32> {
    let d = sky_dir(o.uv);
    // A floor that sweeps up into the backdrop.
    var c = mix(studio.floor.rgb, studio.backdrop.rgb, smoothstep(-0.45, 0.1, d.y));
    for (var i = 0u; i < u32(studio.floor.w); i = i + 1u) {
        let p = studio.panels[i];
        let facing = dot(d, p.position.xyz);
        let away = dot(p.position.xyz, p.position.xyz);
        if (facing <= 1e-4 * away || p.right.w <= 0.0 || p.up.w <= 0.0) {
            continue;
        }
        let at = d * (away / facing) - p.position.xyz;
        let half = vec2<f32>(p.right.w, p.up.w);
        let q = abs(vec2<f32>(dot(at, p.right.xyz), dot(at, p.up.xyz))) - half;
        let outside = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0);
        // Never sharper than the map can hold.
        let texel = length(d * (away / facing)) * PI / 512.0;
        let fade = p.position.w * min(half.x, half.y);
        c = mix(c, p.color.rgb, 1.0 - smoothstep(-fade - 0.5 * texel, 0.5 * texel, outside));
    }
    return vec4<f32>(min(c, vec3<f32>(60000.0)), 1.0);
}

// ─── Blurred for each roughness ─────────────────────────────────────────────

@fragment
fn fs_copy(o: Out) -> @location(0) vec4<f32> {
    return vec4<f32>(textureSampleLevel(src, src_sampler, o.uv, 0.0).rgb, 1.0);
}

// The environment as a surface of this roughness mirrors it (GGX), seen head on.
@fragment
fn fs_blur(o: Out) -> @location(0) vec4<f32> {
    let n = sky_dir(o.uv);
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.y) < 0.99);
    let t = normalize(cross(up, n));
    let b = cross(n, t);
    let alpha = max(blur.roughness * blur.roughness, 1e-3);
    var sum = vec3<f32>(0.0);
    var weight = 0.0;
    for (var i = 0u; i < u32(blur.samples); i = i + 1u) {
        let x = (f32(i) + 0.5) / blur.samples;
        let p = fract(f32(i) * 0.618033988749895) * 2.0 * PI;
        let cos_t = sqrt((1.0 - x) / (1.0 + (alpha * alpha - 1.0) * x));
        let sin_t = sqrt(max(1.0 - cos_t * cos_t, 0.0));
        let h = t * (sin_t * cos(p)) + b * (sin_t * sin(p)) + n * cos_t;
        let l = 2.0 * dot(n, h) * h - n;
        let w = dot(n, l);
        if (w > 0.0) {
            // From the mip whose texels cover what one sample stands for. Texels near the poles are small.
            let k = cos_t * cos_t * (alpha * alpha - 1.0) + 1.0;
            let pdf = alpha * alpha / (4.0 * PI * k * k);
            let texel = 2.0 * PI * PI * max(sqrt(1.0 - l.y * l.y), 0.1) / blur.texels;
            let lod = 0.5 * log2(1.0 / (blur.samples * pdf * texel)) + 1.0;
            sum = sum + textureSampleLevel(src, src_sampler, sky_uv(l), max(lod, 0.0)).rgb * w;
            weight = weight + w;
        }
    }
    return vec4<f32>(sum / max(weight, 1e-4), 1.0);
}

@fragment
fn fs_mix(o: Out) -> @location(0) vec4<f32> {
    let d = sky_dir(o.uv);
    let a = mixing.a[0].xyz * d.x + mixing.a[1].xyz * d.y + mixing.a[2].xyz * d.z;
    let b = mixing.b[0].xyz * d.x + mixing.b[1].xyz * d.y + mixing.b[2].xyz * d.z;
    let c = textureSampleLevel(src, src_sampler, sky_uv(a), mixing.level.x).rgb * mixing.a[0].w
        + textureSampleLevel(other, src_sampler, sky_uv(b), mixing.level.x).rgb * mixing.b[0].w;
    return vec4<f32>(min(c, vec3<f32>(60000.0)), 1.0);
}

// ─── Light on matt surfaces ─────────────────────────────────────────────────

// Spherical harmonics to the second band, times what a cosine lobe leaves of each band over pi: with them,
// `sum(light[i] * basis(n)[i])` is what a white matt surface facing `n` sends back. That is less than zero opposite a
// strong light, and `env_diffuse` sees to it: what holds the colours themselves above it jumps as a light moves.
fn basis(d: vec3<f32>) -> array<f32, 9> {
    return array<f32, 9>(1.0, d.y, d.z, d.x, d.x * d.y, d.y * d.z, 3.0 * d.z * d.z - 1.0, d.x * d.z, d.x * d.x - d.y * d.y);
}
const SCALE = array<f32, 9>(0.07957747, 0.15915494, 0.15915494, 0.15915494, 0.29841552, 0.29841552, 0.02486796, 0.29841552, 0.07460388);

@compute @workgroup_size(16)
fn cs_light(@builtin(local_invocation_index) id: u32) {
    let size = textureDimensions(src);
    var sum = array<vec4<f32>, 9>();
    for (var y = id; y < size.y; y = y + ROWS) {
        let v = (f32(y) + 0.5) / f32(size.y);
        let area = sin(v * PI) * (PI / f32(size.y)) * (2.0 * PI / f32(size.x));
        for (var x = 0u; x < size.x; x = x + 1u) {
            let f = basis(sky_dir(vec2<f32>((f32(x) + 0.5) / f32(size.x), v)));
            let c = textureLoad(src, vec2<u32>(x, y), 0) * area;
            for (var i = 0u; i < 9u; i = i + 1u) {
                sum[i] = sum[i] + c * f[i];
            }
        }
    }
    for (var i = 0u; i < 9u; i = i + 1u) {
        light.rows[id * 9u + i] = sum[i];
    }
    storageBarrier();
    if (id != 0u) {
        return;
    }
    let scale = SCALE;
    var c = array<vec4<f32>, 9>();
    for (var i = 0u; i < 9u; i = i + 1u) {
        for (var r = 0u; r < ROWS; r = r + 1u) {
            c[i] = c[i] + light.rows[r * 9u + i];
        }
        light.colours[i] = vec4<f32>(c[i].rgb * scale[i], 0.0);
    }
}

// Two environments' nine colours, each turned and dimmed, as one: what `cs_light` would find in the mixed map.
@compute @workgroup_size(1)
fn cs_add() {
    let a = turned(from_a, mixing.a);
    let b = turned(from_b, mixing.b);
    for (var i = 0u; i < 9u; i = i + 1u) {
        light.colours[i] = vec4<f32>(a[i] + b[i], 0.0);
    }
}

// The colours of a panorama that is looked up along `m * n`, as colours along `n`.
fn turned(given: array<vec4<f32>, 9>, m: array<vec4<f32>, 3>) -> array<vec3<f32>, 9> {
    var c = given;
    let x = m[0].xyz;
    let y = m[1].xyz;
    let z = m[2].xyz;
    let w = m[0].w;
    return array<vec3<f32>, 9>(
        c[0].rgb * w,
        first(&c, y) * w, first(&c, z) * w, first(&c, x) * w,
        second(&c, x, y) * (2.0 * w), second(&c, y, z) * (2.0 * w), second(&c, z, z) * (0.5 * w), second(&c, x, z) * (2.0 * w),
        (second(&c, x, x) - second(&c, y, y)) * (0.5 * w),
    );
}

fn first(c: ptr<function, array<vec4<f32>, 9>>, d: vec3<f32>) -> vec3<f32> {
    return (*c)[1].rgb * d.y + (*c)[2].rgb * d.z + (*c)[3].rgb * d.x;
}

// The second band is a quadratic form (its -1 is minus the direction's own length).
fn second(c: ptr<function, array<vec4<f32>, 9>>, u: vec3<f32>, v: vec3<f32>) -> vec3<f32> {
    return (*c)[4].rgb * (0.5 * (u.x * v.y + u.y * v.x)) + (*c)[5].rgb * (0.5 * (u.y * v.z + u.z * v.y))
        + (*c)[7].rgb * (0.5 * (u.x * v.z + u.z * v.x)) + (*c)[6].rgb * (2.0 * u.z * v.z - u.x * v.x - u.y * v.y)
        + (*c)[8].rgb * (u.x * v.x - u.y * v.y);
}
