// Motion blur: how far each pixel moved since the frame before, and the picture smeared along it. A smear is what a pixel's
// surface goes through while the shutter is open; `(-phase - 1) / 2` on, in whole smears, is what of it a pixel gathers from.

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

struct MotionU {
    // from a pixel's place (-1 to 1, times its distance unless orthographic), its distance and one, to where the camera had it
    back: mat4x4<f32>,
    // width, height, the longest smear, how wide a tile is (px)
    size: vec4<f32>,
    // the scene's smear: how much of the way across the picture and up it, its phase
    blur: vec4<f32>,
    // the distance nothing is past, 1 when orthographic
    lens: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: MotionU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var src_sampler: sampler;
// Distances; then the smears (px across and down, phase, distance), a tile's longest, or the longest that comes over one.
@group(0) @binding(3) var data: texture_2d<f32>;
@group(0) @binding(4) var over: texture_2d<f32>;
@group(0) @binding(5) var next: texture_2d<f32>;
@group(0) @binding(6) var edges: texture_2d<f32>;

// Whether the picture is only there in places: `data.w` is below 0 where it isn't.
override PLACES: bool = false;

fn within(v: vec2<f32>) -> vec2<f32> {
    return v * min(1.0, u.size.z / max(length(v), 1e-6));
}

// ─── What the camera's own movement does ────────────────────────────────────

@fragment
fn fs_moved(o: Out) -> @location(0) vec4<f32> {
    let d = textureLoad(data, vec2<i32>(o.pos.xy), 0).r;
    let ortho = u.lens.y > 0.5;
    let far = d >= u.lens.x;
    let place = vec2<f32>(o.pos.x, u.size.y - o.pos.y) * 2.0 / u.size.xy - 1.0;
    let was = u.back * vec4<f32>(place * select(d, 1.0, ortho), d, select(1.0, 0.0, far && !ortho));
    var v = vec2<f32>(0.0);
    if (was.w > 1e-6 && any(u.blur.xy != vec2<f32>(0.0))) {
        v = within((place - was.xy / was.w) * vec2<f32>(0.5, -0.5) * u.size.xy * u.blur.xy);
    }
    return vec4<f32>(v, u.blur.z, min(d, 6e4));
}

// ─── The longest smears around ──────────────────────────────────────────────

@fragment
fn fs_tiles(o: Out) -> @location(0) vec4<f32> {
    let tile = i32(u.size.w);
    let first = vec2<i32>(o.pos.xy) * tile;
    let last = min(first + tile, vec2<i32>(u.size.xy));
    var longest = vec4<f32>(0.0);
    var most = 0.0;
    for (var y = first.y; y < last.y; y = y + 1) {
        for (var x = first.x; x < last.x; x = x + 1) {
            let v = textureLoad(data, vec2<i32>(x, y), 0);
            let long = dot(v.xy, v.xy);
            if (long > most) {
                most = long;
                longest = v;
            }
        }
    }
    return longest;
}

// Near enough that looking along either finds the same.
fn same(a: vec4<f32>, b: vec4<f32>) -> bool {
    return distance(a.xy, b.xy) < max(0.5, 0.1 * length(b.xy)) && a.z == b.z;
}

fn alike(a: vec4<f32>, b: vec4<f32>) -> bool {
    return length(a.xy - b.xy) < max(2.0, 0.35 * length(b.xy)) && abs(a.z - b.z) < 0.1;
}

@fragment
fn fs_near(o: Out) -> @location(0) vec4<f32> {
    return longest_over(o, false);
}

// The longest that isn't much as that one.
@fragment
fn fs_next(o: Out) -> @location(0) vec4<f32> {
    return longest_over(o, true);
}

fn longest_over(o: Out, besides: bool) -> vec4<f32> {
    let taken = textureLoad(over, vec2<i32>(o.pos.xy), 0);
    let count = vec2<i32>(textureDimensions(data));
    let here = vec2<i32>(o.pos.xy);
    let reach = i32(ceil(u.size.z / u.size.w)) + 1;
    var longest = vec4<f32>(0.0);
    var most = 0.0;
    for (var y = max(here.y - reach, 0); y <= min(here.y + reach, count.y - 1); y = y + 1) {
        for (var x = max(here.x - reach, 0); x <= min(here.x + reach, count.x - 1); x = x + 1) {
            let v = textureLoad(data, vec2<i32>(x, y), 0);
            let long = dot(v.xy, v.xy);
            if (long <= most) {
                continue;
            }
            // How near the way of what is in that tile comes to this one's middle.
            let way = -v.xy / u.size.w;
            let first = way * (-v.z - 1.0) * 0.5;
            let off = vec2<f32>(here - vec2<i32>(x, y)) - first;
            let t = clamp(dot(off, way) / max(dot(way, way), 1e-9), 0.0, 1.0);
            if (length(off - way * t) < 1.5 && !(besides && alike(v, taken))) {
                most = long;
                longest = v;
            }
        }
    }
    return longest;
}

// ─── The smear ──────────────────────────────────────────────────────────────

// Where an edge mixes two things that move apart: the way to the other one, and how much of the pixel is that one's.
@fragment
fn fs_edges(o: Out) -> @location(0) vec4<f32> {
    let p = vec2<i32>(o.pos.xy);
    let last = vec2<i32>(u.size.xy) - 1;
    let own = textureLoad(data, p, 0);
    var other = vec2<f32>(0.0);
    for (var y = -1; y <= 1; y = y + 1) {
        for (var x = -1; x <= 1; x = x + 1) {
            let there = textureLoad(data, clamp(p + vec2<i32>(x, y), vec2<i32>(0), last), 0);
            if (PLACES && min(there.w, own.w) < 0.0) {
                continue;
            }
            if (distance(there.xy, own.xy) > 1.0 && abs(there.w - own.w) > 0.01 * min(there.w, own.w)) {
                other = other + vec2<f32>(f32(x), f32(y));
            }
        }
    }
    if (all(other == vec2<f32>(0.0))) {
        return vec4<f32>(0.0);
    }
    let way = normalize(other) * 1.5;
    let inside = textureSampleLevel(src, src_sampler, (o.pos.xy - way) / u.size.xy, 0.0);
    let across = textureSampleLevel(src, src_sampler, (o.pos.xy + way) / u.size.xy, 0.0) - inside;
    let share = dot(textureLoad(src, p, 0) - inside, across) / max(dot(across, across), 1e-6);
    return vec4<f32>(way, saturate(share), 0.0);
}

const MOST: f32 = 48.0;

struct Seen {
    color: vec4<f32>,
    // how much of it is over the pixel asked about, at the time asked about
    there: f32,
    distance: f32,
    // 1 for what moves
    moves: f32,
};

fn seen(smear: vec4<f32>, pixel: vec2<f32>, time: f32) -> Seen {
    // What turns doesn't move the same all over: what is found says where to look for it.
    let first = landing(pixel + smear.xy * (time + (-smear.z - 1.0) * 0.5), pixel, time);
    var best = first;
    if (first.off > 0.5) {
        let second = landing(pixel + first.smear.xy * (time + (-first.smear.z - 1.0) * 0.5), pixel, time);
        if (second.off < first.off) {
            best = second;
        }
    }
    if (PLACES && best.smear.w < 0.0) {
        // What would show there is what no ray was sent for.
        return Seen(textureLoad(src, vec2<i32>(pixel), 0), 0.0, 6e4, 0.0);
    }
    let loose = max(1.5, length(best.smear.xy) * 0.06);
    let edge = textureLoad(edges, vec2<i32>(best.at), 0);
    let color = textureSampleLevel(src, src_sampler, (best.at - edge.xy) / u.size.xy, 0.0);
    return Seen(color, 1.0 - smoothstep(loose * 0.5, loose, best.off), best.smear.w, step(0.5, length(best.smear.xy)));
}

struct Landing {
    smear: vec4<f32>,
    at: vec2<f32>,
    off: f32,
};

fn landing(at: vec2<f32>, pixel: vec2<f32>, time: f32) -> Landing {
    let p = clamp(at, vec2<f32>(0.5), u.size.xy - 0.5);
    let its = textureLoad(data, vec2<i32>(p), 0);
    return Landing(its, p, length(at - its.xy * (time + (-its.z - 1.0) * 0.5) - pixel));
}

// Of one body the better of the two; of two bodies the nearer, as far as it is there.
fn either(a: Seen, b: Seen) -> Seen {
    let apart = abs(a.distance - b.distance) > 0.02 * min(a.distance, b.distance);
    if (!apart) {
        if (a.there >= b.there) {
            return a;
        }
        return b;
    }
    var front = a;
    var back = b;
    if (b.distance < a.distance) {
        front = b;
        back = a;
    }
    let color = mix(back.color, front.color, front.there);
    if (front.there > 0.5) {
        return Seen(color, front.there, front.distance, front.moves);
    }
    return Seen(color, back.there, back.distance, back.moves);
}

struct Smeared {
    @location(0) color: vec4<f32>,
    // how much of each of it is of what moves (`fs_ghosts`)
    @location(1) moving: vec4<f32>,
};

@fragment
fn fs_smear(o: Out) -> Smeared {
    let own = textureLoad(data, vec2<i32>(o.pos.xy), 0);
    let tile = o.pos.xy / u.size.w;
    let longest = textureLoad(over, vec2<i32>(tile), 0);
    let color = textureLoad(src, vec2<i32>(o.pos.xy), 0);
    let long = max(length(longest.xy), length(own.xy));
    if (long < 0.5 || (PLACES && own.w < 0.0)) {
        return Smeared(color, vec4<f32>(0.0));
    }
    let last = vec2<f32>(textureDimensions(over)) - 1.0;
    // On an edge, as many steps see what is across it as it has of the pixel.
    let edge = textureLoad(edges, vec2<i32>(o.pos.xy), 0);
    let across = o.pos.xy + edge.xy;
    let others = textureLoad(data, vec2<i32>(clamp(across, vec2<f32>(0.0), u.size.xy - 1.0)), 0);
    let count = clamp(ceil(long), select(2.0, 8.0, edge.z > 0.0 && edge.z < 1.0), MOST);
    // Points further apart than a pixel are shifted from pixel to pixel, or they show as steps.
    let noise = fract(52.9829189 * fract(dot(o.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
    let shift = mix(0.5, noise, saturate(long / count - 1.0));
    var total = vec4<f32>(0.0);
    var moving = vec4<f32>(0.0);
    for (var i = 0.0; i < count; i = i + 1.0) {
        // At this time, what is seen here is what moves the longest way over it, or what is here now, a step on; if what is there
        // moves so.
        let time = (i + shift) / count;
        // Each step asks a tile up to half of one away, so one passes evenly into the next.
        let by = fract(noise + i * vec2<f32>(0.7548777, 0.5698403)) - 0.5;
        let at = vec2<i32>(clamp(tile + by, vec2<f32>(0.0), last));
        let near = textureLoad(over, at, 0);
        let beside = textureLoad(next, at, 0);
        let over_it = fract((i + 0.5) * 0.6180340) < edge.z;
        let pixel = select(o.pos.xy, across, over_it);
        let here = select(own, others, over_it);
        var s = seen(here, pixel, time);
        if (s.there < 1.0 && s.distance < here.w * 0.98) {
            // Something nearer hides where it was, and isn't here itself: what is here stands in.
            let its = textureSampleLevel(src, src_sampler, (pixel - select(edge.xy, vec2<f32>(0.0), over_it)) / u.size.xy, 0.0);
            s = Seen(mix(its, s.color, s.there), s.there, here.w, step(0.5, length(here.xy)));
        }
        if (!same(near, here)) {
            s = either(seen(near, pixel, time), s);
        }
        if (any(beside.xy != vec2<f32>(0.0)) && !same(beside, here)) {
            s = either(seen(beside, pixel, time), s);
        }
        total = total + s.color;
        moving = moving + s.color * s.moves;
    }
    return Smeared(total / count, saturate(moving / max(total, vec4<f32>(1e-6))));
}
