// @maps
// ─── Where the pictures lie ─────────────────────────────────────────────────

// Where every picture of the material is read: at `uv`, or projected from three sides, each weighted by how squarely the
// surface faces it.
struct Spot {
    uv: vec2<f32>,
    x: vec2<f32>,
    y: vec2<f32>,
    z: vec2<f32>,
    w: vec3<f32>,
    // Of each side, or of `uv` the first: two places the pictures are read from instead, away from their own, and how much of
    // the second (`broken_up`).
    moves: array<vec4<f32>, 3>,
    mixed: vec3<f32>,
};

// This fragment's, set by `base_color`.
var<private> spot: Spot;
// And where the pictures lie that go by the mesh's second uvs.
var<private> second: vec2<f32>;

fn tiled(p: vec2<f32>) -> vec2<f32> {
    return vec2<f32>(dot(draw.map0.xyz, vec3<f32>(p, 1.0)), dot(draw.map1.xyz, vec3<f32>(p, 1.0)));
}

fn spot_at(uv: vec2<f32>, p: vec3<f32>, normal: vec3<f32>) -> Spot {
    var s: Spot;
    if (!PROJECTED || !has(F_PROJECTED)) {
        s.uv = tiled(uv);
        return s;
    }
    let n = normalize(normal);
    let w = pow(abs(n), vec3<f32>(draw.disp.z));
    s.w = w / max(w.x + w.y + w.z, 1e-6);
    // Seen down each axis with v up, mirrored on the far side so each face reads the right way round.
    let sg = select(vec3<f32>(-1.0), vec3<f32>(1.0), n >= vec3<f32>(0.0));
    s.x = tiled(vec2<f32>(-p.z * sg.x, p.y));
    s.y = tiled(vec2<f32>(p.x, -p.z * sg.y));
    s.z = tiled(vec2<f32>(p.x * sg.z, p.y));
    return s;
}

// ─── Hiding the repeat ──────────────────────────────────────────────────────

// Patches a tile, and how many kinds of them there are between the lowest and the highest place of the noise.
const PATCHES: f32 = 0.9;
const KINDS: f32 = 9.0;
// The share of the way from one kind to the next in which both show.
const SEAM: f32 = 0.22;

struct Patch {
    moves: vec4<f32>,
    mixed: f32,
};

// Smooth between a number, -1 to 1, at each whole place.
fn lumps(p: vec2<f32>, seed: i32) -> f32 {
    let i = vec2<i32>(floor(p));
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let low = mix(lattice(vec3<i32>(i, seed)).x, lattice(vec3<i32>(i + vec2<i32>(1, 0), seed)).x, u.x);
    let high = mix(lattice(vec3<i32>(i + vec2<i32>(0, 1), seed)).x, lattice(vec3<i32>(i + vec2<i32>(1, 1), seed)).x, u.x);
    return mix(low, high, u.y);
}

// Which two places a patch at `uv` reads, as moves from its own, and how much of the second.
fn patch_at(uv: vec2<f32>, side: i32) -> Patch {
    return patch_of(uv, side, vec2<f32>(vec2<u32>(draw.flags.w & 0xffffu, draw.flags.w >> 16u)));
}

fn patch_of(uv: vec2<f32>, side: i32, grid: vec2<f32>) -> Patch {
    // Across the tiles' own rows, or a patch's border would follow them; and ragged, or it would be seen as a line.
    let p = vec2<f32>(0.8 * uv.x - 0.6 * uv.y, 0.6 * uv.x + 0.8 * uv.y) * PATCHES;
    let k = (lumps(p, side) * 0.5 + 0.5) * KINDS + 0.7 * lumps(p * 5.3, side + 3) + 0.35 * lumps(p * 17.0, side + 6);
    let kind = i32(floor(k));
    let one = lattice(vec3<i32>(kind, 71, side)).xy * 0.5 + 0.5;
    let two = lattice(vec3<i32>(kind + 1, 71, side)).xy * 0.5 + 0.5;
    return Patch(vec4<f32>(floor(one * grid) / grid, floor(two * grid) / grid), smoothstep(0.5 - 0.5 * SEAM, 0.5 + 0.5 * SEAM, fract(k)));
}

fn broken_up(at: Spot) -> Spot {
    var s = at;
    if (PROJECTED && has(F_PROJECTED)) {
        let x = patch_at(s.x, 0);
        let y = patch_at(s.y, 1);
        let z = patch_at(s.z, 2);
        s.moves = array<vec4<f32>, 3>(x.moves, y.moves, z.moves);
        s.mixed = vec3<f32>(x.mixed, y.mixed, z.mixed);
    } else {
        let one = patch_at(s.uv, 0);
        s.moves[0] = one.moves;
        s.mixed.x = one.mixed;
    }
    return s;
}

// The moves of a side, for a picture whose rows may run down.
fn moved(slot: u32, side: u32) -> vec4<f32> {
    let down = upright(slot);
    return spot.moves[side] * vec4<f32>(1.0, down, 1.0, down);
}

// Which way up its rows run.
fn upright(slot: u32) -> f32 {
    return select(1.0, -1.0, (draw.flags.z & (1u << slot)) != 0u);
}

// Where the picture in a slot has `uv`: its rows run down.
fn flipped(slot: u32, uv: vec2<f32>) -> vec2<f32> {
    return select(uv, vec2<f32>(uv.x, 1.0 - uv.y), (draw.flags.z & (1u << slot)) != 0u);
}

// Along one axis, a place in a picture that is held at its edge (1) or mirrored there (3), away from it by `edge`, so that
// the sampler, which repeats, doesn't mix in the far side.
fn held(v: f32, how: u32, edge: f32) -> f32 {
    if (how == 0u) {
        return v;
    }
    return clamp(select(v, 1.0 - abs(1.0 - v + 2.0 * floor(v * 0.5)), how == 3u), edge, 1.0 - edge);
}

// A pack whose channels go on differently past their edges, two bits an axis and four a channel.
fn read_apart(t: texture_2d<f32>, sm: sampler, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, wraps: u32) -> vec4<f32> {
    let size = vec2<f32>(textureDimensions(t));
    let level = 0.5 * log2(max(max(dot(dx * size, dx * size), dot(dy * size, dy * size)), 1.0));
    let edge = min(0.5 * exp2(ceil(level)) / size, vec2<f32>(0.5));
    var out: vec4<f32>;
    for (var i = 0u; i < 4u; i = i + 1u) {
        let how = wraps >> (i * 4u);
        let at = vec2<f32>(held(uv.x, how & 3u, edge.x), held(uv.y, (how >> 2u) & 3u, edge.y));
        out[i] = textureSampleGrad(t, sm, at, dx, dy)[i];
    }
    return out;
}

// Whether the picture in a slot lies where the mesh's second uvs say, and what stands for a side there.
const SECOND_SIDE: u32 = 3u;

fn by_second(slot: u32) -> bool {
    return SECOND && (draw.flags.z & (65536u << slot)) != 0u;
}

fn read_at(t: texture_2d<f32>, sm: sampler, slot: u32, uv: vec2<f32>, side: u32, wraps: u32) -> vec4<f32> {
    if (wraps != 0u) {
        return read_apart(t, sm, uv, laid_dx(uv, slot, side), laid_dy(uv, slot, side), wraps);
    }
    if (SUNK) {
        return textureSampleGrad(t, sm, uv, laid_dx(uv, slot, side), laid_dy(uv, slot, side));
    }
    return textureSample(t, sm, uv);
}

// The picture in a slot as one side of the surface shows it.
fn read_side(t: texture_2d<f32>, sm: sampler, slot: u32, at: vec2<f32>, side: u32, wraps: u32) -> vec4<f32> {
    let uv = flipped(slot, at);
    if (!BROKEN || draw.flags.w == 0u || wraps != 0u || side == SECOND_SIDE) {
        return read_at(t, sm, slot, uv, side, wraps);
    }
    let moves = moved(slot, side);
    let dx = laid_dx(uv, slot, side);
    let dy = laid_dy(uv, slot, side);
    return mix(textureSampleGrad(t, sm, uv + moves.xy, dx, dy), textureSampleGrad(t, sm, uv + moves.zw, dx, dy), spot.mixed[side]);
}

// A picture of the material at this fragment.
fn look(t: texture_2d<f32>, sm: sampler, slot: u32) -> vec4<f32> {
    var wraps = 0u;
    if (slot == S_ORM) {
        wraps = draw.feat.y & 0xffffu;
    } else if (slot == S_FINISH) {
        wraps = draw.feat.y >> 16u;
    }
    let apart = by_second(slot);
    if (PROJECTED && has(F_PROJECTED) && !apart) {
        return read_side(t, sm, slot, spot.x, 0u, wraps) * spot.w.x + read_side(t, sm, slot, spot.y, 1u, wraps) * spot.w.y
            + read_side(t, sm, slot, spot.z, 2u, wraps) * spot.w.z;
    }
    return read_side(t, sm, slot, select(spot.uv, second, apart), select(0u, SECOND_SIDE, apart), wraps);
}

// The occlusion in `orm`, or where it lies by the second uvs and the rest doesn't.
fn occluded(orm: vec4<f32>) -> f32 {
    if (!SECOND || (draw.flags.z & 0x80000000u) == 0u) {
        return orm.r;
    }
    return read_at(orm_tex, orm_sampler, S_ORM, flipped(S_ORM, second), SECOND_SIDE, draw.feat.y & 0xffffu).r;
}

// `n` tilted as the normal map says at `uv`, whose rows run down: a tangent frame from the coordinates' own derivatives.
fn tilted(n: vec3<f32>, p: vec3<f32>, uv: vec2<f32>, side: u32, tilt: vec3<f32>) -> vec3<f32> {
    return tilted_by(n, world_dx(p), -world_dy(p), laid_dx(uv, S_NORMAL, side), -laid_dy(uv, S_NORMAL, side), tilt);
}

// The same where the position and the coordinates go by these from pixel to pixel, across and up.
fn tilted_by(n: vec3<f32>, q0: vec3<f32>, q1: vec3<f32>, st0: vec2<f32>, st1: vec2<f32>, tilt: vec3<f32>) -> vec3<f32> {
    let q1perp = cross(q1, n);
    let q0perp = cross(n, q0);
    let t = q1perp * st0.x + q0perp * st1.x;
    let down = q1perp * st0.y + q0perp * st1.y;
    let det = max(dot(t, t), dot(down, down));
    let k = select(inverseSqrt(max(det, 1e-20)), 0.0, det == 0.0);
    return normalize(t * (tilt.x * k) - down * (tilt.y * k) + n * tilt.z);
}

// `n` with the normal map in it, and how much rougher the detail this pixel can't show makes the surface.
fn mapped_normal(n: vec3<f32>, p: vec3<f32>) -> vec4<f32> {
    let k = draw.map0.w;
    let strength = vec3<f32>(k, k, 1.0);
    if (PROJECTED && has(F_PROJECTED)) {
        let ux = flipped(S_NORMAL, spot.x);
        let uy = flipped(S_NORMAL, spot.y);
        let uz = flipped(S_NORMAL, spot.z);
        let x = read_side(normal_tex, normal_sampler, S_NORMAL, spot.x, 0u, 0u);
        let y = read_side(normal_tex, normal_sampler, S_NORMAL, spot.y, 1u, 0u);
        let z = read_side(normal_tex, normal_sampler, S_NORMAL, spot.z, 2u, 0u);
        let out = tilted(n, p, ux, 0u, (x.xyz * 2.0 - 1.0) * strength) * spot.w.x + tilted(n, p, uy, 1u, (y.xyz * 2.0 - 1.0) * strength) * spot.w.y
            + tilted(n, p, uz, 2u, (z.xyz * 2.0 - 1.0) * strength) * spot.w.z;
        return vec4<f32>(normalize(out), pow2(k * dot(vec3<f32>(x.a, y.a, z.a), spot.w)));
    }
    let uv = flipped(S_NORMAL, spot.uv);
    let t = read_side(normal_tex, normal_sampler, S_NORMAL, spot.uv, 0u, 0u);
    return vec4<f32>(tilted(n, p, uv, 0u, (t.xyz * 2.0 - 1.0) * strength), pow2(k * t.a));
}

// A surface of `roughness` whose normals also differ by `variance` within the pixel.
fn widened(roughness: f32, variance: f32) -> f32 {
    return sqrt(sqrt(min(pow2(pow2(roughness)) + variance, 1.0)));
}

// ─── Noise ──────────────────────────────────────────────────────────────────

// A lattice point's gradient, each component in [-1, 1] (pcg3d).
fn lattice(c: vec3<i32>) -> vec3<f32> {
    var v = bitcast<vec3<u32>>(c) * 1664525u + 1013904223u;
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    v = v ^ (v >> vec3<u32>(16u));
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    return vec3<f32>(v >> vec3<u32>(8u)) * (2.0 / 16777215.0) - 1.0;
}

// Gradient noise, about -1 to 1, and its derivative: quintic interpolation of
// the eight corners' ramps, differentiated term by term.
fn gradient_noise(x: vec3<f32>) -> vec4<f32> {
    let fl = floor(x);
    let i = vec3<i32>(fl);
    let f = x - fl;
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let ga = lattice(i);
    let gb = lattice(i + vec3<i32>(1, 0, 0));
    let gc = lattice(i + vec3<i32>(0, 1, 0));
    let gd = lattice(i + vec3<i32>(1, 1, 0));
    let ge = lattice(i + vec3<i32>(0, 0, 1));
    let gf = lattice(i + vec3<i32>(1, 0, 1));
    let gg = lattice(i + vec3<i32>(0, 1, 1));
    let gh = lattice(i + vec3<i32>(1, 1, 1));
    let va = dot(ga, f);
    let vb = dot(gb, f - vec3<f32>(1.0, 0.0, 0.0));
    let vc = dot(gc, f - vec3<f32>(0.0, 1.0, 0.0));
    let vd = dot(gd, f - vec3<f32>(1.0, 1.0, 0.0));
    let ve = dot(ge, f - vec3<f32>(0.0, 0.0, 1.0));
    let vf = dot(gf, f - vec3<f32>(1.0, 0.0, 1.0));
    let vg = dot(gg, f - vec3<f32>(0.0, 1.0, 1.0));
    let vh = dot(gh, f - vec3<f32>(1.0, 1.0, 1.0));
    let k1 = vb - va;
    let k2 = vc - va;
    let k3 = ve - va;
    let k4 = va - vb - vc + vd;
    let k5 = va - vc - ve + vg;
    let k6 = va - vb - ve + vf;
    let k7 = -va + vb + vc - vd + ve - vf - vg + vh;
    let value = va + u.x * k1 + u.y * k2 + u.z * k3 + u.x * u.y * k4 + u.y * u.z * k5 + u.z * u.x * k6 + u.x * u.y * u.z * k7;
    let g = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga) + u.x * u.y * (ga - gb - gc + gd) + u.y * u.z * (ga - gc - ge + gg)
        + u.z * u.x * (ga - gb - ge + gf) + u.x * u.y * u.z * (-ga + gb + gc - gd + ge - gf - gg + gh)
        + du * vec3<f32>(k1 + u.y * k4 + u.z * k6 + u.y * u.z * k7, k2 + u.z * k5 + u.x * k4 + u.z * u.x * k7, k3 + u.x * k6 + u.y * k5 + u.x * u.y * k7);
    return vec4<f32>(value, g);
}

// Distance to the nearest of a point per cell (Worley's F1), and its derivative.
fn cell_noise(x: vec3<f32>) -> vec4<f32> {
    let fl = floor(x);
    let i = vec3<i32>(fl);
    let f = x - fl;
    var best = 8.0;
    var to = vec3<f32>(0.0);
    for (var z = -1; z <= 1; z = z + 1) {
        for (var y = -1; y <= 1; y = y + 1) {
            for (var k = -1; k <= 1; k = k + 1) {
                let o = vec3<i32>(k, y, z);
                let r = vec3<f32>(o) + lattice(i + o) * 0.5 + 0.5 - f;
                let d = dot(r, r);
                if (d < best) {
                    best = d;
                    to = r;
                }
            }
        }
    }
    let d = sqrt(best);
    return vec4<f32>(d, -to / max(d, 1e-5));
}

// Source s's noise at p (the mesh's own space): a value 0-1, and its gradient per mesh unit.
fn pattern(s: u32, p: vec3<f32>) -> vec4<f32> {
    return noise_at(draw.noise[s], p);
}

// Noise c (scale, octaves, seed, kind) at p.
fn noise_at(c: vec4<f32>, p: vec3<f32>) -> vec4<f32> {
    let kind = u32(c.w);
    let octaves = clamp(u32(c.y), 1u, 8u);
    let q = p * c.x + c.z * vec3<f32>(0.5773, 0.4142, 0.3183);
    var amp = 0.5;
    var freq = 1.0;
    var sum = vec4<f32>(0.0);
    var norm = 0.0;
    for (var o = 0u; o < octaves; o = o + 1u) {
        let at = q * freq + f32(o) * vec3<f32>(1.7, 9.2, 3.1);
        var n: vec4<f32>;
        if (kind == 3u) {
            n = cell_noise(at);
        } else {
            n = gradient_noise(at);
            if (kind == 1u) {
                n = vec4<f32>(1.0 - abs(n.x), -sign(n.x) * n.yzw);
            } else if (kind == 2u) {
                n = vec4<f32>(abs(n.x), sign(n.x) * n.yzw);
            }
        }
        sum = sum + amp * vec4<f32>(n.x, n.yzw * freq);
        norm = norm + amp;
        amp = amp * 0.5;
        freq = freq * 2.0;
    }
    var r = sum / norm;
    r = vec4<f32>(r.x, r.yzw * c.x);
    if (kind == 0u) {
        // fbm sits near zero: spread it over 0-1.
        r = vec4<f32>(0.5 + 1.25 * r.x, 1.25 * r.yzw);
    } else if (kind == 1u) {
        r = vec4<f32>(2.0 * r.x - 1.0, 2.0 * r.yzw);
    } else if (kind == 2u) {
        r = vec4<f32>(2.0 * r.x, 2.0 * r.yzw);
    }
    return vec4<f32>(saturate(r.x), r.yzw);
}

// A height's slope across the screen (dhx, dhy) bent into n (Mikkelsen's surface gradient).
fn bumped(n: vec3<f32>, p: vec3<f32>, dhx: f32, dhy: f32) -> vec3<f32> {
    return bent(n, world_dx(p), world_dy(p), dhx, dhy);
}

// @end

// The same where the position goes by sx and sy from pixel to pixel.
fn bent(n: vec3<f32>, sx: vec3<f32>, sy: vec3<f32>, dhx: f32, dhy: f32) -> vec3<f32> {
    let r1 = cross(sy, n);
    let r2 = cross(n, sx);
    let det = dot(sx, r1);
    let grad = sign(det) * (dhx * r1 + dhy * r2);
    let out = abs(det) * n - grad;
    let len = length(out);
    return select(n, out / len, len > 1e-12);
}
