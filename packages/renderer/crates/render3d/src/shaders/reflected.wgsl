// Reflections by rays: one off each pixel of a smooth surface, the way a mirror there would send it, each always the same. What it
// meets is shaded by its own scripts (mesh/hit.wgsl). A rougher surface shows that softened, as wide as its light comes from around
// the mirror's way: so there is no noise, and nothing to even out from frame to frame.

struct ReflectedU {
    // from the picture to the world
    unproject: mat4x4<f32>,
    // where the eye is; w: 1 where it sees along one way
    eye: vec4<f32>,
    // the way it looks; w: how wide a pixel is at a distance of one
    forward: vec4<f32>,
    // the picture's width and height; how far rays go; which of a pixel's rays it is
    size: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: ReflectedU;
@group(0) @binding(1) var<storage, read> ray_world: array<vec4<f32>>;
// Of each pixel its distance, its roughness (0: no ray is sent off it) and the normal one is sent by.
@group(0) @binding(2) var facing_tex: texture_2d<f32>;
// As in mesh/hit.wgsl. Of one that met nothing the triangle is 1; 0 where none was sent.
@group(0) @binding(3) var<storage, read_write> hits: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> found: array<vec4<u32>>;
@group(0) @binding(5) var raw_tex: texture_2d<f32>;
@group(0) @binding(6) var width_tex: texture_2d<f32>;
@group(0) @binding(7) var mip_sampler: sampler;

// As in mesh/reflection.wgsl.
const RAYS_END: f32 = 0.5;
// Rougher than this, what is reflected is softened over more than a pixel, and one ray does.
const ONE_RAY: f32 = 0.12;
// Where in a pixel its rays are sent off.
const PLACES = array<vec2<f32>, 4>(vec2<f32>(-0.125, -0.375), vec2<f32>(0.375, -0.125), vec2<f32>(0.125, 0.375), vec2<f32>(-0.375, 0.125));

struct Ray {
    start: vec3<f32>,
    way: vec3<f32>,
};

fn seen_through(pixel: vec2<f32>) -> Ray {
    let ndc = pixel / u.size.xy * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0);
    let far = u.unproject * vec4<f32>(ndc, 0.5, 1.0);
    if (u.eye.w > 0.5) {
        let near = u.unproject * vec4<f32>(ndc, 1.0, 1.0);
        return Ray(near.xyz / near.w, u.forward.xyz);
    }
    return Ray(u.eye.xyz, normalize(far.xyz / far.w - u.eye.xyz));
}

fn normal_of(packed: vec2<f32>) -> vec3<f32> {
    let z = 1.0 - abs(packed.x) - abs(packed.y);
    let t = saturate(-z);
    return normalize(vec3<f32>(packed + select(vec2<f32>(t), vec2<f32>(-t), packed >= vec2<f32>(0.0)), z));
}

fn width_at(distance: f32) -> f32 {
    return u.forward.w * select(distance, 1.0, u.eye.w > 0.5);
}

// Where a pixel's surface is.
fn place_of(pixel: vec2<f32>, distance: f32) -> vec3<f32> {
    let ray = seen_through(pixel);
    let off = dot(ray.start - u.eye.xyz, u.forward.xyz);
    return ray.start + ray.way * ((distance - off) / dot(ray.way, u.forward.xyz));
}

// How the normal changes on the way to the pixel beside; w: 1 where that one is on the same face, so that what is between them is too.
fn turning(pixel: vec2<i32>, p: vec3<f32>, own: vec4<f32>, n: vec3<f32>, to: vec2<i32>) -> vec4<f32> {
    let there = pixel + to;
    if (any(there < vec2<i32>(0)) || any(there >= vec2<i32>(u.size.xy))) {
        return vec4<f32>(0.0);
    }
    let other = textureLoad(facing_tex, there, 0);
    let m = normal_of(other.zw);
    let d = place_of(vec2<f32>(there) + 0.5, other.x) - p;
    let same = other.y > 0.0 && dot(m, n) > 0.8 && abs(dot(d, normalize(m + n))) < 0.1 * length(d);
    return select(vec4<f32>(0.0), vec4<f32>(m - n, 1.0), same);
}

@compute @workgroup_size(8, 8)
fn aim(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = vec2<u32>(u.size.xy);
    if (any(id.xy >= size)) {
        return;
    }
    let at = (id.y * size.x + id.x) * 2u;
    let facing = textureLoad(facing_tex, id.xy, 0);
    if (facing.y <= 0.0 || facing.y >= RAYS_END || (u.size.w > 0.0 && facing.y > ONE_RAY)) {
        hits[at] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
        hits[at + 1u] = vec4<u32>(0u);
        return;
    }
    let pixel = vec2<i32>(id.xy);
    let middle = normal_of(facing.zw);
    let p = place_of(vec2<f32>(pixel) + 0.5, facing.x);
    var to = PLACES[u32(u.size.w)];
    let across = turning(pixel, p, facing, middle, vec2<i32>(i32(sign(to.x)), 0));
    let down = turning(pixel, p, facing, middle, vec2<i32>(0, i32(sign(to.y))));
    to = to * vec2<f32>(across.w, down.w);
    let n = normalize(middle + across.xyz * abs(to.x) + down.xyz * abs(to.y));
    let seen = seen_through(vec2<f32>(pixel) + 0.5 + to);
    // On the plane through the pixel's middle, or as far off where that is seen from its edge.
    let slant = dot(seen.way, middle);
    let there = select(p, seen.start + seen.way * (dot(p - seen.start, middle) / slant), slant < -0.05);
    let way = reflect(seen.way, n);
    let start = there + n * (width_at(facing.x) * 0.5);
    let met = meet(start, way, u.size.z);
    if (met.copy == RAY_NOTHING) {
        hits[at] = vec4<u32>(bitcast<u32>(u.size.z), 1u, RAY_NOTHING, RAY_NOTHING);
    } else {
        hits[at] = vec4<u32>(bitcast<u32>(met.t), met.triangle, met.copy, ray_drawn(met.copy).x);
    }
    hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(start), packed_way(way));
}

// Of the things light goes through that a pixel's ray goes past, the next: `hits` has the one before, or gets the `first`.
fn go_through(id: vec3<u32>, first: bool) {
    let size = vec2<u32>(u.size.xy);
    if (any(id.xy >= size)) {
        return;
    }
    let at = (id.y * size.x + id.x) * 2u;
    let end = found[at];
    let sent = found[at + 1u];
    let way = unpacked_way(sent.w);
    var start = bitcast<vec3<f32>>(sent.xyz);
    var most = bitcast<f32>(end.x);
    var goes = end.w != RAY_NOTHING || end.y == 1u;
    if (!first) {
        let before = hits[at];
        goes = before.w != RAY_NOTHING;
        // On from there, by more than the numbers are off.
        let last = bitcast<vec3<f32>>(hits[at + 1u].xyz) + way * bitcast<f32>(before.x) * 1.0001;
        let past = last + way * (max(abs(last.x), max(abs(last.y), abs(last.z))) * 1e-5);
        most = most - dot(past - start, way);
        start = past;
    }
    var met = Met(0.0, 0u, RAY_NOTHING);
    if (goes) {
        met = meet_in(bitcast<u32>(ray_world[0].z), start, way, most, RAY_NOTHING);
    }
    if (met.copy == RAY_NOTHING) {
        hits[at] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
        return;
    }
    hits[at] = vec4<u32>(bitcast<u32>(met.t), met.triangle, met.copy, ray_drawn(met.copy).x);
    hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(start), sent.w);
}

@compute @workgroup_size(8, 8)
fn past_first(@builtin(global_invocation_id) id: vec3<u32>) {
    go_through(id, true);
}

@compute @workgroup_size(8, 8)
fn past_next(@builtin(global_invocation_id) id: vec3<u32>) {
    go_through(id, false);
}

// What a pixel's ray met, with what it went through before that over it.
@fragment
fn fs_over(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let hit = found[(u32(at.y) * u32(u.size.x) + u32(at.x)) * 2u];
    if (hit.w == RAY_NOTHING && hit.y == 0u) {
        discard;
    }
    let over = textureLoad(width_tex, vec2<i32>(at.xy), 0);
    return textureLoad(raw_tex, vec2<i32>(at.xy), 0) * (1.0 - over.a) + over;
}

// Nothing, where a ray met nothing: the others of its pixel are as much of it.
@fragment
fn fs_missed(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let hit = found[(u32(at.y) * u32(u.size.x) + u32(at.x)) * 2u];
    if (hit.w != RAY_NOTHING || hit.y != 1u) {
        discard;
    }
    return vec4<f32>(0.0);
}

// ─── How far it went ────────────────────────────────────────────────────────

// What a thing that moves itself says of that (`SlideU`).
struct Slide {
    went: array<vec4<f32>, 3>,
    blur: vec4<f32>,
};

struct Slides {
    // As in motion.wgsl.
    back: mat4x4<f32>,
    size: vec4<f32>,
    blur: vec4<f32>,
    lens: vec4<f32>,
    // by what it is drawn as
    all: array<Slide>,
};

@group(0) @binding(8) var<storage, read> slides: Slides;

// The ray off a pixel's middle, from what it was sent by: a way as `hits` holds it is too coarse to take from the next one's.
fn sent_off(pixel: vec2<i32>, facing: vec4<f32>) -> Ray {
    let middle = vec2<f32>(pixel) + 0.5;
    return Ray(place_of(middle, facing.x), reflect(seen_through(middle).way, normal_of(facing.zw)));
}

// How far apart the rays of this pixel and the next are `t` on, across the way they go: by the nearer of the two beside it, or the
// wrong side of an edge would tell.
fn step_to(own: Ray, t: f32, pixel: vec2<i32>, across: vec2<i32>) -> vec3<f32> {
    var out = vec3<f32>(0.0);
    var least = 1e30;
    for (var k = 0; k < 2; k = k + 1) {
        let side = 1 - 2 * k;
        let there = pixel + across * side;
        if (sent_at(there).ok) {
            let other = sent_off(there, textureLoad(facing_tex, there, 0));
            var d = other.start - own.start + (other.way - own.way) * t;
            d = d - own.way * dot(d, own.way);
            if (dot(d, d) < least) {
                least = dot(d, d);
                out = d * f32(side);
            }
        }
    }
    return out;
}

// For `motion.wgsl` to smear what is reflected by, before the picture is by how far each surface went. Nowhere: below 0 away.
@fragment
fn fs_slid(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let pixel = vec2<i32>(at.xy);
    let own = sent_at(pixel);
    if (!own.ok) {
        return vec4<f32>(0.0, 0.0, 0.0, -1.0);
    }
    let thing = found[u32(pixel.y * i32(u.size.x) + pixel.x) * 2u].w;
    let facing = textureLoad(facing_tex, pixel, 0);
    let d = facing.x;
    if (thing == RAY_NOTHING) {
        return vec4<f32>(0.0, 0.0, slides.blur.z, 6e4);
    }
    let away = min(d + own.t, 6e4);
    if (thing >= arrayLength(&slides.all)) {
        return vec4<f32>(0.0, 0.0, slides.blur.z, away);
    }
    let slide = slides.all[thing];
    let end = vec4<f32>(own.ray.start + own.ray.way * own.t, 1.0);
    let went = vec3<f32>(dot(slide.went[0], end), dot(slide.went[1], end), dot(slide.went[2], end));
    let ray = sent_off(pixel, facing);
    let across = step_to(ray, own.t, pixel, vec2<i32>(1, 0));
    let down = step_to(ray, own.t, pixel, vec2<i32>(0, 1));
    let a = dot(across, across);
    let b = dot(across, down);
    let c = dot(down, down);
    let whole = a * c - b * b;
    if (whole <= 1e-6 * a * c || all(slide.blur.xy == vec2<f32>(0.0))) {
        return vec4<f32>(0.0, 0.0, slide.blur.z, away);
    }
    let by = vec2<f32>(dot(across, went), dot(down, went));
    let alone = vec2<f32>(c * by.x - b * by.y, a * by.y - b * by.x) / whole * slide.blur.xy;

    // The picture is smeared by where the camera had this surface as well: only what the two together lack.
    let place = vec2<f32>(at.x, u.size.y - at.y) * 2.0 / u.size.xy - 1.0;
    let was = slides.back * vec4<f32>(place * select(d, 1.0, u.eye.w > 0.5), d, 1.0);
    var camera = vec2<f32>(0.0);
    if (was.w > 1e-6) {
        camera = (place - was.xy / was.w) * vec2<f32>(0.5, -0.5) * u.size.xy * slides.blur.xy;
    }
    let v = lacking(alone + camera, camera);
    return vec4<f32>(v * min(1.0, slides.size.z / max(length(v), 1e-6)), slide.blur.z, away);
}

// What smeared after `had` comes nearest to a smear by `all`: as wide each way as that is and `had` isn't.
fn lacking(all: vec2<f32>, had: vec2<f32>) -> vec2<f32> {
    let xx = all.x * all.x - had.x * had.x;
    let xy = all.x * all.y - had.x * had.y;
    let yy = all.y * all.y - had.y * had.y;
    let half = (xx - yy) * 0.5;
    let most = (xx + yy) * 0.5 + sqrt(half * half + xy * xy);
    let way = select(vec2<f32>(xy, most - xx), vec2<f32>(most - yy, xy), half >= 0.0);
    if (most <= 0.0 || dot(way, way) <= 1e-12) {
        return vec2<f32>(0.0);
    }
    return normalize(way) * (sqrt(most) * select(-1.0, 1.0, dot(way, all) >= 0.0));
}

// ─── Softened by how rough it is ────────────────────────────────────────────

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    return vec4<f32>(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

struct Sent {
    ok: bool,
    ray: Ray,
    t: f32,
};

fn sent_at(pixel: vec2<i32>) -> Sent {
    let size = vec2<i32>(u.size.xy);
    if (any(pixel < vec2<i32>(0)) || any(pixel >= size)) {
        return Sent(false, Ray(vec3<f32>(0.0), vec3<f32>(0.0)), 0.0);
    }
    let i = u32(pixel.y * size.x + pixel.x) * 2u;
    let a = found[i];
    let b = found[i + 1u];
    return Sent(a.w != RAY_NOTHING || a.y == 1u, Ray(bitcast<vec3<f32>>(b.xyz), unpacked_way(b.w)), bitcast<f32>(a.x));
}

// How far apart the rays of two pixels beside each other are where they end.
fn apart(own: Sent, t: f32, pixel: vec2<i32>, across: vec2<i32>, least: f32) -> f32 {
    var out = 1e30;
    for (var k = 0; k < 2; k = k + 1) {
        let other = sent_at(pixel + select(across, -across, k == 1));
        if (other.ok) {
            let d = other.ray.start - own.ray.start + (other.ray.way - own.ray.way) * t;
            out = min(out, length(d - own.ray.way * dot(d, own.ray.way)));
        }
    }
    return select(max(out, least * 0.25), least, out == 1e30);
}

// A lobe's width for each of its roughness squared: seven tenths of the light come from as near to the mirror's way.
const LOBE: f32 = 1.5;
const TAPS: i32 = 32;
// Of the picture's height.
const WIDEST: f32 = 0.12;

// Whether a ray was sent off a pixel, and times that how many pixels across and down what is there is softened over.
@fragment
fn fs_width(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let pixel = vec2<i32>(at.xy);
    let own = sent_at(pixel);
    if (!own.ok) {
        return vec4<f32>(0.0);
    }
    let facing = textureLoad(facing_tex, pixel, 0);
    let t = min(own.t, facing.x * 1000.0);
    let least = width_at(facing.x + t);
    let wide = LOBE * facing.y * facing.y * t;
    let most = WIDEST * u.size.y;
    return vec4<f32>(1.0, min(wide / apart(own, t, pixel, vec2<i32>(1, 0), least), most), min(wide / apart(own, t, pixel, vec2<i32>(0, 1), least), most), 0.0);
}

@fragment
fn fs_soften(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    var pixel = vec2<i32>(at.xy);
    var own = textureLoad(width_tex, pixel, 0);
    // The scene is drawn finer than its rays: at a thing's edge the nearest pixel that is on it.
    for (var k = 0; k < 8 && own.x == 0.0; k = k + 1) {
        let j = select(k, k + 1, k >= 4);
        let near = clamp(vec2<i32>(at.xy) + vec2<i32>(j % 3, j / 3) - 1, vec2<i32>(0), vec2<i32>(u.size.xy) - 1);
        own = textureLoad(width_tex, near, 0);
        pixel = select(pixel, near, own.x > 0.0);
    }
    if (own.x == 0.0) {
        return vec4<f32>(0.0);
    }
    let facing = textureLoad(facing_tex, pixel, 0);
    let sharp = textureLoad(raw_tex, pixel, 0);
    let middle = vec2<f32>(pixel) + 0.5;
    // As wide as what is around it on the whole, or the edge of a near thing before a far one would be drawn twice.
    let reach = max(max(own.y, own.z), 1.0);
    let around = textureSampleLevel(width_tex, mip_sampler, middle / u.size.xy, log2(reach) + 0.5);
    let wide = around.yz / max(around.x, 1e-3);
    if (max(wide.x, wide.y) < 0.35) {
        return sharp;
    }
    let n = normal_of(facing.zw);
    let p = place_of(middle, facing.x);
    let level = max(log2(max(sqrt(wide.x * wide.y), max(wide.x, wide.y) * 0.4)) - 0.4, 0.0);
    var sum = vec4<f32>(0.0);
    var all = 0.0;
    for (var k = 0; k < TAPS; k = k + 1) {
        let turn = f32(k) * 2.3999632;
        let to = vec2<f32>(cos(turn), sin(turn)) * (2.3 * sqrt(f32(k) / f32(TAPS)));
        let there = middle + to * wide;
        let uv = there / u.size.xy;
        if (any(uv <= vec2<f32>(0.0)) || any(uv >= vec2<f32>(1.0))) {
            continue;
        }
        let q = vec2<i32>(there);
        let other = textureLoad(facing_tex, q, 0);
        // On the same face, or one that goes on from it.
        let off = abs(dot(place_of(vec2<f32>(q) + 0.5, other.x) - p, n)) / max(facing.x, 1e-6);
        let same = select(0.0, saturate(dot(normal_of(other.zw), n) * 8.0 - 6.5) * saturate(1.5 - off * 30.0), other.y > 0.0) + select(0.0, 1e-3, k == 0);
        if (same <= 0.0) {
            continue;
        }
        let w = same * exp(-0.5 * dot(to, to));
        sum = sum + textureSampleLevel(raw_tex, mip_sampler, uv, level) * w;
        all = all + textureSampleLevel(width_tex, mip_sampler, uv, level).x * w;
    }
    let soft = sum / max(all, 1e-4);
    return mix(sharp, soft, smoothstep(0.35, 1.0, max(wide.x, wide.y)));
}
