// ─── Material stack ─────────────────────────────────────────────────────────
// @maps

struct Painted {
    color: vec3<f32>,
    roughness: f32,
    metalness: f32,
    normal: vec3<f32>,
};

// The coarsest atlas level a picture is read at: its gutter is a texel there (renderer/stack.rs).
const STACK_LOD: f32 = 5.0;

// 0 to 1 as x runs into the region `spread` (0-1) reaches, softly.
fn reach(x: f32, spread: f32) -> f32 {
    let s = max(spread, 0.001);
    return smoothstep(1.0 - s, 1.0 - 0.4 * s, x);
}

fn wrap(x: f32, mode: u32) -> f32 {
    if (mode == 1u) {
        return fract(x);
    }
    if (mode == 2u) {
        return 1.0 - abs(1.0 - (x - 2.0 * floor(x * 0.5)));
    }
    return saturate(x);
}

// Layer l's picture at uv: its luminance times alpha, from its tile of the atlas. The gradients are the unwrapped
// uv's, so a wrap's seam keeps its mip; scaled down so no lookup reads past the tile's gutter.
fn stack_picture(l: u32, uv: vec2<f32>, duv_dx: vec2<f32>, duv_dy: vec2<f32>) -> f32 {
    let r0 = stack[l + 3u];
    let r1 = stack[l + 4u];
    let tile = stack[l + 5u];
    let scale = stack[l + 2u].z;
    let m = mat2x2<f32>(r0.x, r1.x, r0.y, r1.y) * scale;
    var p = vec2<f32>(dot(r0.xyz, vec3<f32>(uv * scale, 1.0)), dot(r1.xyz, vec3<f32>(uv * scale, 1.0)));
    var flip = 1.0;
    if (r0.w > 0.5) {
        p.y = 1.0 - p.y;
        flip = -1.0;
    }
    let modes = u32(r1.w);
    let q = vec2<f32>(wrap(p.x, modes & 3u), wrap(p.y, (modes >> 2u) & 3u));
    let size = vec2<f32>(textureDimensions(ramp_tex));
    var dx = m * duv_dx * vec2<f32>(1.0, flip) * tile.zw;
    var dy = m * duv_dy * vec2<f32>(1.0, flip) * tile.zw;
    let texels = max(length(dx * size), length(dy * size));
    let k = min(1.0, exp2(STACK_LOD) / max(texels, 1e-6));
    return textureSampleGrad(ramp_tex, ramp_sampler, tile.xy + q * tile.zw, dx * k, dy * k).r;
}

const NOWHERE: f32 = -100.0;

// How far a layer's border is moved here, 0.5 on the whole and mostly within 0 to 1, and how that changes across the mesh. Whole
// stretches of it, `1 / long` features long, have much or nothing, the more so the more `uneven`, and its outline is `bites` of
// all sizes. What is finer than `pixel` is left out. Where it can't come to `least` it is NOWHERE, sooner.
fn ragged(p: vec3<f32>, scale: f32, seed: f32, pixel: f32, long: f32, uneven: f32, bites: f32, least: f32) -> vec4<f32> {
    var sum = vec4<f32>(0.0);
    var freq = long * scale;
    var amp = 1.0;
    for (var o = 0u; o < 6u; o = o + 1u) {
        let most = select(1.1 * bites * amp, 0.7 * uneven + 0.64 * bites, o == 0u);
        if (0.5 + sum.x + most < least) {
            return vec4<f32>(NOWHERE, 0.0, 0.0, 0.0);
        }
        let clear = saturate(2.0 - 3.0 * freq * pixel);
        if (clear <= 0.0) {
            break;
        }
        var n = gradient_noise(p * freq + seed * vec3<f32>(0.5773, 0.4142, 0.3183) + f32(o) * vec3<f32>(1.7, 9.2, 3.1));
        if (o > 1u) {
            // Round on the outside, with sharp corners between.
            n = vec4<f32>(abs(n.x) - 0.2, sign(n.x) * n.yzw);
        }
        sum = sum + select(bites * amp, uneven, o == 0u) * clear * vec4<f32>(n.x, n.yzw * freq);
        amp = amp * 0.58;
        freq = freq * 2.15;
    }
    return vec4<f32>(0.5 + sum.x, sum.yzw);
}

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
        let d2 = (dot(away, away) + thick * thick) / (r * r);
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
        let square = 1.0 - bend * bend * (0.30843 - 0.0154 * bend * bend); // cos(45 degrees x bend)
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

// How much more of its width a layer covers at a corner than along an edge, and less on an edge, the smaller its `spread`.
const CORNERS: f32 = 0.8;
const WHOLE: f32 = 0.55;
// How much less dirt covers at the foot of a wall than on a floor, and again under a ceiling, the smaller its `spread`.
const HANGS: f32 = 0.6;
// What folds this much of a square edge, over its layer's width, is round and no edge (`SOFT_EDGE` in `folds.rs`).
const FLAT: f32 = 0.22;
// And this much of a square crease is none.
const SHALLOW: f32 = 0.05;
// How steep a layer's border may be.
const STEEPEST: f32 = 0.7;

// The material's stack painted over its base, bottom layer first: each change moves its slot by the layer's
// strength x region x pattern x the change's amount. `near_too`: also what lies on edges and in creases.
fn paint_stack(base: Painted, in: VsOut, near_too: bool) -> Painted {
    var out = base;
    let n = base.normal;
    var v: vec3<f32>;
    if (frame.camera.w > 0.5) {
        v = frame.camera_dir.xyz;
    } else {
        v = normalize(frame.camera.xyz - in.world_pos);
    }
    let facing = saturate(dot(n, v));
    let uv = in.uv;
    let duv_dx = dpdx(uv);
    let duv_dy = dpdy(uv);
    let first = draw.feat.z;
    let span = stack[first];
    // What edges, creases and tops are seen by, from pixel to pixel: outside the loop, where all are asked.
    var world_dx: vec3<f32>;
    var world_dy: vec3<f32>;
    var local_dx: vec3<f32>;
    var local_dy: vec3<f32>;
    var near_dx: vec3<f32>;
    var near_dy: vec3<f32>;
    var off_dx: vec2<f32>;
    var off_dy: vec2<f32>;
    // What lies on top lies over the finest dents.
    var near = vec3<f32>(-2.0, -2.0, 0.5 * (n.y + g_geometry_n.y));
    // How far off the folds are, in the mesh's own even units.
    var off = vec2<f32>(0.0);
    var corner = 0.0;
    var pixel = 0.0;
    var copy = 0.0;
    if (WORN) {
        let reaches = stack[first + 1u].xy;
        let p = in.still_pos * span.w;
        let faces = normalize(in.still_normal.xyz + vec3<f32>(0.0, 1e-20, 0.0));
        if (near_too && reaches.x > 0.0 && folds[0].z > 0u) {
            let f = near_folds(0u, p, faces, reaches.x, 1.0);
            near.x = min((f.x - FLAT) / (1.0 - FLAT), 1.0) - 1.0;
            off.x = f.y;
            corner = f.z;
        }
        if (near_too && reaches.y > 0.0 && folds[1].z > 0u) {
            let f = near_folds(1u, p, faces, reaches.y, -1.0);
            // Dirt keeps to shallow folds too.
            near.y = sqrt(saturate((f.x - SHALLOW) / 0.6)) - 1.0;
            off.y = f.y;
        }
        copy = round(in.still_normal.w) * 7.31;
        world_dx = dpdx(in.world_pos);
        world_dy = dpdy(in.world_pos);
        local_dx = dpdx(in.still_pos);
        local_dy = dpdy(in.still_pos);
        near_dx = dpdx(near);
        near_dy = dpdy(near);
        off_dx = dpdx(off);
        off_dy = dpdy(off);
        pixel = sqrt(max(dot(local_dx, local_dx), dot(local_dy, local_dy)));
    }
    // Most of a thing is far from its edges and creases, and nothing else may be painted.
    if (WORN && span.z > 0.0 && max(near.x, near.y) <= -1.0) {
        return out;
    }
    let height = saturate((in.local_pos.y - span.x) / max(span.y - span.x, 1e-6));
    for (var i = 0u; i < draw.feat.w; i = i + 1u) {
        let l = first + 2u + i * 8u;
        let amounts = stack[l + 1u];
        let kinds = stack[l + 2u];
        let place = u32(kinds.x);
        let pattern_kind = u32(kinds.y);
        var mask = amounts.z;
        if (WORN && place >= 4u) {
            if (mask <= 0.0 || amounts.w <= 0.0) {
                continue;
            }
            let border = stack[l + 6u];
            // How far inside the layer's border this is, and how that changes across the screen: along an edge in widths of
            // the layer, on top as a share of the way from the steepest it lies on to level.
            var x: f32;
            var slope: vec2<f32>;
            if (place == 4u) {
                let steepest = cos(1.5707963 * amounts.w);
                let k = 1.0 / max(1.0 - steepest, 1e-3);
                x = (near.z - steepest) * k;
                slope = vec2<f32>(near_dx.z, near_dy.z) * k;
                // No noise reaches down there.
                if (x < -2.0) {
                    continue;
                }
            } else {
                let c = place - 5u;
                x = near[c] - off[c] * border.x;
                slope = vec2<f32>(near_dx[c] - off_dx[c] * border.x, near_dy[c] - off_dy[c] * border.x);
                if (x < -1.0) {
                    continue;
                }
            }
            var far = 2.0 * amounts.w - 0.5;
            var rough = vec2<f32>(0.0);
            if (pattern_kind == 1u) {
                // What moves the border besides the noise.
                var by = 2.0 * amounts.w - 1.0;
                if (place == 5u) {
                    // Corners first, and whole stretches of an edge not at all.
                    by += CORNERS * corner - WHOLE * (1.0 - amounts.w);
                } else if (place == 6u) {
                    // It lies more than it hangs, and washes down. By the thing's own up, or it would move as that turns.
                    let up = in.still_normal.y / max(length(in.still_normal.xyz), 1e-6);
                    by -= HANGS * (1.0 - amounts.w) * (1.0 - up + (1.0 - abs(up)) * height);
                }
                // On top the border is where `spread` says: see below.
                let moved = select(by, -0.5, place == 4u);
                let least = -x - moved - max(0.5 * border.y, 1.1 * length(slope)) - 0.3;
                // In creases, the softer, the less of an outline it has.
                let r = ragged(in.still_pos, kinds.z, kinds.w + copy, pixel, select(select(0.16, 0.1, place == 5u), 0.09, place == 6u),
                    select(1.5, 1.0, place == 6u), select(1.5, mix(1.5, 0.3, border.y), place == 6u), least);
                if (r.x == NOWHERE) {
                    continue;
                }
                far = by + r.x;
                rough = vec2<f32>(dot(r.yzw, local_dx), dot(r.yzw, local_dy));
            } else if (pattern_kind == 2u) {
                far = 2.0 * amounts.w - 1.0 + stack_picture(l, uv, duv_dx, duv_dy);
            }
            if (place == 4u) {
                far = far - 2.0 * amounts.w + 0.5;
            } else {
                // No layer goes past its width, its soft border neither: the farther out, the less it is moved.
                let half = 0.5 - 0.25 * border.y;
                if (far > half) {
                    let left = exp((half - far) / half);
                    far = 2.0 * half - half * left;
                    rough = rough * left;
                }
            }
            slope = slope + rough;
            x = x + far;
            let blur = 2.2 * length(slope);
            var wide = max(border.y, max(blur, 1e-4));
            let start = 0.5 * wide;
            if (place == 6u) {
                // The softer, the more it goes on getting thicker up to the crease itself.
                wide = mix(wide, max(wide, far + start), saturate(2.0 * border.y));
            }
            let t = saturate((x + start) / wide);
            // What gathers in a crease is thickest there and thins out, where a chip is all or nothing.
            var covers = t * t * (3.0 - 2.0 * t);
            var falls = 6.0 * t * (1.0 - t);
            if (place == 6u) {
                // Where it reaches less far there is less of it.
                let thick = mix(1.0, smoothstep(-0.4, 0.8, far), border.y);
                covers = thick * mix(t * t, t * t * t, border.y);
                falls = select(thick * mix(2.0 * t, 3.0 * t * t, border.y), 0.0, t >= 1.0);
            }
            if (place != 4u && blur > border.y) {
                // Finer than a pixel, it covers no more of it than it is wide: what a border so soft adds past it goes.
                let ends = saturate(far / blur + 0.5);
                let share = saturate(max(far, 0.0) / max(blur * ends * ends * ends * (1.0 - 0.5 * ends), 1e-6));
                covers *= mix(1.0, share, 1.0 - border.y / blur);
            }
            mask = mask * covers;
            if (border.z != 0.0) {
                // The step at its border, in the world's metres.
                let metre = sqrt((dot(world_dx, world_dx) + dot(world_dy, world_dy)) / max(dot(local_dx, local_dx) + dot(local_dy, local_dy), 1e-24));
                var d = slope * (border.z * metre * amounts.z * falls / wide);
                // No steeper than a pixel shows.
                d = d * min(1.0, STEEPEST * pixel * metre / max(length(d), 1e-12));
                out.normal = bent(out.normal, world_dx, world_dy, d.x, d.y);
            }
        } else {
            if (place == 1u) { // rim
                mask = mask * reach(1.0 - facing, amounts.w);
            } else if (place == 2u) { // facing
                mask = mask * reach(facing, amounts.w);
            } else if (place == 3u) { // bottom
                mask = mask * reach(1.0 - height, amounts.w);
            }
            if (pattern_kind == 1u) {
                mask = mask * smoothstep(0.38, 0.62, noise_at(vec4<f32>(kinds.z, 4.0, kinds.w, 0.0), in.local_pos).x);
            } else if (pattern_kind == 2u) {
                mask = mask * stack_picture(l, uv, duv_dx, duv_dy);
            }
        }
        if (mask <= 0.0) {
            continue;
        }
        let color = stack[l];
        let to = stack[l + 7u];
        let metal = mix(out.metalness, to.y, mask * amounts.y);
        var tinted = mix(out.color, color.rgb, mask * color.w);
        if (WORN && metal < 1.0) {
            // Where bare metal and paint share a pixel, only the paint is matt: a mean of both would be lighter than either.
            let bare = mix(out.metalness, to.y, amounts.y);
            let matt = mix(out.color * (1.0 - out.metalness), mix(out.color, color.rgb, color.w) * (1.0 - bare), mask) / (1.0 - metal);
            tinted = mix(matt, tinted, pow2(pow2(metal)));
        }
        out.color = tinted;
        out.roughness = mix(out.roughness, to.x, mask * amounts.x);
        out.metalness = metal;
    }
    return out;
}
// @end
