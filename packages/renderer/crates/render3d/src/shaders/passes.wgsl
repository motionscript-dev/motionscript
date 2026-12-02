// The fullscreen passes around a scene: the sky's prefiltered levels, the depth copy shaders read, bloom.

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> Out {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var o: Out;
    o.pos = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    o.uv = uv;
    return o;
}

struct PassU {
    // Sky: roughness, samples, texels of a source with mips (else 0). Bloom: threshold, strength, radius, knee.
    a: vec4<f32>,
    // 1 / source size
    texel: vec4<f32>,
};
@group(0) @binding(0) var<uniform> pass_u: PassU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var src_sampler: sampler;
@group(0) @binding(3) var base: texture_2d<f32>;

const PI: f32 = 3.141592653589793;

fn sky_uv(d: vec3<f32>) -> vec2<f32> {
    return vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

@fragment
fn fs_copy(o: Out) -> @location(0) vec4<f32> {
    return vec4<f32>(textureSampleLevel(src, src_sampler, o.uv, 0.0).rgb, 1.0);
}

// One level of the sky's map: the sky as a surface of this roughness mirrors it (GGX).
@fragment
fn fs_prefilter(o: Out) -> @location(0) vec4<f32> {
    let phi0 = (o.uv.x - 0.5) * 2.0 * PI;
    let theta0 = o.uv.y * PI;
    let n = vec3<f32>(sin(theta0) * cos(phi0), cos(theta0), sin(theta0) * sin(phi0));
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.y) < 0.99);
    let t = normalize(cross(up, n));
    let b = cross(n, t);
    let alpha = max(pass_u.a.x * pass_u.a.x, 1e-3);
    var sum = vec3<f32>(0.0);
    var weight = 0.0;
    let samples = pass_u.a.y;
    for (var i = 0u; i < u32(samples); i = i + 1u) {
        let x = (f32(i) + 0.5) / samples;
        let y = fract(f32(i) * 0.618033988749895);
        let cos_t = sqrt((1.0 - x) / (1.0 + (alpha * alpha - 1.0) * x));
        let sin_t = sqrt(max(1.0 - cos_t * cos_t, 0.0));
        let p = y * 2.0 * PI;
        let h = t * (sin_t * cos(p)) + b * (sin_t * sin(p)) + n * cos_t;
        let l = 2.0 * dot(n, h) * h - n;
        let w = dot(n, l);
        if (w > 0.0) {
            var s = vec3<f32>(0.0);
            if (pass_u.a.z > 0.0) {
                // Read from the mip whose texels cover what one sample stands for, so few samples don't speckle.
                let k = cos_t * cos_t * (alpha * alpha - 1.0) + 1.0;
                let pdf = alpha * alpha / (4.0 * PI * k * k);
                let lod = 0.5 * log2(pass_u.a.z / (samples * pdf * 4.0 * PI)) + 1.0;
                s = textureSampleLevel(src, src_sampler, sky_uv(l), max(lod, 0.0)).rgb;
            } else {
                s = min(textureSampleLevel(src, src_sampler, sky_uv(l), 0.0).rgb, vec3<f32>(64.0));
            }
            sum = sum + s * w;
            weight = weight + w;
        }
    }
    return vec4<f32>(sum / max(weight, 1e-4), 1.0);
}

fn luma(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// The first bloom level: what is brighter than the threshold, halved (13 taps, weighted against fireflies).
@fragment
fn fs_bloom_bright(o: Out) -> @location(0) vec4<f32> {
    let d = pass_u.texel.xy;
    var sum = vec3<f32>(0.0);
    var weight = 0.0;
    for (var y = -1; y <= 1; y = y + 1) {
        for (var x = -1; x <= 1; x = x + 1) {
            let c = min(textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(f32(x), f32(y)) * d * 1.5, 0.0).rgb, vec3<f32>(1000.0));
            let w = 1.0 / (1.0 + luma(c));
            sum = sum + c * w;
            weight = weight + w;
        }
    }
    let c = sum / weight;
    let peak = max(c.r, max(c.g, c.b));
    let knee = pass_u.a.x * 0.5 + 1e-4;
    let soft = clamp(peak - pass_u.a.x + knee, 0.0, 2.0 * knee);
    let keep = max(soft * soft / (4.0 * knee), peak - pass_u.a.x) / max(peak, 1e-4);
    return vec4<f32>(c * max(keep, 0.0), 1.0);
}

@fragment
fn fs_bloom_down(o: Out) -> @location(0) vec4<f32> {
    let d = pass_u.texel.xy;
    var c = textureSampleLevel(src, src_sampler, o.uv, 0.0).rgb * 0.25;
    c = c + textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(-d.x, -d.y), 0.0).rgb * 0.1875;
    c = c + textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(d.x, -d.y), 0.0).rgb * 0.1875;
    c = c + textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(-d.x, d.y), 0.0).rgb * 0.1875;
    c = c + textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(d.x, d.y), 0.0).rgb * 0.1875;
    return vec4<f32>(c, 1.0);
}

// A smaller level spread over the one above it.
@fragment
fn fs_bloom_up(o: Out) -> @location(0) vec4<f32> {
    let d = pass_u.texel.xy;
    var c = vec3<f32>(0.0);
    for (var y = -1; y <= 1; y = y + 1) {
        for (var x = -1; x <= 1; x = x + 1) {
            let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
            c = c + textureSampleLevel(src, src_sampler, o.uv + vec2<f32>(f32(x), f32(y)) * d, 0.0).rgb * w;
        }
    }
    return vec4<f32>(mix(textureSampleLevel(base, src_sampler, o.uv, 0.0).rgb, c, pass_u.a.z), 1.0);
}

@fragment
fn fs_bloom_add(o: Out) -> @location(0) vec4<f32> {
    let c = textureSampleLevel(base, src_sampler, o.uv, 0.0);
    let glow = textureSampleLevel(src, src_sampler, o.uv, 0.0).rgb * pass_u.a.y;
    return vec4<f32>(c.rgb + glow, saturate(c.a + luma(glow)));
}
