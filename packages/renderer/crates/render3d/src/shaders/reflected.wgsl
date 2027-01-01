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
    // For glass, as `FrameU` has them: the sky, w which level of it is seen, below 0 where none is; its turn; what is painted under the scene.
    env: vec4<f32>,
    env_turn: array<vec4<f32>, 3>,
    under: vec4<f32>,
    // x: how rough a surface is that sends no more rays; y: how far from the eye there is anything in the air
    sends: vec4<f32>,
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

// Rougher than this, what is reflected is softened over more than a pixel, and one ray does.
const ONE_RAY: f32 = 0.12;
// Where in a pixel its rays are sent off.
const PLACES = array<vec2<f32>, 4>(vec2<f32>(-0.125, -0.375), vec2<f32>(0.375, -0.125), vec2<f32>(0.125, 0.375), vec2<f32>(-0.375, 0.125));

// The squares of eight by eight pixels a pass is for, from the fifth word on: before them how many times it runs, and how many they are.
@group(0) @binding(14) var<storage, read> squares: array<u32>;
// Those of the next.
@group(0) @binding(15) var<storage, read_write> later: array<atomic<u32>>;
@group(0) @binding(16) var<storage, read_write> smooth_ones: array<atomic<u32>>;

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

const FAR: f32 = 1e30;

// Whether this ray of a pixel's is one it needs.
fn sends(facing: vec4<f32>) -> bool {
    return facing.y > 0.0 && facing.y < u.sends.x && (u.size.w == 0.0 || facing.y <= ONE_RAY);
}

// Where on its surface a pixel's ray is sent from, the normal there, and the way it is seen.
struct From {
    there: vec3<f32>,
    n: vec3<f32>,
    seen: vec3<f32>,
};

fn sent_from(pixel: vec2<i32>, facing: vec4<f32>) -> From {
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
    return From(there, n, seen.way);
}

// How many squares are in a row of a dispatch (`sort_pixels` in tiles.wgsl, `show_far` in bounced.wgsl).
const ROW: u32 = 64u;
const NOWHERE: vec2<u32> = vec2<u32>(0xffffffffu);

// The pixel of an invocation.
fn pixel_in(group: vec3<u32>, l: vec3<u32>) -> vec2<u32> {
    let k = group.y * ROW + group.x;
    if (k >= squares[3]) {
        return NOWHERE;
    }
    let square = squares[4u + k];
    return vec2<u32>(square & 0xffffu, square >> 16u) * 8u + l.xy;
}

var<workgroup> of_square: atomic<u32>;

// Which squares any rays are sent off, and which more than one a pixel. In the others none is.
@compute @workgroup_size(8, 8)
fn mark(@builtin(global_invocation_id) id: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) l: u32) {
    let size = vec2<u32>(u.size.xy);
    let there = all(id.xy < size);
    if (there) {
        let rough = textureLoad(facing_tex, id.xy, 0).y;
        if (rough > 0.0 && rough < u.sends.x) {
            atomicOr(&of_square, select(1u, 3u, rough <= ONE_RAY));
        }
    }
    workgroupBarrier();
    let sent = atomicLoad(&of_square);
    if (there && sent == 0u) {
        hits[(id.y * size.x + id.x) * 2u] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
    }
    if (l != 0u) {
        return;
    }
    let square = group.x | (group.y << 16u);
    if (sent != 0u) {
        let n = atomicAdd(&later[3], 1u);
        atomicStore(&later[4u + n], square);
        atomicMax(&later[0], ROW);
        atomicMax(&later[1], n / ROW + 1u);
        atomicMax(&later[2], 1u);
    }
    if (sent == 3u) {
        let n = atomicAdd(&smooth_ones[3], 1u);
        atomicStore(&smooth_ones[4u + n], square);
        atomicMax(&smooth_ones[0], ROW);
        atomicMax(&smooth_ones[1], n / ROW + 1u);
        atomicMax(&smooth_ones[2], 1u);
    }
}

@compute @workgroup_size(8, 8)
fn aim(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) l: vec3<u32>) {
    let id = pixel_in(group, l);
    let size = vec2<u32>(u.size.xy);
    if (any(id.xy >= size)) {
        return;
    }
    let at = (id.y * size.x + id.x) * 2u;
    let facing = textureLoad(facing_tex, id.xy, 0);
    if (!sends(facing)) {
        hits[at] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
        hits[at + 1u] = vec4<u32>(0u);
        return;
    }
    let sent = sent_from(vec2<i32>(id.xy), facing);
    let way = reflect(sent.seen, sent.n);
    let start = sent.there + sent.n * (width_at(facing.x) * 0.5);
    let met = meet(start, way, u.size.z);
    if (met.copy == RAY_NOTHING) {
        hits[at] = vec4<u32>(bitcast<u32>(u.size.z), 1u, RAY_NOTHING, RAY_NOTHING);
    } else {
        hits[at] = vec4<u32>(bitcast<u32>(met.t), met.triangle, met.copy, ray_drawn(met.copy).x);
    }
    hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(start), packed_way(way));
}

// Of the things light goes through that a pixel's ray goes past, the next: `hits` has the one before, or gets the `first`.
fn go_through(id: vec2<u32>, first: bool) {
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
    // Also of one that met nothing: beside an edge it says how what the next one met changes (`hit_here`).
    hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(start), sent.w);
    if (met.copy == RAY_NOTHING) {
        hits[at] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
        return;
    }
    hits[at] = vec4<u32>(bitcast<u32>(met.t), met.triangle, met.copy, ray_drawn(met.copy).x);
    if (atomicOr(&of_square, 1u) == 0u) {
        let n = atomicAdd(&later[3], 1u);
        atomicStore(&later[4u + n], (id.x >> 3u) | ((id.y >> 3u) << 16u));
        atomicMax(&later[0], ROW);
        atomicMax(&later[1], n / ROW + 1u);
        atomicMax(&later[2], 1u);
    }
}

@compute @workgroup_size(8, 8)
fn past_first(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) l: vec3<u32>) {
    go_through(pixel_in(group, l), true);
}

@compute @workgroup_size(8, 8)
fn past_next(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) l: vec3<u32>) {
    go_through(pixel_in(group, l), false);
}

// What a pixel's ray met, with what it went through before that over it.
@fragment
fn fs_over(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let hit = found[(u32(at.y) * u32(u.size.x) + u32(at.x)) * 2u];
    if (!sends(textureLoad(facing_tex, vec2<i32>(at.xy), 0)) || (hit.w == RAY_NOTHING && hit.y == 0u)) {
        discard;
    }
    let over = textureLoad(width_tex, vec2<i32>(at.xy), 0);
    return textureLoad(raw_tex, vec2<i32>(at.xy), 0) * (1.0 - over.a) + over;
}

// Nothing, where a ray met nothing: the others of its pixel are as much of it.
@fragment
fn fs_missed(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let hit = found[(u32(at.y) * u32(u.size.x) + u32(at.x)) * 2u];
    if (!sends(textureLoad(facing_tex, vec2<i32>(at.xy), 0)) || hit.w != RAY_NOTHING || hit.y != 1u) {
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

// ─── What is in the air on the way ──────────────────────────────────────────

// One pixel in so many across and down asks the air's script about its ray, and the others take it from those around them.
const APART: i32 = 4;

struct Ways {
    // from the eye to where a ray starts
    @location(0) from_eye: vec4<f32>,
    // w: how far it goes through the air, 0 where no ray is
    @location(1) way: vec4<f32>,
};

// Where the air ends it goes on without.
fn in_air(t: f32, distance: f32) -> f32 {
    return clamp(min(t, u.sends.y - distance), 1e-3, 6e4);
}

@fragment
fn fs_ways(@builtin(position) at: vec4<f32>) -> Ways {
    for (var k = 0; k < 4; k = k + 1) {
        let pixel = vec2<i32>(at.xy) * APART + vec2<i32>(1 + (k & 1), 1 + (k >> 1u));
        let own = sent_at(pixel);
        if (own.ok) {
            return Ways(vec4<f32>(own.ray.start - u.eye.xyz, 1.0), vec4<f32>(own.ray.way, in_air(own.t, textureLoad(facing_tex, pixel, 0).x)));
        }
    }
    return Ways(vec4<f32>(0.0), vec4<f32>(0.0));
}

// Of three by three each looked at other places (`ms_NINTHS`), and a square as wide as that has all of them, wherever it is. What goes
// another way, or not as far, counts for little.
@fragment
fn fs_haze(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let pixel = vec2<i32>(at.xy);
    let own = sent_at(pixel);
    if (!own.ok) {
        return vec4<f32>(0.0);
    }
    let t = in_air(own.t, textureLoad(facing_tex, pixel, 0).x);
    let place = at.xy / f32(APART) - 0.5;
    let first = floor(place);
    let part = place - first;
    let last = vec2<i32>(textureDimensions(raw_tex)) - 1;
    var sum = vec4<f32>(0.0);
    var all = 0.0;
    for (var k = 0; k < 16; k = k + 1) {
        let to = vec2<i32>(k & 3, k >> 2u) - 1;
        let q = clamp(vec2<i32>(first) + to, vec2<i32>(0), last);
        let other = textureLoad(width_tex, q, 0);
        if (other.w > 0.0) {
            let inside = select(select(vec2<f32>(1.0), part, to == vec2<i32>(2)), 1.0 - part, to == vec2<i32>(-1));
            let off = (other.w - t) / max(other.w, t);
            let w = inside.x * inside.y * (exp(-60.0 * (1.0 - dot(other.xyz, own.ray.way)) - 16.0 * off * off) + 1e-4);
            sum = sum + textureLoad(raw_tex, q, 0) * w;
            all = all + w;
        }
    }
    return sum / max(all, 1e-6);
}

@fragment
fn fs_through_haze(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(raw_tex, vec2<i32>(at.xy), 0);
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
// Of the picture's height.
const WIDEST: f32 = 0.12;

// Two numbers that tell a face from the next, by which way it faces and by how far off it is. Both go evenly across a picture of a flat
// one, so that a mean of them is what its middle has. The first is never 0.
fn told_by(facing: vec4<f32>) -> vec2<f32> {
    return vec2<f32>(1.0 + 0.5 * dot(normal_of(facing.zw), vec3<f32>(0.2, 0.9, -0.5)), 1.0 / max(facing.x, 1e-6));
}

// How many pixels across and down what is there is softened over, between the two of `told_by`; all 0 where no ray was sent.
// `part`: how wide light is spread, beside what is mirrored; `before`: how far it went already; `most_apart`: no farther apart than so
// many times what the eye's own rays would be there.
fn width_of(pixel: vec2<i32>, part: f32, before: f32, most_apart: f32) -> vec4<f32> {
    let own = sent_at(pixel);
    if (!own.ok) {
        return vec4<f32>(0.0);
    }
    let facing = textureLoad(facing_tex, pixel, 0);
    let t = min(own.t, facing.x * 1000.0);
    let least = width_at(facing.x + before + t);
    let wide = LOBE * facing.y * facing.y * part * (t + before);
    let most = WIDEST * u.size.y;
    let steps = min(vec2<f32>(apart(own, t, pixel, vec2<i32>(1, 0), least), apart(own, t, pixel, vec2<i32>(0, 1), least)), vec2<f32>(least * most_apart));
    // Where a surface turns so much from pixel to pixel that what is between their rays is missed, they are evened out with each other.
    let missed = smoothstep(4.0, 6.0, log2(max(steps.x, steps.y) / least));
    let over = max(min(vec2<f32>(wide) / steps, vec2<f32>(most)), vec2<f32>(missed));
    let told = told_by(facing);
    return vec4<f32>(told.x, over, told.y);
}

@fragment
fn fs_width(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    return width_of(vec2<i32>(at.xy), 1.0, 0.0, 1e30);
}

// How much a pixel is of the face a softened one is on, or one that goes on from it. `near`: how far off that one's plane any may be,
// whichever way it faces, as a bevel does that is narrow beside what is softened. One too rough to send a ray knows nothing, which
// isn't the sky.
fn alike(other: vec4<f32>, pixel: vec2<i32>, p: vec3<f32>, n: vec3<f32>, distance: f32, near: f32) -> f32 {
    let off = abs(dot(place_of(vec2<f32>(pixel) + 0.5, other.x) - p, n));
    let faces = max(saturate(dot(normal_of(other.zw), n) * 8.0 - 6.5), saturate(2.0 - off / near));
    return select(0.0, faces * saturate(1.5 - off / max(distance, 1e-6) * 30.0), other.y > 0.0 && other.y < u.sends.x);
}

// The widths about a place on a face, of as much of it as `most` says, or less where anything else is in that; z: which level that is.
fn around_on(uv: vec2<f32>, told: vec2<f32>, most: f32) -> vec3<f32> {
    var level = most;
    var mean = textureSampleLevel(width_tex, mip_sampler, uv, level);
    for (var k = 0; k < 6 && level > 0.0 && any(abs(mean.xw - told) > 0.005 * told); k = k + 1) {
        level = max(level - 1.5, 0.0);
        mean = textureSampleLevel(width_tex, mip_sampler, uv, level);
    }
    return vec3<f32>(mean.yz, level);
}

// One of the passes that soften what is reflected, each what the one before made: few places looked at by each are many by all.
// `share`: how much of the whole width it does, widest first, so that the last evens out what the others leave; `turn`: which way it
// begins to look; `filtered`: whether there are smaller pictures of what it reads.
fn softened(at: vec2<f32>, taps: i32, share: f32, turn: f32, filtered: bool) -> vec4<f32> {
    var pixel = vec2<i32>(at);
    var own = textureLoad(width_tex, pixel, 0);
    // The scene is drawn finer than its rays: at a thing's edge the nearest pixel that is on it.
    for (var k = 0; k < 8 && own.x == 0.0; k = k + 1) {
        let j = select(k, k + 1, k >= 4);
        let near = clamp(vec2<i32>(at) + vec2<i32>(j % 3, j / 3) - 1, vec2<i32>(0), vec2<i32>(u.size.xy) - 1);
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
    let wide = around_on(middle / u.size.xy, own.xw, log2(reach) + 0.5).xy;
    if (max(wide.x, wide.y) < 0.35) {
        return sharp;
    }
    let n = normal_of(facing.zw);
    let p = place_of(middle, facing.x);
    let seen = seen_through(middle).way;
    let slope = vec2<f32>(dot(n, seen_through(middle + vec2<f32>(1.0, 0.0)).way - seen), dot(n, seen_through(middle + vec2<f32>(0.0, 1.0)).way - seen));
    let slant = slope / max(length(slope), 1e-12);
    let level = max(log2(max(sqrt(wide.x * wide.y), max(wide.x, wide.y) * 0.4)) - 0.4, 0.0);
    let near = max(wide.x, wide.y) * width_at(facing.x) * 0.1;
    var sum = vec4<f32>(0.0);
    var all = 0.0;
    for (var k = 0; k < taps; k = k + 1) {
        let angle = f32(k) * 2.3999632 + turn;
        let to = vec2<f32>(cos(angle), sin(angle)) * (2.0 * sqrt(f32(k) / f32(taps)));
        let part = exp(-0.5 * dot(to, to));
        var by = to * wide * share;
        // What falls beside a face is looked for nearer, first the way that is narrowed by its slant.
        for (var again = 0; again < 4; again = again + 1) {
            let there = middle + by;
            by = select(by - slant * dot(by, slant) * 0.7, by * 0.35, again == 2);
            if (any(there <= vec2<f32>(0.0)) || any(there >= u.size.xy)) {
                continue;
            }
            let q = vec2<i32>(there);
            let other = textureLoad(facing_tex, q, 0);
            let w = alike(other, q, p, n, facing.x, near) * part;
            if (w <= 0.0) {
                continue;
            }
            if (filtered) {
                let uv = (vec2<f32>(q) + 0.5) / u.size.xy;
                sum = sum + textureSampleLevel(raw_tex, mip_sampler, uv, around_on(uv, told_by(other), level).z) * w;
            } else {
                sum = sum + textureLoad(raw_tex, q, 0) * w;
            }
            all = all + w;
            break;
        }
    }
    return mix(sharp, sum / max(all, 1e-6), smoothstep(0.35, 1.0, max(wide.x, wide.y)));
}

@fragment
fn fs_soften(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    return softened(at.xy, 20, 0.86, 0.0, true);
}

@fragment
fn fs_soften_again(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    return softened(at.xy, 12, 0.46, 1.1, false);
}

@fragment
fn fs_soften_last(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    return softened(at.xy, 9, 0.18, 2.3, false);
}
