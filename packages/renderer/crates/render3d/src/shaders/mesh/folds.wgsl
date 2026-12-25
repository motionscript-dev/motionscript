// ─── Where a mesh folds (folds.rs) ──────────────────────────────────────────
// @maps

// Bits of 1e12, far more than any mesh is large: how far off the folds are of a vertex, where a pixel must look itself.
const UNKNOWN: u32 = 0x5368d4a5u;

fn direction(xy: u32, z: u32) -> vec3<f32> {
    return vec3<f32>(unpack2x16snorm(xy), unpack2x16snorm(z).x);
}

// The mesh's folds within `r` of `p`, out (`way` 1) or in (-1), `which` of its lists that is (`folds.rs`): how sharply it folds there
// in all, 1 at a square edge, how far off that is, and how much it is a corner, where folds run three ways. `n`: the way
// the surface faces, as what lies behind it is not on it.
fn near_folds(which: u32, p: vec3<f32>, n: vec3<f32>, r: f32, way: f32) -> vec3<f32> {
    let head = folds[which];
    let table = head.x >> 5u;
    let last = (1u << (head.x & 31u)) - 1u;
    let cell = vec3<i32>(floor(p / bitcast<f32>(head.w)));
    let block = bitcast<vec3<u32>>(cell >> vec3<u32>(2u));
    let mixed = block * vec3<u32>(73856093u, 19349663u, 83492791u);
    let hash = mixed.x ^ mixed.y ^ mixed.z;
    var slot = (hash ^ (hash >> 15u)) & last;
    var found = folds[table + slot];
    if (found.w == 0u) {
        return vec3<f32>(0.0, r, 0.0);
    }
    while (any(found.xyz != block)) {
        slot = (slot + 1u) & last;
        found = folds[table + slot];
        if (found.w == 0u) {
            return vec3<f32>(0.0, r, 0.0);
        }
    }
    let within = bitcast<vec3<u32>>(cell) & vec3<u32>(3u);
    let list = folds[found.w + within.y + 4u * within.z][within.x];
    var bent = 0.0;
    var off = vec2<f32>(0.0);
    var nearest = 1.0;
    var runs = mat2x3<f32>();
    var all = 0.0;
    let first = 4u * (head.y + (list >> 10u));
    for (var i = first; i < first + (list & 1023u); i = i + 1u) {
        let f = head.z + 2u * folds[i / 4u][i % 4u];
        let place = folds[f];
        let to = p - bitcast<vec3<f32>>(place.xyz);
        let half = bitcast<f32>(place.w);
        if (dot(to, to) >= pow2(r + half)) {
            continue;
        }
        let look = folds[f + 1u];
        let along = direction(look.x, look.y);
        let faces = vec3<f32>(unpack2x16snorm(look.y).y, unpack2x16snorm(look.z));
        let t = dot(to, along);
        let away = to - along * t;
        let size = unpack2x16float(look.w);
        let thick = size.y * bitcast<f32>(head.w);
        var d2 = dot(away, away);
        if (thick < 0.0) {
            d2 = pow2(max(sqrt(d2) + thick, 0.0));
        } else {
            d2 += thick * thick;
        }
        d2 /= r * r;
        if (d2 >= 1.0) {
            continue;
        }
        // What the fold has of the ball around here, most in its middle. Two such sums tell how far off folds are, however many
        // pieces they come in, and where they end: 1 less the square of it is 7/6 of the second over the first.
        let h2 = 1.0 - d2;
        let h = sqrt(h2);
        let u = clamp(vec2<f32>(-half - t, half - t) / r, vec2<f32>(-h), vec2<f32>(h));
        let uu = u * u;
        let sums = u * (h2 * h2 - uu * (0.6666667 * h2 - 0.2 * uu));
        let next = u * (h2 * h2 * h2 - uu * (h2 * h2 - uu * (0.6 * h2 - 0.1428571 * uu)));
        let bend = size.x * way;
        let bend2 = min(bend * bend, 3.6);
        let square = 1.0 - bend2 * (0.30843 - 0.0154 * bend2); // cos(45 degrees x bend)
        let seen = dot(n, faces) / square;
        let much = bend * 0.9375 * (sums.y - sums.x);
        let on = much * smoothstep(-0.1, 0.4, seen);
        bent += on;
        if (bend > 0.0) {
            // The nearest counts.
            let close = on / pow2(sqrt(d2) + 0.15);
            nearest = select(nearest, min(nearest, d2 + pow2(max(abs(t) - half, 0.0) / r)), on > 0.0);
            off += close * vec2<f32>(1.09375 * (next.y - next.x) / max(0.9375 * (sums.y - sums.x), 1e-9), 1.0);
            let by = much * smoothstep(-0.6, -0.1, seen);
            all += by;
            runs[0] += by * along * along;
            runs[1] += by * along * along.yzx;
        }
    }
    if (bent <= 0.0 || off.y <= 0.0) {
        return vec3<f32>(0.0, r, 0.0);
    }
    // Shortly before its end a fold would seem nearer than it is.
    let h2 = clamp(off.x / off.y, 0.0, 1.0 - nearest);
    let one = sqrt(dot(runs[0], runs[0]) + 2.0 * dot(runs[1], runs[1])) / all;
    return vec3<f32>(bent / max(h2 * h2 * sqrt(h2), 1e-4), sqrt(1.0 - h2) * r, saturate(7.0 * (1.0 - one) - 2.0));
}
// @end
