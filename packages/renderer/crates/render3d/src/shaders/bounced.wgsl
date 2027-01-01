// Bounced light by rays. Light is kept at spots that are fixed to the surfaces: each lies in a cell of a lattice that belongs to
// the thing it is on, and is found by its cell (`table`). Neither the eye nor the order the GPU works in moves one, so walking past
// changes nothing, and a frame is the same however it was reached. There are three kinds:
// - `SEEN`: what the picture shows. Each sends 256 rays.
// - `COLOURED`: where any ray ends. Each thing's own script says what light it sends back there (`fs_hit_matt`).
// - `COARSE`: under those, larger. Each sends 64 rays, and what these meet lights it over and over, one bounce at a time.
// The rays are the same in every frame; which of them a spot sends hangs on its cell, and `blend` evens them out.

struct BouncedU {
    // from the wide view to the world, and what is there
    unproject: mat4x4<f32>,
    // where the eye is; w: 1 where it sees along one way
    eye: vec4<f32>,
    // the way it looks; w: how wide a spot is in the picture, at a distance of one
    forward: vec4<f32>,
    up: vec4<f32>,
    // the part of the wide view that is looked from: its corner, its size
    area: vec4<u32>,
    // the light from all around but for the environment, on a matt surface: by its normal, and in w whatever that is
    around: array<vec4<f32>, 3>,
    // what the environment is multiplied by; w: 1 when there is one
    env: vec4<f32>,
    env_turn: array<vec4<f32>, 3>,
    // how much of the bounce there is, what is hidden to the power of, 1 where reflections show some of it; w: the environment is a studio, whose light the picture works out itself
    asked: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: BouncedU;
@group(0) @binding(1) var<storage, read> ray_world: array<vec4<f32>>;
// For each place: a cell's print, the spot it is (from 1), and where in the cell something was met first (`marked`).
@group(0) @binding(2) var<storage, read_write> table: array<atomic<u32>>;
// For each kind: how many spots there are, how many of them the passes before took care of, where those of this pass begin and end.
// Then for each how many of its cells get none, in 2^16ths, and whether they are put down again; and how often they were (`fit`).
@group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> spots: array<vec4<u32>>;
// What each ray ended at: a place in `table`, from 1.
@group(0) @binding(5) var<storage, read_write> ends: array<u32>;
// For each texel of the wide view what is there: the thing, two normals, the distance. Then the same of what light goes through.
@group(0) @binding(6) var<storage, read_write> texels: array<vec4<u32>>;
@group(1) @binding(0) var shape_tex: texture_2d<f32>;
@group(1) @binding(1) var sky_tex: texture_2d<f32>;
@group(1) @binding(2) var sky_sampler: sampler;
@group(1) @binding(3) var light_tex: texture_2d<f32>;
@group(1) @binding(4) var color_tex: texture_2d<f32>;
@group(1) @binding(5) var into_bounce: texture_storage_2d<rgba16float, write>;
@group(1) @binding(6) var into_sky: texture_storage_2d<rgba16float, write>;
@group(1) @binding(7) var<storage, read_write> hits: array<vec4<u32>>;
// What the rays of reflections met (`reflected.wgsl`), and what lights that.
@group(1) @binding(8) var<storage, read> far_hits: array<vec4<u32>>;
@group(1) @binding(9) var far_bounce: texture_storage_2d<rgba16float, write>;
@group(1) @binding(10) var far_sky: texture_storage_2d<rgba16float, write>;
// `squares` in reflected.wgsl.
@group(1) @binding(11) var<storage, read> far_squares: array<u32>;
@group(2) @binding(0) var<storage, read_write> args: array<u32>;

const PI: f32 = 3.141592653589793;
// As many for the spots of the picture as for the rest, which are looked for in the half after theirs. Far more than there is room for
// spots, so that `counts` says how many were asked for.
const PLACES: u32 = 2097152u;
const HALF: u32 = 1048576u;
const TRIES: u32 = 256u;

const SEEN: u32 = 0u;
const COARSE: u32 = 1u;
const COLOURED: u32 = 2u;
// Which kind a pass is for, and which round of the light between spots, or that they are put down again.
override KIND: u32 = 0u;
override ODD: u32 = 0u;

// As in renderer/bounced.rs: how many there may be of each, and where they lie in `spots`.
// No more than a pass has groups, and than a link has numbers.
const MOST = array<u32, 3>(65535u, 32768u, 131072u);
const FIRST = array<u32, 3>(0u, 655360u, 819200u);
const WORDS = array<u32, 3>(10u, 5u, 5u);
// Of `spots`: the word after them.
const LARGER: u32 = 1474560u;
const SEEN_RAYS: u32 = 256u;
const COARSE_RAYS: u32 = 64u;
// Two by two texels of each coloured spot, so many in a row.
const ROW: u32 = 512u;

// Of `texels`: nothing is there; something no ray meets.
const EMPTY: u32 = 0xffffffffu;
const UNMET: u32 = 0xfffffffeu;
// Of `ends`.
const SKY: u32 = 0xffffffffu;
const DARK: u32 = 0u;
// At a spot there was no room for.
const LOST: u32 = 0xfffffffeu;

// ─── Cells ──────────────────────────────────────────────────────────────────

struct Cell {
    copy: u32,
    // what it holds, the axis its surface mostly faces, whether along it or against, and its size as a power of two
    kind: u32,
    // along that axis in halves, and across it
    at: vec3<i32>,
};

// Off the middle of what is modelled around it, whose sides would else lie on the border between two cells.
const ASIDE: vec3<f32> = vec3<f32>(0.3719, 0.4127, 0.4361);

fn kind_of(what: u32, axis: u32, against: bool, level: i32) -> u32 {
    return what | (axis << 2u) | (select(0u, 1u, against) << 4u) | (u32(level + 128) << 5u);
}

fn axis_of(kind: u32) -> u32 {
    return (kind >> 2u) & 3u;
}

fn side_of(kind: u32) -> f32 {
    return select(1.0, -1.0, (kind & 16u) != 0u);
}

fn size_of(kind: u32) -> f32 {
    return exp2(f32(i32(kind >> 5u) - 128));
}

// A vector with that axis first, and back.
fn led(v: vec3<f32>, axis: u32) -> vec3<f32> {
    return select(select(v.xyz, v.yzx, axis == 1u), v.zxy, axis == 2u);
}

fn unled(v: vec3<f32>, axis: u32) -> vec3<f32> {
    return select(select(v.xyz, v.zxy, axis == 1u), v.yzx, axis == 2u);
}

fn steps_of(copy: u32) -> vec3<f32> {
    let w = ray_drawn(copy).w;
    return exp2(vec3<f32>(vec3<u32>(w, w >> 8u, w >> 16u) & vec3<u32>(255u)) - 128.0);
}

fn row_of(copy: u32, i: u32) -> vec3<f32> {
    return ray_world[1u + copy * COPY_WORDS + 6u + i].xyz;
}

// A place in the space a thing's cells are in, which turns and moves with it.
fn onto(copy: u32, p: vec3<f32>) -> vec3<f32> {
    if (copy >= UNMET) {
        return p;
    }
    return into_copy(copy, vec4<f32>(p, 1.0)) * steps_of(copy);
}

fn normal_onto(copy: u32, n: vec3<f32>) -> vec3<f32> {
    if (copy >= UNMET) {
        return n;
    }
    return normalize(vec3<f32>(dot(row_of(copy, 0u), n), dot(row_of(copy, 1u), n), dot(row_of(copy, 2u), n)) / steps_of(copy));
}

fn way_back(copy: u32, v: vec3<f32>) -> vec3<f32> {
    if (copy >= UNMET) {
        return v;
    }
    let q = v / steps_of(copy);
    return row_of(copy, 0u) * q.x + row_of(copy, 1u) * q.y + row_of(copy, 2u) * q.z;
}

fn back(copy: u32, q: vec3<f32>) -> vec3<f32> {
    if (copy >= UNMET) {
        return q;
    }
    return way_back(copy, q) + row_of(copy, 3u);
}

// How large a spot at `p` is, as a power of two.
fn level_at(far: f32) -> f32 {
    return log2(max(select(far, 1.0, u.eye.w > 0.5) * u.forward.w, 1e-20));
}

fn axis_faced(n: vec3<f32>) -> u32 {
    let m = abs(n);
    return select(select(0u, 2u, m.z > m.x), 1u, m.y > m.x && m.y >= m.z);
}

// The cell that `q` is in, on a surface that faces `n` there.
fn cell_at(what: u32, copy: u32, q: vec3<f32>, n: vec3<f32>, level: i32) -> Cell {
    let axis = axis_faced(n);
    let c = led(q, axis) / exp2(f32(level)) + ASIDE;
    return Cell(copy, kind_of(what, axis, led(n, axis).x < 0.0, level), vec3<i32>(floor(vec3<f32>(c.x * 2.0, c.yz))));
}

// The cell so many across from the one `q` is in, as high as the plane through `q` is there.
fn cell_beside(what: u32, copy: u32, q: vec3<f32>, n: vec3<f32>, level: i32, axis: u32, across: vec2<i32>) -> Cell {
    let size = exp2(f32(level));
    let c = led(q, axis) / size + ASIDE;
    let m = led(n, axis);
    let to = (vec2<f32>(across) + 0.5 - c.yz);
    let high = c.x - dot(m.yz, to) / select(min(m.x, -0.3), max(m.x, 0.3), m.x >= 0.0);
    return Cell(copy, kind_of(what, axis, m.x < 0.0, level), vec3<i32>(i32(floor(high * 2.0)), across));
}

// Whether any of its thing may be in a cell, by the box around that.
fn may_be_in(c: Cell) -> bool {
    if (c.copy >= UNMET) {
        return true;
    }
    let root = ray_ids(c.copy).x;
    let low = min(ray_world[root].xyz, ray_world[root + 2u].xyz);
    let high = max(ray_world[root + 1u].xyz, ray_world[root + 3u].xyz);
    let axis = axis_of(c.kind);
    // As deep as `stood_down` looks.
    let at = vec3<f32>(f32(c.at.x) * 0.5 - 0.5, vec2<f32>(c.at.yz)) - ASIDE;
    let scale = size_of(c.kind) / steps_of(c.copy);
    let a = unled(at, axis) * scale;
    let b = unled(at + vec3<f32>(1.5, 1.0, 1.0), axis) * scale;
    return all(max(a, b) >= low) && all(min(a, b) <= high);
}

fn mixed(v0: vec3<u32>) -> vec3<u32> {
    var v = v0 * 1664525u + 1013904223u;
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    v = v ^ (v >> vec3<u32>(16u));
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    return v;
}

// Where in `table` to look for a cell first, and its print: two cells with the same of both are next to impossible.
fn print_of(c: Cell) -> vec2<u32> {
    let a = mixed(vec3<u32>(c.copy, c.kind, bitcast<u32>(c.at.x)));
    let b = mixed(vec3<u32>(bitcast<u32>(c.at.y), bitcast<u32>(c.at.z), a.x));
    let d = mixed(vec3<u32>(b.x ^ a.y, b.y, b.z ^ a.z));
    return vec2<u32>(d.x % HALF + select(HALF, 0u, (c.kind & 3u) == SEEN), max(d.y, 1u));
}

fn kept(w: u32) -> vec4<f32> {
    return bitcast<vec4<f32>>(spots[w]);
}

fn keep(w: u32, v: vec4<f32>) {
    spots[w] = bitcast<vec4<u32>>(v);
}

fn first_of(what: u32, i: u32) -> u32 {
    return FIRST[what] + i * WORDS[what];
}

// The cell's place in `table`, from 1, and a spot for it where there is none. `LOST` where there is no room.
fn put(c: Cell) -> u32 {
    let what = c.kind & 3u;
    let print = print_of(c);
    if ((print.y & 0xffffu) < atomicLoad(&counts[12u + what])) {
        return LOST;
    }
    var at = print.x;
    for (var i = 0u; i < TRIES; i = i + 1u) {
        var was = atomicLoad(&table[at]);
        if (was == 0u) {
            let got = atomicCompareExchangeWeak(&table[at], 0u, print.y);
            if (got.exchanged) {
                let n = atomicAdd(&counts[what * 4u], 1u);
                if (n >= MOST[what]) {
                    return LOST;
                }
                let w = first_of(what, n);
                spots[w] = vec4<u32>(c.copy, c.kind, bitcast<u32>(c.at.x), at);
                spots[w + 1u] = vec4<u32>(bitcast<vec2<u32>>(c.at.yz), 0u, 0u);
                for (var k = 2u; k < 5u; k = k + 1u) {
                    spots[w + k] = vec4<u32>(0u);
                }
                atomicStore(&table[PLACES + at], n + 1u);
                return at + 1u;
            }
            was = got.old_value;
            if (was == 0u) {
                continue;
            }
        }
        if (was == print.y) {
            return at + 1u;
        }
        at = (at & HALF) | ((at + 1u) % HALF);
    }
    return LOST;
}

// The spot of a cell, from 1; 0 where there is none.
fn find(c: Cell) -> u32 {
    let print = print_of(c);
    var at = print.x;
    for (var i = 0u; i < TRIES; i = i + 1u) {
        let was = atomicLoad(&table[at]);
        if (was == print.y) {
            return atomicLoad(&table[PLACES + at]);
        }
        if (was == 0u) {
            return 0u;
        }
        at = (at & HALF) | ((at + 1u) % HALF);
    }
    return 0u;
}

fn spot_at(place: u32) -> u32 {
    if (place == 0u || place == LOST) {
        return 0u;
    }
    return atomicLoad(&table[PLACES + place - 1u]);
}

// Where in its cell a surface was met. Of all that are, the largest is kept, whichever ray was first.
fn marked(place: u32, c: Cell, q: vec3<f32>) {
    if (place == LOST) {
        return;
    }
    let own = led(q, axis_of(c.kind)) / size_of(c.kind) + ASIDE - vec3<f32>(f32(c.at.x) * 0.5, vec2<f32>(c.at.yz));
    let k = vec3<u32>(saturate(own * vec3<f32>(2.0, 1.0, 1.0)) * vec3<f32>(1023.0));
    atomicMax(&table[2u * PLACES + place - 1u], 0x80000000u | (k.y << 20u) | (k.z << 10u) | k.x);
}

fn cell_of(what: u32, i: u32) -> Cell {
    let w = first_of(what, i);
    let a = spots[w];
    let b = spots[w + 1u];
    return Cell(a.x, a.y, vec3<i32>(bitcast<i32>(a.z), bitcast<vec2<i32>>(b.xy)));
}

// ─── The passes' shares ─────────────────────────────────────────────────────

// Takes up the spots of a kind that came since the last time: a pass over them is dispatched by `args`. `ODD`: only where `fit` had
// them put down again.
@compute @workgroup_size(1)
fn next() {
    let k = KIND * 4u;
    if (ODD == 1u && atomicLoad(&counts[15]) == 0u) {
        args[0] = 0u;
        args[3] = 0u;
        return;
    }
    let all = min(atomicLoad(&counts[k]), MOST[KIND]);
    let done = atomicLoad(&counts[k + 1u]);
    atomicStore(&counts[k + 1u], all);
    atomicStore(&counts[k + 2u], done);
    atomicStore(&counts[k + 3u], all);
    args[0] = all - done;
    args[1] = 1u;
    args[2] = 1u;
    args[3] = (all - done + 63u) / 64u;
    args[4] = 1u;
    args[5] = 1u;
}

// How many cells of a kind were asked for, of how many there is room for.
fn crowd(what: u32) -> f32 {
    return f32(atomicLoad(&counts[what * 4u])) / (f32(MOST[what]) * 0.95);
}

// How much larger spots are than they would be, as a power of two. Every ray reads it, so it lies away from what they count in.
fn larger(what: u32) -> f32 {
    let both = spots[LARGER].xy;
    return bitcast<f32>(select(both.y, both.x, what == SEEN));
}

// Where a kind has more cells than there is room for spots, which of them got one hung on which came first. Then they are all put
// down again, as much larger as it takes. How much hangs on how many there are and not on a step, so nothing jumps as the eye moves.
// Where things are so many that this doesn't help, a share told by their prints alone gets none at last, and the frame says so. `KIND`
// is `SEEN`, or any other for the rest together.
@compute @workgroup_size(1)
fn fit() {
    var again = false;
    let first = select(COARSE, SEEN, KIND == SEEN);
    let last = select(COLOURED, SEEN, KIND == SEEN);
    for (var k = first; k <= last; k = k + 1u) {
        if (atomicLoad(&counts[k * 4u]) > MOST[k]) {
            again = true;
        }
    }
    if (again) {
        let group = select(1u, 0u, KIND == SEEN);
        let time = atomicAdd(&counts[16u + group], 1u);
        var most = 1.0;
        for (var k = first; k <= last; k = k + 1u) {
            let over = crowd(k);
            most = max(most, over);
            if (time >= 3u && over > 1.0) {
                atomicStore(&counts[12u + k], u32(65536.0 * (1.0 - 1.0 / over)));
            }
        }
        // What had no room sent no rays of its own, which would have asked for more.
        most = most * (0.97 + 0.03 * most);
        let was = larger(KIND);
        var now = was;
        if (time < 3u && KIND == SEEN) {
            now = was + max(0.65 * log2(most), array<f32, 3>(0.0, 0.5, 3.0)[time]) + 0.05;
        } else if (time < 3u) {
            // Between two sizes cells are joined here and there (`end_cell`), which leaves 1 - f^2 / 2 - f^4 / 4 of them.
            let part = fract(was);
            let left = exp2(-2.0 * floor(was)) * (1.0 - part * part * (0.5 + part * part * 0.25)) / max(most, 1.0 + 0.3 * f32(time));
            let whole = floor(-0.5 * log2(left));
            now = whole + sqrt(max(sqrt(1.0 + 4.0 * (1.0 - min(left * exp2(2.0 * whole), 1.0))) - 1.0, 0.0));
        }
        spots[LARGER][group] = bitcast<u32>(now);
    }
    let n = select(0u, 1u, again);
    if (again) {
        for (var k = first; k <= last; k = k + 1u) {
            atomicStore(&counts[k * 4u], 0u);
            atomicStore(&counts[k * 4u + 1u], 0u);
        }
        if (KIND != SEEN) {
            // The rays of the picture's spots are sent again.
            atomicStore(&counts[SEEN * 4u + 1u], 0u);
        }
    }
    atomicStore(&counts[15], n);
    args[0] = n * HALF * 3u / 64u;
    args[1] = 1u;
    args[2] = 1u;
    args[3] = n * ((u.area.z + 7u) / 8u);
    args[4] = (u.area.w + 7u) / 8u;
    args[5] = 1u;
}

// The half of `table` a kind is in.
@compute @workgroup_size(64)
fn wipe(@builtin(global_invocation_id) id: vec3<u32>) {
    atomicStore(&table[(id.x / HALF) * PLACES + id.x % HALF + select(HALF, 0u, KIND == SEEN)], 0u);
}

// All of a kind.
@compute @workgroup_size(1)
fn every() {
    atomicStore(&counts[KIND * 4u + 1u], 0u);
}

fn taken(i: u32) -> u32 {
    return atomicLoad(&counts[KIND * 4u + 2u]) + i;
}

fn is_taken(i: u32) -> bool {
    return i < atomicLoad(&counts[KIND * 4u + 3u]);
}

// ─── What the picture shows ─────────────────────────────────────────────────

struct Ray {
    start: vec3<f32>,
    way: vec3<f32>,
};

fn seen_through(texel: vec2<u32>) -> Ray {
    let ndc = (vec2<f32>(texel) + 0.5) / vec2<f32>(textureDimensions(shape_tex)) * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0);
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

// As in mesh/indirect.wgsl.
const WIDE_FAR: f32 = 60000.0;

// The levels a place's light is read at, and how much of the second.
struct Levels {
    first: i32,
    more: f32,
};

// `far`: how far off it is seen. What is seen in something else grows first.
fn levels_at(far: f32, mirrored: bool) -> Levels {
    let l = level_at(far) + max(larger(SEEN) - select(u.asked.z * 2.0, 0.0, mirrored), 0.0);
    return Levels(i32(floor(l)), smoothstep(0.7, 1.0, fract(l)));
}

@compute @workgroup_size(8, 8)
fn look(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id.xy >= u.area.zw)) {
        return;
    }
    let texel = id.xy + u.area.xy;
    let at = texel.y * textureDimensions(shape_tex).x + texel.x;
    let shape = textureLoad(shape_tex, texel, 0);
    let away = shape.z + shape.w;
    if (away >= WIDE_FAR * 0.99) {
        texels[at] = vec4<u32>(EMPTY, 0u, 0u, 0u);
        return;
    }
    let ray = seen_through(texel);
    let slant = dot(ray.way, u.forward.xyz);
    let from_eye = dot(ray.start - u.eye.xyz, u.forward.xyz);
    let far = (away - from_eye) / slant;
    // As far as what is drawn there, and a little past it.
    let met = meet(ray.start, ray.way, far * 1.02);
    var copy = UNMET;
    var t = far;
    var face: vec3<f32>;
    var round: vec3<f32>;
    if (met.copy != RAY_NOTHING && met.t > far * 0.98) {
        copy = met.copy;
        t = met.t;
        let s = surface_at(copy, met.triangle, ray.start + ray.way * t, ray.way);
        face = s.face;
        round = s.round;
    } else {
        // Nothing rays know of: it is taken for what is drawn, and its cells stand still in the world.
        let n = normal_of(shape.xy);
        round = normalize(cross(u.up.xyz, -u.forward.xyz) * n.x + u.up.xyz * n.y - u.forward.xyz * n.z);
        face = round;
    }
    texels[at] = vec4<u32>(copy, packed_way(face), packed_way(round), bitcast<u32>(t));
    let p = ray.start + ray.way * t;
    put_around(copy, p, face, distance(p, u.eye.xyz), false, at);
}

// The same of the nearest thing light goes through in front of that, which has the texels after those.
@compute @workgroup_size(8, 8)
fn look_through(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id.xy >= u.area.zw)) {
        return;
    }
    let texel = id.xy + u.area.xy;
    let behind = seen_at(texel);
    texels_from = textureDimensions(shape_tex).x * textureDimensions(shape_tex).y;
    let at = texels_from + texel.y * textureDimensions(shape_tex).x + texel.x;
    let ray = seen_through(texel);
    let met = meet_in(bitcast<u32>(ray_world[0].z), ray.start, ray.way, select(bitcast<f32>(behind.w), 1e18, behind.x == EMPTY), RAY_NOTHING);
    if (met.copy == RAY_NOTHING) {
        texels[at] = vec4<u32>(EMPTY, 0u, 0u, 0u);
        return;
    }
    let p = ray.start + ray.way * met.t;
    let s = surface_at(met.copy, met.triangle, p, ray.way);
    texels[at] = vec4<u32>(met.copy, packed_way(s.face), packed_way(s.round), bitcast<u32>(met.t));
    put_around(met.copy, p, s.face, distance(p, u.eye.xyz), false, at);
}

// Spots for the four cells around a place, of each size it is read at. `at`: the texel that shows it.
fn put_around(copy: u32, p: vec3<f32>, face: vec3<f32>, far: f32, mirrored: bool, at: u32) {
    let q = onto(copy, p);
    let n = normal_onto(copy, face);
    let axis = axis_faced(n);
    let l = levels_at(far, mirrored);
    for (var k = 0; k < 8; k = k + 1) {
        if (k >= 4 && l.more <= 0.0) {
            break;
        }
        let level = l.first + (k >> 2u);
        let corner = vec2<i32>(floor(led(q, axis).yz / exp2(f32(level)) + ASIDE.yz - 0.5));
        let c = cell_beside(SEEN, copy, q, n, level, axis, corner + vec2<i32>(k & 1, (k >> 1u) & 1));
        if (!may_be_in(c)) {
            continue;
        }
        let place = put(c);
        if (place != LOST && copy == UNMET) {
            // No ray finds the surface again: one of the texels that show it says where it is.
            atomicMax(&table[2u * PLACES + place - 1u], at + 1u);
        }
    }
}

struct Far {
    ok: bool,
    copy: u32,
    p: vec3<f32>,
    // how far light went from there to the eye
    away: f32,
    s: Surface,
};

fn far_at(pixel: vec2<u32>) -> Far {
    let i = (pixel.y * textureDimensions(far_bounce).x + pixel.x) * 2u;
    let met = far_hits[i];
    var out: Far;
    out.ok = met.w != RAY_NOTHING;
    if (!out.ok) {
        return out;
    }
    let ray = far_hits[i + 1u];
    let start = bitcast<vec3<f32>>(ray.xyz);
    let way = unpacked_way(ray.w);
    let t = bitcast<f32>(met.x);
    out.copy = met.z;
    out.p = start + way * t;
    out.away = distance(start, u.eye.xyz) + t;
    out.s = surface_at(met.z, met.y, out.p, way);
    return out;
}

// The spots of what reflections show, looked for as finely as `look` does.
@compute @workgroup_size(8, 8)
fn look_far(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id.xy >= u.area.zw)) {
        return;
    }
    let size = vec2<f32>(textureDimensions(far_bounce));
    let there = far_at(vec2<u32>((vec2<f32>(id.xy) + 0.5) / vec2<f32>(u.area.zw) * size));
    if (there.ok) {
        put_around(there.copy, there.p, there.s.face, there.away, true, 0u);
    }
}

// ─── Where a spot lies ──────────────────────────────────────────────────────

struct Stood {
    ok: bool,
    ray: Ray,
    met: Met,
};

// Goes down a cell where `across` it says, from `high` (halves of its size above its middle) as deep as `deep`.
fn down(c: Cell, across: vec2<f32>, high: f32, deep: f32) -> Stood {
    let axis = axis_of(c.kind);
    let size = size_of(c.kind);
    let side = side_of(c.kind);
    let own = vec3<f32>((f32(c.at.x) + 0.5 + side * high) * 0.5 - ASIDE.x, vec2<f32>(c.at.yz) + across - ASIDE.yz) * size;
    let start = back(c.copy, unled(own, axis));
    let all = way_back(c.copy, unled(vec3<f32>(-side * deep * 0.5 * size, 0.0, 0.0), axis));
    let long = length(all);
    let way = all / max(long, 1e-37);
    let met = meet_of(start, way, long, c.copy);
    return Stood(met.copy != RAY_NOTHING, Ray(start, way), met);
}

// In the cell, or no more than its own half above.
fn stood_down(c: Cell, across: vec2<f32>) -> Stood {
    let in_it = down(c, across, 0.5, 2.0);
    if (in_it.ok) {
        return in_it;
    }
    return down(c, across, 1.5, 1.0);
}

fn stood_marked(c: Cell, place: u32) -> Stood {
    let word = atomicLoad(&table[2u * PLACES + place]);
    if (word == 0u) {
        return Stood(false, Ray(vec3<f32>(0.0), vec3<f32>(0.0)), Met(0.0, 0u, RAY_NOTHING));
    }
    let k = vec3<f32>(vec3<u32>(word & 1023u, (word >> 20u) & 1023u, (word >> 10u) & 1023u)) / 1023.0;
    return down(c, k.yz, (k.x - 0.5) * side_of(c.kind) + 0.05, 0.1);
}

const COLUMNS = array<vec2<f32>, 5>(vec2<f32>(0.5), vec2<f32>(0.25), vec2<f32>(0.75, 0.25), vec2<f32>(0.25, 0.75), vec2<f32>(0.75));

// Under something that lies on it, where nothing sees it.
fn buried(p: vec3<f32>, s: Surface, off: f32) -> bool {
    let met = meet(p + s.face * off, s.face, 1e9);
    if (met.copy == RAY_NOTHING || (ray_drawn(met.copy).z & RAY_CLOSED) == 0u) {
        return false;
    }
    return surface_at(met.copy, met.triangle, p + s.face * (off + met.t), s.face).rear;
}

@compute @workgroup_size(64)
fn stand(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let w = first_of(KIND, i);
    let c = cell_of(KIND, i);
    let place = spots[w].w;
    let off = size_of(c.kind) * 0.02;
    var p = vec3<f32>(0.0);
    var s = Surface(vec3<f32>(0.0), vec3<f32>(0.0), false);
    var ok = false;
    if (c.copy == UNMET) {
        let at = atomicLoad(&table[2u * PLACES + place]);
        if (at > 0u) {
            let wide = textureDimensions(shape_tex).x;
            let seen = texels[at - 1u];
            let ray = seen_through(vec2<u32>((at - 1u) % wide, (at - 1u) / wide));
            p = ray.start + ray.way * bitcast<f32>(seen.w);
            s = Surface(unpacked_way(seen.y), unpacked_way(seen.z), false);
            ok = true;
        }
    } else {
        for (var k = 0; k < 6 && !ok; k = k + 1) {
            var stood: Stood;
            if (k < 5) {
                stood = stood_down(c, COLUMNS[k]);
            } else {
                stood = stood_marked(c, place);
            }
            if (!stood.ok) {
                continue;
            }
            p = stood.ray.start + stood.ray.way * stood.met.t;
            s = surface_at(c.copy, stood.met.triangle, p, stood.ray.way);
            ok = !buried(p, s, off);
        }
    }
    keep(w + 2u, vec4<f32>(p, select(0.0, off, ok)));
    let was = spots[w + 1u];
    spots[w + 1u] = vec4<u32>(was.xy, packed_way(s.face), packed_way(s.round));
}

// The cells around those the picture shows, so that `blend` finds the same ones wherever the picture ends.
@compute @workgroup_size(64)
fn spread(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let w = first_of(SEEN, i);
    let here = kept(w + 2u);
    let c = cell_of(SEEN, i);
    if (here.w <= 0.0 || c.copy == UNMET) {
        return;
    }
    let q = onto(c.copy, here.xyz);
    let n = normal_onto(c.copy, unpacked_way(spots[w + 1u].z));
    let axis = axis_of(c.kind);
    let level = i32(c.kind >> 5u) - 128;
    for (var k = 0; k < 25; k = k + 1) {
        let beside = cell_beside(SEEN, c.copy, q, n, level, axis, c.at.yz + vec2<i32>(k % 5, k / 5) - 2);
        if (k != 12 && may_be_in(beside)) {
            _ = put(beside);
        }
    }
}

// Whether nothing stands between two places on a surface: a cell may lie on both sides of a wall. That it is round is no wall.
fn beside(a: vec3<f32>, a_face: vec3<f32>, b: vec3<f32>, b_face: vec3<f32>, off: f32) -> bool {
    let start = a + a_face * off;
    let way = b + b_face * off - start;
    let met = meet(start, way, 1.0);
    return met.copy == RAY_NOTHING || surface_at(met.copy, met.triangle, start + way * met.t, way).rear;
}

// A coloured spot: four places on it for `fs_hit_matt`, on the side of what may stand on it that a ray came to.
@compute @workgroup_size(64)
fn stand_coloured(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let w = first_of(COLOURED, i);
    let c = cell_of(COLOURED, i);
    let off = size_of(c.kind) * 0.1;
    let some = stood_marked(c, spots[w].w);
    let corner = vec2<u32>(i % ROW, i / ROW) * 2u;
    var p = vec3<f32>(0.0);
    var s = Surface(vec3<f32>(0.0), vec3<f32>(0.0), false);
    if (some.ok) {
        p = some.ray.start + some.ray.way * some.met.t;
        s = surface_at(c.copy, some.met.triangle, p, some.ray.way);
    }
    for (var k = 0; k < 4; k = k + 1) {
        let at = ((corner.y + u32(k >> 1u)) * ROW * 2u + corner.x + u32(k & 1)) * 2u;
        if (!some.ok) {
            hits[at] = vec4<u32>(0u, 0u, 0u, RAY_NOTHING);
            continue;
        }
        var stood = stood_down(c, COLUMNS[k + 1]);
        if (stood.ok) {
            let q = stood.ray.start + stood.ray.way * stood.met.t;
            stood.ok = beside(p, s.face, q, surface_at(c.copy, stood.met.triangle, q, stood.ray.way).face, off);
        }
        if (!stood.ok) {
            stood = some;
        }
        hits[at] = vec4<u32>(bitcast<u32>(stood.met.t), stood.met.triangle, c.copy, ray_drawn(c.copy).x);
        hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(stood.ray.start), packed_way(stood.ray.way));
    }
    spots[w + 1u].z = packed_way(s.face);
    spots[w + 2u] = vec4<u32>(0u, bitcast<vec3<u32>>(p));
    if (some.ok) {
        let q = onto(c.copy, p);
        let coarse = cell_at(COARSE, c.copy, q, normal_onto(c.copy, s.face), i32(c.kind >> 5u) - 126);
        marked(put(coarse), coarse, q);
    }
}

// Which coarse spot lights a coloured one: its own cell's, or if that is past a wall one of those around it.
@compute @workgroup_size(64)
fn join(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let w = first_of(COLOURED, i);
    let c = cell_of(COLOURED, i);
    let p = bitcast<vec3<f32>>(spots[w + 2u].yzw);
    let face = unpacked_way(spots[w + 1u].z);
    let q = onto(c.copy, p);
    let n = normal_onto(c.copy, face);
    let level = i32(c.kind >> 5u) - 126;
    let own = cell_at(COARSE, c.copy, q, n, level);
    var best = 1e30;
    var under = 0u;
    for (var k = 4; k < 13; k = k + 1) {
        // Its own first.
        let to = vec2<i32>(k % 9 % 3, k % 9 / 3) - 1;
        let spot = find(cell_beside(COARSE, c.copy, q, n, level, axis_of(own.kind), own.at.yz + to));
        if (spot == 0u) {
            continue;
        }
        let v = first_of(COARSE, spot - 1u);
        let there = kept(v + 2u);
        let far = distance(there.xyz, p);
        if (there.w > 0.0 && far < best && beside(p, face, there.xyz, unpacked_way(spots[v + 1u].z), size_of(c.kind) * 0.1)) {
            best = far;
            under = spot;
            if (k == 4) {
                break;
            }
        }
    }
    spots[w + 2u].x = under;
}

// ─── Rays ───────────────────────────────────────────────────────────────────

// Which of sixteen shares of the rays a cell sends: any four by four neighbours send all of them.
fn share_of(at: vec3<i32>) -> u32 {
    let x = bitcast<u32>(at.y);
    let y = bitcast<u32>(at.z);
    let d = x ^ y;
    return ((d & 1u) << 3u) | ((y & 1u) << 2u) | (d & 2u) | ((y & 2u) >> 1u);
}

// The ways up from a surface, as many to each as light from there counts.
fn way_up(k: u32, of_them: u32) -> vec3<f32> {
    let r = (f32(k) + 0.5) / f32(of_them);
    let turned = 2.0 * PI * fract(f32(k) * 0.6180339887);
    return vec3<f32>(vec2<f32>(cos(turned), sin(turned)) * sqrt(r), sqrt(1.0 - r));
}

fn stood_on(n: vec3<f32>) -> mat3x3<f32> {
    let s = select(-1.0, 1.0, n.z >= 0.0);
    let a = -1.0 / (s + n.z);
    let b = n.x * n.y * a;
    return mat3x3<f32>(vec3<f32>(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3<f32>(b, s + n.y * n.y * a, -n.y), n);
}

struct Spot {
    cell: Cell,
    p: vec3<f32>,
    face: vec3<f32>,
    round: vec3<f32>,
    // how far off it rays begin; 0 where there is none
    off: f32,
};

fn spot_of(what: u32, i: u32) -> Spot {
    let w = first_of(what, i);
    let ways = spots[w + 1u].zw;
    let p = kept(w + 2u);
    return Spot(cell_of(what, i), p.xyz, unpacked_way(ways.x), unpacked_way(ways.y), p.w);
}

fn ray_way(s: Spot, turn: mat3x3<f32>, ray: u32, rays: u32) -> vec3<f32> {
    let up = turn * way_up(ray * 16u + share_of(s.cell.at), rays * 16u);
    // Under a face that is shaded round.
    let under = dot(up, s.face);
    return select(up, normalize(up - s.face * (2.0 * under - 0.01)), under < 0.01);
}

// How fast what is met grows or shrinks, for each axis across the spot.
var<workgroup> nears: array<vec2<f32>, 64>;
var<workgroup> darks: array<u32, 64>;

fn first_ray(what: u32, i: u32) -> u32 {
    return select(65536u * SEEN_RAYS + i * COARSE_RAYS, i * SEEN_RAYS, what == SEEN);
}

// The cell of a place a ray ended at. Of the cells there are too many of, some are joined: those in some of the next larger ones.
// A pass of its own (`ODD`): what it takes slows every ray.
fn end_cell(copy: u32, q: vec3<f32>, n: vec3<f32>, level: i32) -> Cell {
    if (ODD == 0u) {
        return cell_at(COLOURED, copy, q, n, level);
    }
    let more = larger(COLOURED);
    let own = cell_at(COLOURED, copy, q, n, level + i32(floor(more)));
    if (fract(more) > 0.0) {
        let joined = cell_at(COLOURED, copy, q, n, level + i32(floor(more)) + 1);
        if (f32(print_of(joined).y >> 8u) < fract(more) * 16777216.0) {
            return joined;
        }
    }
    return own;
}

fn ended(s: Spot, turn: mat3x3<f32>, across: mat2x3<f32>, ray: u32, rays: u32, l: u32) -> u32 {
    let way = ray_way(s, turn, ray, rays);
    let start = s.p + s.face * s.off;
    let met = meet(start, way, 1e18);
    if (met.copy == RAY_NOTHING) {
        return SKY;
    }
    let p = start + way * met.t;
    let there = surface_at(met.copy, met.triangle, p, way);
    // Along a wall it stays as it is, however near: a spot may stand a hair above the floor.
    let size = length(across[0]);
    nears[l] = nears[l] + abs(there.face * across) / max(met.t, s.off) + 0.1 * size / max(met.t, 0.5 * size);
    if (there.rear && (ray_drawn(met.copy).z & RAY_CLOSED) != 0u) {
        darks[l] = darks[l] + 1u;
        return DARK;
    }
    // Between two sizes, some of the rays look at either.
    let level = i32(floor(level_at(distance(p, u.eye.xyz)) + fract(f32(ray) * 0.7548776662)));
    let q = onto(met.copy, p);
    let c = end_cell(met.copy, q, normal_onto(met.copy, there.face), level);
    let place = put(c);
    marked(place, c, q);
    return place;
}

@compute @workgroup_size(64)
fn send(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) l: u32) {
    let i = taken(group.x);
    let s = spot_of(KIND, i);
    let rays = select(COARSE_RAYS, SEEN_RAYS, KIND == SEEN);
    nears[l] = vec2<f32>(0.0);
    darks[l] = 0u;
    if (s.off > 0.0) {
        let turn = stood_on(s.round);
        let axis = axis_of(s.cell.kind);
        let across = mat2x3<f32>(way_back(s.cell.copy, unled(vec3<f32>(0.0, 1.0, 0.0), axis)), way_back(s.cell.copy, unled(vec3<f32>(0.0, 0.0, 1.0), axis))) * size_of(s.cell.kind);
        let at = first_ray(KIND, i);
        for (var ray = l; ray < rays; ray = ray + 64u) {
            ends[at + ray] = ended(s, turn, across, ray, rays, l);
        }
    }
    workgroupBarrier();
    if (l != 0u || s.off <= 0.0) {
        return;
    }
    var near = vec2<f32>(0.0);
    var dark = 0u;
    for (var k = 0u; k < 64u; k = k + 1u) {
        near = near + nears[k];
        dark = dark + darks[k];
    }
    let w = first_of(KIND, i);
    if (dark * 8u > rays) {
        spots[w + 2u].w = 0u;
        return;
    }
    if (KIND == SEEN) {
        // How far it is open to each side, in its own widths: what is past a wall is lit otherwise.
        let axis = axis_of(s.cell.kind);
        let size = size_of(s.cell.kind);
        var open = vec4<f32>(0.0);
        for (var k = 0u; k < 4u; k = k + 1u) {
            let to = vec3<f32>(0.0, select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), k < 2u) * select(1.0, -1.0, (k & 1u) == 1u));
            var way = way_back(s.cell.copy, unled(to * size, axis));
            let long = length(way);
            way = way / long;
            way = normalize(way - s.face * dot(way, s.face));
            let far = min(meet(s.p + s.face * s.off, way, long * 4.0).t / (long * 4.0), 1.0);
            open = select(open, vec4<f32>(far), vec4<u32>(0u, 1u, 2u, 3u) == vec4<u32>(k));
        }
        spots[w + 5u].w = pack4x8unorm(open);
    }
    spots[w + 4u].w = pack2x16unorm(near / f32(rays) * 0.25);
}

// ─── Light ──────────────────────────────────────────────────────────────────

// What the things' own scripts said (`fs_hit_matt`): the light sent back of what comes straight from lights, and of their own; the colour.
@compute @workgroup_size(64)
fn colour(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let corner = vec2<u32>(i % ROW, i / ROW) * 2u;
    var light = vec4<f32>(0.0);
    var color = vec4<f32>(0.0);
    for (var k = 0u; k < 4u; k = k + 1u) {
        let at = corner + vec2<u32>(k & 1u, k >> 1u);
        light = light + textureLoad(light_tex, at, 0);
        color = color + textureLoad(color_tex, at, 0);
    }
    let w = first_of(COLOURED, i);
    keep(w + 3u, light / max(light.a, 1.0));
    keep(w + 4u, color / max(color.a, 1.0));
}

// As in mesh/environment.wgsl, as wide as a spot's ray is.
fn sky_light(way: vec3<f32>) -> vec3<f32> {
    if (u.env.w < 0.5) {
        return vec3<f32>(0.0);
    }
    let d = normalize(u.env_turn[0].xyz * way.x + u.env_turn[1].xyz * way.y + u.env_turn[2].xyz * way.z);
    let at = vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
    return textureSampleLevel(sky_tex, sky_sampler, at, 2.0).rgb * u.env.rgb;
}

fn around_on(n: vec3<f32>) -> vec3<f32> {
    return max(vec3<f32>(dot(u.around[0], vec4<f32>(n, 1.0)), dot(u.around[1], vec4<f32>(n, 1.0)), dot(u.around[2], vec4<f32>(n, 1.0))), vec3<f32>(0.0));
}

// What the coarse spots get in the round before: they are read in one place and written in another by turns.
fn coarse_light(spot: u32, odd: u32) -> vec3<f32> {
    if (spot == 0u) {
        return vec3<f32>(0.0);
    }
    return kept(first_of(COARSE, spot - 1u) + 3u + odd).rgb;
}

fn sent_from(place: u32, odd: u32) -> vec3<f32> {
    let spot = spot_at(place);
    if (spot == 0u) {
        return vec3<f32>(0.0);
    }
    let w = first_of(COLOURED, spot - 1u);
    return kept(w + 3u).rgb + kept(w + 4u).rgb * coarse_light(spots[w + 2u].x, odd);
}

// What is met stands for what was met and had no room, of so many rays. The sky can't: it is never lost.
fn instead(met: f32, lost: f32) -> f32 {
    return met / max(met - lost, 1.0);
}

@compute @workgroup_size(64)
fn bounce(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let s = spot_of(COARSE, i);
    let w = first_of(COARSE, i);
    var light = vec3<f32>(0.0);
    if (s.off > 0.0) {
        let turn = stood_on(s.round);
        let at = first_ray(COARSE, i);
        var sky = vec3<f32>(0.0);
        var open = 0.0;
        var lost = 0.0;
        var dark = 0.0;
        for (var ray = 0u; ray < COARSE_RAYS; ray = ray + 1u) {
            let end = ends[at + ray];
            if (end == SKY) {
                sky = sky + sky_light(ray_way(s, turn, ray, COARSE_RAYS));
                open = open + 1.0;
            } else if (end == LOST) {
                lost = lost + 1.0;
            } else if (end != DARK) {
                light = light + sent_from(end, 1u - ODD);
            } else {
                dark = dark + 1.0;
            }
        }
        light = (light * instead(f32(COARSE_RAYS) - open - dark, lost) + sky + around_on(s.round) * open) / f32(COARSE_RAYS);
    }
    keep(w + 3u + ODD, vec4<f32>(light, 0.0));
}

fn luminance(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// What a spot of the picture gets: of what its rays met and how much of it is open; of the sky; and which way more of it all comes from.
@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let s = spot_of(SEEN, i);
    if (s.off <= 0.0) {
        return;
    }
    let w = first_of(SEEN, i);
    let turn = stood_on(s.round);
    let at = first_ray(SEEN, i);
    var met = vec4<f32>(0.0);
    var sky = vec3<f32>(0.0);
    var more = vec3<f32>(0.0);
    var lost = 0.0;
    var dark = 0.0;
    for (var ray = 0u; ray < SEEN_RAYS; ray = ray + 1u) {
        let end = ends[at + ray];
        let way = ray_way(s, turn, ray, SEEN_RAYS);
        var light = vec3<f32>(0.0);
        if (end == SKY) {
            light = sky_light(way);
            sky = sky + light;
            met.a = met.a + 1.0;
        } else if (end == LOST) {
            lost = lost + 1.0;
        } else if (end != DARK) {
            light = sent_from(end, 1u);
            met = met + vec4<f32>(light, 0.0);
        } else {
            dark = dark + 1.0;
        }
        let up = dot(way, s.round);
        more = more + (way - s.round * up) * (luminance(light) / max(up, 0.2));
    }
    let share = 1.0 / f32(SEEN_RAYS);
    keep(w + 3u, met * vec4<f32>(vec3<f32>(instead(f32(SEEN_RAYS) - met.a - dark, lost)), 1.0) * share);
    spots[w + 4u] = vec4<u32>(bitcast<vec3<u32>>(sky * share), spots[w + 4u].w);
    spots[w + 5u] = vec4<u32>(bitcast<vec3<u32>>(more * share), spots[w + 5u].w);
}

// How much of its neighbour `to` across (in widths) a spot takes that is so far open.
fn opens(open: u32, to: vec2<f32>) -> bool {
    let far = unpack4x8unorm(open);
    let ends = vec2<f32>(select(far.y, far.x, to.x > 0.0), select(far.w, far.z, to.y > 0.0));
    // Past the line between where two sides end is past a wall that stands across both.
    return dot(abs(to), select(1.0 / (ends * 4.0 + 0.02), vec2<f32>(0.0), ends == vec2<f32>(1.0))) < 1.0;
}

// What goes on where a thing ends: walls and floors are often laid of several. The spot, from 1, that lies nearest to the middle of a
// cell beside `s` its thing has none in, on another that lies flush with it there; 0 where there is none.
fn flush_with(s: Spot, c: Cell) -> u32 {
    let axis = axis_of(c.kind);
    let size = size_of(c.kind);
    let side = side_of(c.kind);
    let start = back(c.copy, unled(vec3<f32>((f32(c.at.x) + 0.5 + side * 1.5) * 0.5 - ASIDE.x, vec2<f32>(c.at.yz) + 0.5 - ASIDE.yz) * size, axis));
    let down = way_back(c.copy, unled(vec3<f32>(-side * 1.5 * size, 0.0, 0.0), axis));
    let met = meet(start, down, 1.0);
    if (met.copy == RAY_NOTHING || met.copy == c.copy) {
        return 0u;
    }
    let p = start + down * met.t;
    let there = surface_at(met.copy, met.triangle, p, normalize(down));
    if (there.rear || dot(there.face, s.face) < 0.95) {
        return 0u;
    }
    return find(cell_at(SEEN, met.copy, onto(met.copy, p), normal_onto(met.copy, there.face), i32(c.kind >> 5u) - 128));
}

// `v` at one of four places. Direct3D unrolls a loop that writes to a place it works out, with all that is in it.
fn place(k: u32, v: u32) -> vec4<u32> {
    return select(vec4<u32>(0u), vec4<u32>(v), vec4<u32>(0u, 1u, 2u, 3u) == vec4<u32>(k));
}

// Which of a spot's links the cell so far across from its own has: only the eight around it have one.
fn link_of(to: vec2<i32>) -> u32 {
    let k = u32((to.y + 1) * 3 + to.x + 1);
    return select(k, k - 1u, k > 4u);
}

// The shares of the rays evened out: five by five spots with half of each border are four by four, which have all of them. Where
// something is near, what comes from it changes from spot to spot, and fewer count.
@compute @workgroup_size(64)
fn blend(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = taken(id.x);
    if (!is_taken(i)) {
        return;
    }
    let s = spot_of(SEEN, i);
    if (s.off <= 0.0) {
        return;
    }
    let w = first_of(SEEN, i);
    let own = spots[w + 5u];
    let changes = unpack2x16unorm(spots[w + 4u].w) * 4.0;
    var met = kept(w + 3u);
    var sky = kept(w + 4u).rgb;
    var more = bitcast<vec3<f32>>(own.xyz);
    var all = 1.0;
    // Sixteen bits each: spots of other things in the cells around it.
    var links = vec4<u32>(0u);
    if (s.cell.copy != UNMET) {
        let q = onto(s.cell.copy, s.p);
        let n = normal_onto(s.cell.copy, s.face);
        let axis = axis_of(s.cell.kind);
        let level = i32(s.cell.kind >> 5u) - 128;
        for (var k = 0; k < 25; k = k + 1) {
            let to = vec2<i32>(k % 5, k / 5) - 2;
            if (k == 12 || !opens(own.w, vec2<f32>(to))) {
                continue;
            }
            let c = cell_beside(SEEN, s.cell.copy, q, n, level, axis, s.cell.at.yz + to);
            var j = find(c);
            if (j == 0u || kept(first_of(SEEN, j - 1u) + 2u).w <= 0.0) {
                j = flush_with(s, c);
                if (j == 0u || kept(first_of(SEEN, j - 1u) + 2u).w <= 0.0) {
                    continue;
                }
                if (max(abs(to.x), abs(to.y)) == 1) {
                    let link = link_of(to);
                    links = links | place(link / 2u, (j & 0xffffu) << ((link & 1u) * 16u));
                }
            }
            let o = spot_of(SEEN, j - 1u);
            let v = first_of(SEEN, j - 1u);
            var there = unpack2x16unorm(spots[v + 4u].w) * 4.0;
            if (o.cell.copy != s.cell.copy) {
                // It may lie turned.
                there = vec2<f32>(max(there.x, there.y));
            }
            let apart = dot(vec2<f32>(abs(to)), max(changes, there));
            let e = select(vec2<f32>(1.0), vec2<f32>(0.5), abs(to) == vec2<i32>(2));
            let k2 = e.x * e.y * saturate(1.5 - 2.0 * apart) * saturate(dot(o.round, s.round) * 4.0 - 3.0);
            met = met + kept(v + 3u) * k2;
            sky = sky + kept(v + 4u).rgb * k2;
            more = more + kept(v + 5u).xyz * k2;
            all = all + k2;
        }
    }
    keep(w + 6u, met / all);
    keep(w + 7u, vec4<f32>(sky / all, 0.0));
    keep(w + 8u, vec4<f32>(more / all, 0.0));
    spots[w + 9u] = links;
}

struct Read {
    met: vec4<f32>,
    sky: vec3<f32>,
    weight: f32,
};

// The four spots around a place.
fn read_at(copy: u32, p: vec3<f32>, face: vec3<f32>, round: vec3<f32>, level: i32) -> Read {
    let q = onto(copy, p);
    let n = normal_onto(copy, face);
    let axis = axis_faced(n);
    let c = led(q, axis).yz / exp2(f32(level)) + ASIDE.yz - 0.5;
    let corner = floor(c);
    let part = c - corner;
    var out = Read(vec4<f32>(0.0), vec3<f32>(0.0), 0.0);
    var own = vec4<u32>(0u);
    for (var k = 0; k < 4; k = k + 1) {
        let j = find(cell_beside(SEEN, copy, q, n, level, axis, vec2<i32>(corner) + vec2<i32>(k & 1, k >> 1u)));
        if (j != 0u && kept(first_of(SEEN, j - 1u) + 2u).w > 0.0) {
            own = own | place(u32(k), j);
        }
    }
    for (var k = 0; k < 4; k = k + 1) {
        let to = vec2<i32>(k & 1, k >> 1u);
        var by = own[k];
        for (var m = 0; m < 4 && by == 0u; m = m + 1) {
            if (own[m] != 0u) {
                let link = link_of(to - vec2<i32>(m & 1, m >> 1u));
                by = (spots[first_of(SEEN, own[m] - 1u) + 9u][link / 2u] >> ((link & 1u) * 16u)) & 0xffffu;
            }
        }
        if (by == 0u) {
            continue;
        }
        let w = first_of(SEEN, by - 1u);
        var e = select(1.0 - part, part, to == vec2<i32>(1));
        var past = 1.0;
        if (own[k] != 0u) {
            past = select(1e-3, 1.0, opens(spots[w + 5u].w, part - vec2<f32>(to)));
        } else {
            // It lies in cells of its own.
            e = max(1.0 - abs(c - (led(onto(copy, kept(w + 2u).xyz), axis).yz / exp2(f32(level)) + ASIDE.yz - 0.5)), vec2<f32>(0.0));
        }
        let there = unpacked_way(spots[w + 1u].w);
        let weight = (e.x * e.y + 1e-4) * past * max(saturate(dot(there, round) * 2.0 - 1.0), 1e-3);
        // Turned from how the spot faces to how this does.
        let met = kept(w + 6u);
        let sky = kept(w + 7u).rgb;
        let bright = luminance(met.rgb + sky);
        let turned = clamp(1.0 + dot(kept(w + 8u).xyz, round) / max(bright, 1e-6), 0.25, 2.0);
        out.met = out.met + vec4<f32>(met.rgb * turned, met.a) * weight;
        out.sky = out.sky + sky * turned * weight;
        out.weight = out.weight + weight;
    }
    return out;
}

fn seen_at(texel: vec2<u32>) -> vec4<u32> {
    return texels[texels_from + texel.y * textureDimensions(shape_tex).x + texel.x];
}

var<private> texels_from: u32;

@compute @workgroup_size(8, 8)
fn show(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id.xy >= u.area.zw)) {
        return;
    }
    let texel = id.xy + u.area.xy;
    let out = shown_at(texel, 0u);
    textureStore(into_bounce, texel, vec4<f32>(out.met.rgb * u.asked.x, pow(saturate(out.met.a), u.asked.y)));
    textureStore(into_sky, texel, vec4<f32>(out.sky, 1.0));
}

// Of what light goes through; the last number says whether there is any.
@compute @workgroup_size(8, 8)
fn show_through(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id.xy >= u.area.zw)) {
        return;
    }
    texels_from = textureDimensions(shape_tex).x * textureDimensions(shape_tex).y;
    let texel = id.xy + u.area.xy;
    let out = shown_at(texel, 6u);
    let told = select(0.0, 1.0, out.ok);
    textureStore(into_bounce, texel, vec4<f32>(out.met.rgb * u.asked.x, pow(saturate(out.met.a), u.asked.y)) * told);
    textureStore(into_sky, texel, vec4<f32>(out.sky * told, told));
}

// `beside`: how many looks around it what is beside a thing takes for what lights that, for a finer picture to find at its edge.
fn shown_at(texel: vec2<u32>, beside: u32) -> Lit {
    var out = Lit(vec4<f32>(0.0, 0.0, 0.0, 1.0), vec3<f32>(0.0), false);
    let own = seen_at(texel);
    // Where there was no room for its spots, the next that has some.
    for (var k = 0u; k < select(24u, beside, own.x == EMPTY); k = k + 1u) {
        let turned = f32(k) * 2.3999632;
        let at = vec2<u32>(clamp(vec2<i32>(texel) + vec2<i32>(round(vec2<f32>(cos(turned), sin(turned)) * (exp2(f32(k) * 0.25) - 1.0))), vec2<i32>(u.area.xy), vec2<i32>(u.area.xy + u.area.zw) - 1));
        let seen = seen_at(at);
        if (seen.x == EMPTY) {
            continue;
        }
        let ray = seen_through(at);
        let p = ray.start + ray.way * bitcast<f32>(seen.w);
        out = lit_at(seen.x, p, unpacked_way(seen.y), unpacked_way(select(own.z, seen.z, own.x == EMPTY)), distance(p, u.eye.xyz), false);
        if (out.ok) {
            break;
        }
    }
    return out;
}

struct Lit {
    met: vec4<f32>,
    sky: vec3<f32>,
    ok: bool,
};

// What the spots around a place say, between two sizes some of both.
fn lit_at(copy: u32, p: vec3<f32>, face: vec3<f32>, round: vec3<f32>, far: f32, mirrored: bool) -> Lit {
    let l = levels_at(far, mirrored);
    var met = vec4<f32>(0.0);
    var sky = vec3<f32>(0.0);
    var weight = 0.0;
    for (var j = 0; j < 2; j = j + 1) {
        let k = select(1.0 - l.more, l.more, j == 1);
        if (k <= 0.0 && weight > 0.0) {
            break;
        }
        let read = read_at(copy, p, face, round, l.first + j);
        if (read.weight > 0.0) {
            let part = max(k, 1e-3) / read.weight;
            met = met + read.met * part;
            sky = sky + read.sky * part;
            weight = weight + max(k, 1e-3);
        }
    }
    if (weight == 0.0) {
        return Lit(vec4<f32>(0.0, 0.0, 0.0, 1.0), vec3<f32>(0.0), false);
    }
    return Lit(met / weight, sky / weight, true);
}

@compute @workgroup_size(8, 8)
fn show_far(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) l: vec3<u32>) {
    let size = textureDimensions(far_bounce);
    let k = group.y * 64u + group.x;
    let square = far_squares[4u + min(k, far_squares[3])];
    let id = vec2<u32>(square & 0xffffu, square >> 16u) * 8u + l.xy;
    if (k >= far_squares[3] || any(id >= size)) {
        return;
    }
    let own = far_at(id.xy);
    if (!own.ok) {
        // What light went through on its way to the sky stands in the open (`sky_seen`).
        textureStore(far_bounce, id.xy, vec4<f32>(0.0, 0.0, 0.0, 1.0));
        textureStore(far_sky, id.xy, vec4<f32>(0.0));
        return;
    }
    var out = lit_at(own.copy, own.p, own.s.face, own.s.round, own.away, true);
    for (var k = 1u; k < 24u && !out.ok; k = k + 1u) {
        let turned = f32(k) * 2.3999632;
        let at = vec2<u32>(clamp(vec2<i32>(id.xy) + vec2<i32>(round(vec2<f32>(cos(turned), sin(turned)) * exp2(f32(k) * 0.25))), vec2<i32>(0), vec2<i32>(size) - 1));
        let there = far_at(at);
        if (there.ok) {
            out = lit_at(there.copy, there.p, there.s.face, own.s.round, there.away, true);
        }
    }
    textureStore(far_bounce, id.xy, vec4<f32>(out.met.rgb * u.asked.x, pow(saturate(out.met.a), u.asked.y)));
    textureStore(far_sky, id.xy, vec4<f32>(out.sky, 1.0));
}
