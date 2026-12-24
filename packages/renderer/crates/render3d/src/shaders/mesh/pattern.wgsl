// @maps
fn other_uv(i: u32, uv: vec2<f32>) -> vec2<f32> {
    let t = draw.maps[i];
    var o = uv * t.zw + t.xy;
    if ((draw.flags.z & (1u << i)) != 0u) {
        o.y = 1.0 - o.y;
    }
    return o;
}

// three's perturbNormal2Arb: a tangent frame from the uv's own derivatives.
fn perturbed(n: vec3<f32>, p: vec3<f32>, uv: vec2<f32>, map_n: vec3<f32>) -> vec3<f32> {
    let q0 = dpdx(p);
    let q1 = -dpdy(p);
    let st0 = dpdx(uv);
    let st1 = -dpdy(uv);
    let q1perp = cross(q1, n);
    let q0perp = cross(n, q0);
    let t = q1perp * st0.x + q0perp * st1.x;
    let b = q1perp * st0.y + q0perp * st1.y;
    let det = max(dot(t, t), dot(b, b));
    let k = select(inverseSqrt(max(det, 1e-20)), 0.0, det == 0.0);
    return normalize(t * (map_n.x * k) + b * (map_n.y * k) + n * map_n.z);
}

// The uv of the anisotropy (0), iridescence thickness (1) and displacement (2) maps.
fn extra_uv(i: u32, uv: vec2<f32>) -> vec2<f32> {
    let t = draw.xmaps[i];
    var o = uv * t.zw + t.xy;
    if ((draw.feat.y & (1u << i)) != 0u) {
        o.y = 1.0 - o.y;
    }
    return o;
}

// A source's own uv transform applied to coordinates: map, roughness, normal, displacement.
fn source_uv(s: u32, uv: vec2<f32>) -> vec2<f32> {
    switch s {
        case 0u: {
            var o = vec2<f32>(dot(draw.map0.xyz, vec3<f32>(uv, 1.0)), dot(draw.map1.xyz, vec3<f32>(uv, 1.0)));
            if (has(F_MAP_FLIP_Y)) {
                o.y = 1.0 - o.y;
            }
            return o;
        }
        case 1u: { return other_uv(1u, uv); }
        case 2u: { return other_uv(0u, uv); }
        default: { return extra_uv(2u, uv); }
    }
}

// ─── Triplanar ──────────────────────────────────────────────────────────────

struct Triplanar {
    x: vec2<f32>,
    y: vec2<f32>,
    z: vec2<f32>,
    w: vec3<f32>,
};

// The mesh's own position seen down each axis (v up, mirrored on the far side so
// each face reads the right way round), weighted by how squarely it faces it.
fn triplanar(s: u32, p: vec3<f32>, normal: vec3<f32>) -> Triplanar {
    let n = normalize(normal);
    var w = pow(abs(n), vec3<f32>(draw.disp.z));
    w = w / max(w.x + w.y + w.z, 1e-6);
    let sg = select(vec3<f32>(-1.0), vec3<f32>(1.0), n >= vec3<f32>(0.0));
    return Triplanar(source_uv(s, vec2<f32>(-p.z * sg.x, p.y)), source_uv(s, vec2<f32>(p.x, -p.z * sg.y)), source_uv(s, vec2<f32>(p.x * sg.z, p.y)), w);
}

fn tri_sample(t: texture_2d<f32>, sm: sampler, q: Triplanar) -> vec4<f32> {
    return textureSample(t, sm, q.x) * q.w.x + textureSample(t, sm, q.y) * q.w.y + textureSample(t, sm, q.z) * q.w.z;
}

// Each projection's tangent-space normal through its own uv's frame, blended.
fn tri_normal(n: vec3<f32>, p: vec3<f32>, q: Triplanar) -> vec3<f32> {
    let k = vec2<f32>(draw.map0.w, draw.map1.w);
    let mx = textureSample(normal_tex, normal_sampler, q.x).xyz * 2.0 - 1.0;
    let my = textureSample(normal_tex, normal_sampler, q.y).xyz * 2.0 - 1.0;
    let mz = textureSample(normal_tex, normal_sampler, q.z).xyz * 2.0 - 1.0;
    let nx = perturbed(n, p, q.x, vec3<f32>(mx.xy * k, mx.z));
    let ny = perturbed(n, p, q.y, vec3<f32>(my.xy * k, my.z));
    let nz = perturbed(n, p, q.z, vec3<f32>(mz.xy * k, mz.z));
    return normalize(nx * q.w.x + ny * q.w.y + nz * q.w.z);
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

// A height's slope across the screen (dhx, dhy) bent into n (Mikkelsen's
// surface gradient, as three's bump map).
fn bumped(n: vec3<f32>, p: vec3<f32>, dhx: f32, dhy: f32) -> vec3<f32> {
    let sx = dpdx(p);
    let sy = dpdy(p);
    let r1 = cross(sy, n);
    let r2 = cross(n, sx);
    let det = dot(sx, r1);
    let grad = sign(det) * (dhx * r1 + dhy * r2);
    let out = abs(det) * n - grad;
    let len = length(out);
    return select(n, out / len, len > 1e-12);
}
// @end
