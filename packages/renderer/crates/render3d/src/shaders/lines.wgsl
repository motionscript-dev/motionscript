// The band a line in pixels is drawn as: it faces the eye, and is as wide on the picture wherever it is.

struct LinesU {
    to_view: mat4x4<f32>,
    from_view: mat4x4<f32>,
    // what a pixel is at depth 1 (anywhere, without perspective), and half the line's width in pixels
    pixel: vec2<f32>,
    half: f32,
    miter_limit: f32,
    // 1 without perspective
    ortho: f32,
    near: f32,
    vertices: u32,
    pad: f32,
};
@group(0) @binding(0) var<uniform> u: LinesU;
// where, and how far along
@group(0) @binding(1) var<storage, read> points: array<vec4<f32>>;
// the points before, at both ends of and after a piece
@group(0) @binding(2) var<storage, read> pieces: array<vec4<u32>>;
// which piece, and what of it (`lines.rs`, `role`)
@group(0) @binding(3) var<storage, read> made_of: array<vec2<u32>>;
// position, normal, uv
@group(0) @binding(4) var<storage, read_write> out: array<f32>;

const NONE: u32 = 0xffffffffu;
const PI: f32 = 3.14159265;
// It lies before what it is on, so many times half its width: nearly any slope of that stays behind it.
const LIFT: f32 = 4.0;

fn seen(p: vec4<f32>) -> vec4<f32> {
    return vec4<f32>((u.to_view * vec4<f32>(p.xyz, 1.0)).xyz, p.w);
}

fn behind(p: vec4<f32>) -> bool {
    return u.ortho < 0.5 && -p.z < u.near;
}

// `p`, or where the way from it to `q` comes before the eye.
fn before(p: vec4<f32>, q: vec4<f32>) -> vec4<f32> {
    if (!behind(p)) {
        return p;
    }
    return mix(p, q, clamp((-u.near - p.z) / (q.z - p.z), 0.0, 1.0));
}

fn depth(p: vec4<f32>) -> f32 {
    return select(-p.z, 1.0, u.ortho > 0.5);
}

// In pixels.
fn flat_at(p: vec4<f32>) -> vec2<f32> {
    return p.xy / (depth(p) * u.pixel);
}

fn left(d: vec2<f32>) -> vec2<f32> {
    return vec2<f32>(-d.y, d.x);
}

fn way(from_: vec2<f32>, to: vec2<f32>, other: vec2<f32>) -> vec2<f32> {
    let d = to - from_;
    let l = length(d);
    return select(other, d / max(l, 1e-9), l > 1e-4);
}

fn put(v: u32, p: vec3<f32>, along: f32, across: f32) {
    // Moved along the ray it is seen by, so it stays where it is on the picture.
    let half = u.half * u.pixel.y * depth(vec4<f32>(p, 0.0));
    var at = p + vec3<f32>(0.0, 0.0, half * LIFT);
    var facing = vec3<f32>(0.0, 0.0, 1.0);
    if (u.ortho < 0.5) {
        let far = length(p);
        at = p * max(1.0 - half * LIFT / far, min(u.near / -p.z, 1.0));
        facing = -p / far;
    }
    let local = u.from_view * vec4<f32>(at, 1.0);
    let normal = (vec4<f32>(facing, 0.0) * u.to_view).xyz;
    let o = v * 8u;
    out[o] = local.x;
    out[o + 1u] = local.y;
    out[o + 2u] = local.z;
    out[o + 3u] = normal.x;
    out[o + 4u] = normal.y;
    out[o + 5u] = normal.z;
    out[o + 6u] = along;
    out[o + 7u] = across;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
    let v = id.x + id.y * groups.x * 64u;
    if (v >= u.vertices) {
        return;
    }
    let piece = pieces[made_of[v].x];
    let role = made_of[v].y;
    let what = role & 3u;
    let end = (role >> 2u) & 1u;
    let side = select(1.0, -1.0, ((role >> 3u) & 1u) == 1u);
    let cap = ((role >> 4u) & 1u) == 1u;
    let square = ((role >> 5u) & 1u) == 1u;
    let step = (role >> 8u) & 255u;
    let steps = (role >> 16u) & 255u;

    let a = seen(points[piece.y]);
    let b = seen(points[piece.z]);
    if (behind(a) && behind(b)) {
        put(v, vec3<f32>(0.0, 0.0, -u.near), 0.0, 0.0);
        return;
    }
    let ends = array<vec4<f32>, 2>(before(a, b), before(b, a));
    let e = ends[end];
    let flat_a = flat_at(ends[0]);
    let flat_b = flat_at(ends[1]);
    let d = way(flat_a, flat_b, vec2<f32>(1.0, 0.0));
    let long = distance(flat_a, flat_b);
    let gone = behind(select(a, b, end == 1u));

    // The way into this end's corner and out of it, and the shorter of the two pieces that meet there.
    let beside = select(piece.x, piece.w, end == 1u);
    let meets = beside != NONE && !gone;
    var into = d;
    var on = d;
    var short = long;
    if (meets) {
        let here = flat_at(e);
        let there = flat_at(before(seen(points[beside]), e));
        if (end == 1u) {
            on = way(here, there, d);
        } else {
            into = way(there, here, d);
        }
        short = min(long, distance(here, there));
    }
    let turn = into.x * on.y - into.y * on.x;
    // 1 where the corner's outside is on the left.
    let outer = select(1.0, -1.0, turn > 0.0);
    let bend = dot(into, on);
    let middle = (left(into) + left(on)) / max(1.0 + bend, 1e-6);
    // Half the turn's tangent: how far along the pieces the inside of the corner lies.
    let fits = bend > -0.9999 && u.half * abs(turn) / (1.0 + bend) <= short;

    var off = vec2<f32>(0.0);
    var across = 0.5;
    if (what == 0u) {
        off = left(d) * side;
        if (meets && fits && side != outer) {
            off = middle * side;
        }
        if (square && !gone) {
            off = off + d * select(-1.0, 1.0, end == 1u);
        }
        across = 0.5 + 0.5 * side;
    } else if (cap) {
        if (!gone) {
            // Its middle is its first rim: what is half a disc has no need of one.
            let t = select(0.0, PI * f32(step) / f32(steps), what == 2u);
            off = left(d) * cos(t) + d * select(-1.0, 1.0, end == 1u) * sin(t);
            across = 0.5 + 0.5 * cos(t);
        }
    } else if (what == 1u) {
        if (meets && fits) {
            off = -middle * outer;
            across = 0.5 - 0.5 * outer;
        }
    } else if (meets) {
        let from_ = left(into) * outer;
        let to = left(on) * outer;
        across = 0.5 + 0.5 * outer;
        if (steps == 2u) {
            // A miter, or cut off where that is too long.
            let tip = middle * outer;
            let mitered = bend > -0.9999 && length(tip) <= u.miter_limit;
            off = select(from_, to, step == 2u);
            if (step == 1u) {
                off = select((from_ + to) * 0.5, tip, mitered);
            }
        } else {
            let t = acos(clamp(bend, -1.0, 1.0)) * f32(step) / f32(steps) * -outer;
            off = vec2<f32>(from_.x * cos(t) - from_.y * sin(t), from_.x * sin(t) + from_.y * cos(t));
        }
    }
    let at = vec3<f32>(e.xy + off * u.half * u.pixel * depth(e), e.z);
    put(v, at, e.w, across);
}
