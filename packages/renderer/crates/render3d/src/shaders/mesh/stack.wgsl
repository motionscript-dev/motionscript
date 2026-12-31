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

// Whether all corners of a triangle know how far `off` the folds are: one that doesn't says so by a number far from any.
fn all_felt(off: f32, reach: f32) -> bool {
    return abs(off) < 4.0 * reach;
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

// What a layer's masks are told of a fragment, how it goes from pixel to pixel among it: found before any loop, where all of a pixel's
// neighbours ask.
struct Seen {
    facing: f32,
    uv: vec2<f32>,
    uv_dx: vec2<f32>,
    uv_dy: vec2<f32>,
    // How high up the mesh, and what a metre of it adds.
    high: f32,
    higher: f32,
    // How far inside edges, creases and tops, and how far off the folds are, in the mesh's own even units.
    near: vec3<f32>,
    near_dx: vec3<f32>,
    near_dy: vec3<f32>,
    off: vec2<f32>,
    off_dx: vec2<f32>,
    off_dy: vec2<f32>,
    corner: f32,
    // A pixel's own size, on the mesh as it is before it moves, and which copy this is.
    across: f32,
    copy: f32,
    world_dx: vec3<f32>,
    world_dy: vec3<f32>,
    local_dx: vec3<f32>,
    local_dy: vec3<f32>,
    view: vec3<f32>,
    faces: vec3<f32>,
    faces_dx: vec3<f32>,
    faces_dy: vec3<f32>,
    front: bool,
};

// What a region and its pattern leave of a layer, `by` from here.
fn plain_mask(l: u32, in: VsOut, seen: Seen, by: Shift) -> f32 {
    let kinds = stack[l + 2u];
    let spread = stack[l + 1u].w;
    let place = u32(kinds.x);
    let pattern_kind = u32(kinds.y);
    var facing = seen.facing;
    var high = seen.high;
    if (MASKED) {
        facing = saturate(facing + dot(by.normal, seen.view));
        high = saturate(high + by.local.y * seen.higher);
    }
    var mask = 1.0;
    if (place == 1u) { // rim
        mask = reach(1.0 - facing, spread);
    } else if (place == 2u) { // facing
        mask = reach(facing, spread);
    } else if (place == 3u) { // bottom
        mask = reach(1.0 - high, spread);
    }
    if (pattern_kind == 1u) {
        mask = mask * smoothstep(0.38, 0.62, noise_at(vec4<f32>(kinds.z, 4.0, kinds.w, 0.0), in.local_pos + by.local).x);
    } else if (pattern_kind == 2u) {
        mask = mask * stack_picture(l, seen.uv + by.uv, seen.uv_dx, seen.uv_dy);
    } else if (MASKED && pattern_kind == 3u) {
        mask = author_mask(kinds, in, seen.faces, seen.front, by);
    }
    return mask;
}

// How much of a layer the mask in the rows after `l` leaves, 0 to 1, and how that changes across the screen, where that takes a step.
fn mask_at(l: u32, in: VsOut, seen: Seen) -> vec3<f32> {
    let spread = stack[l + 1u].w;
    let kinds = stack[l + 2u];
    let place = u32(kinds.x);
    let pattern_kind = u32(kinds.y);
    let nothing = vec3<f32>(0.0);
    if (WORN && place >= 4u) {
        if (spread <= 0.0) {
            return nothing;
        }
        let border = stack[l + 6u];
        // How far inside the layer's border this is, and how that changes across the screen: along an edge in widths of
        // the layer, on top as a share of the way from the steepest it lies on to level.
        var x: f32;
        var slope: vec2<f32>;
        if (place == 4u) {
            let steepest = cos(1.5707963 * spread);
            let k = 1.0 / max(1.0 - steepest, 1e-3);
            x = (seen.near.z - steepest) * k;
            slope = vec2<f32>(seen.near_dx.z, seen.near_dy.z) * k;
            // No noise reaches down there.
            if (x < -2.0) {
                return nothing;
            }
        } else {
            let c = place - 5u;
            x = seen.near[c] - seen.off[c] * border.x;
            slope = vec2<f32>(seen.near_dx[c] - seen.off_dx[c] * border.x, seen.near_dy[c] - seen.off_dy[c] * border.x);
            if (x < -1.0) {
                return nothing;
            }
        }
        var far = 2.0 * spread - 0.5;
        var rough = vec2<f32>(0.0);
        if (pattern_kind == 1u) {
            // What moves the border besides the noise.
            var by = 2.0 * spread - 1.0;
            if (place == 5u) {
                // Corners first, and whole stretches of an edge not at all.
                by += CORNERS * seen.corner - WHOLE * (1.0 - spread);
            } else if (place == 6u) {
                // It lies more than it hangs, and washes down. By the thing's own up, or it would move as that turns.
                let up = in.still_normal.y / max(length(in.still_normal.xyz), 1e-6);
                by -= HANGS * (1.0 - spread) * (1.0 - up + (1.0 - abs(up)) * seen.high);
            }
            // On top the border is where `spread` says: see below.
            let moved = select(by, -0.5, place == 4u);
            let least = -x - moved - max(0.5 * border.y, 1.1 * length(slope)) - 0.3;
            // In creases, the softer, the less of an outline it has.
            let r = ragged(in.still_pos, kinds.z, kinds.w + seen.copy, seen.across, select(select(0.16, 0.1, place == 5u), 0.09, place == 6u),
                select(1.5, 1.0, place == 6u), select(1.5, mix(1.5, 0.3, border.y), place == 6u), least);
            if (r.x == NOWHERE) {
                return nothing;
            }
            far = by + r.x;
            rough = vec2<f32>(dot(r.yzw, seen.local_dx), dot(r.yzw, seen.local_dy));
        } else if (pattern_kind == 2u) {
            far = 2.0 * spread - 1.0 + stack_picture(l, seen.uv, seen.uv_dx, seen.uv_dy);
        }
        if (place == 4u) {
            far = far - 2.0 * spread + 0.5;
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
        return vec3<f32>(covers, slope * (falls / wide));
    }
    let here = Shift(vec3<f32>(0.0), vec3<f32>(0.0), vec2<f32>(0.0), vec3<f32>(0.0));
    if (MASKED) {
        // What has no slope of its own is asked again a pixel off to each side.
        let steps = select(1u, 3u, stack[l + 6u].z != 0.0);
        var covers = 0.0;
        var slope = vec2<f32>(0.0);
        for (var k = 0u; k < steps; k = k + 1u) {
            var by = here;
            if (k == 1u) {
                by = Shift(seen.world_dx, seen.local_dx, seen.uv_dx, seen.faces_dx);
            } else if (k == 2u) {
                by = Shift(seen.world_dy, seen.local_dy, seen.uv_dy, seen.faces_dy);
            }
            let there = plain_mask(l, in, seen, by);
            if (k == 0u) {
                covers = there;
            } else if (k == 1u) {
                slope.x = there - covers;
            } else {
                slope.y = there - covers;
            }
        }
        return vec3<f32>(covers, slope);
    }
    return vec3<f32>(plain_mask(l, in, seen, here), 0.0, 0.0);
}

// The material's stack painted over its base, bottom layer first: at each point there is a layer's strength x its masks of it.
// With `RICH` what else it is goes into `made`. `near_too`: also what lies on edges and in creases.
fn paint_stack(base: Painted, in: VsOut, near_too: bool, front: bool) -> Painted {
    var out = base;
    let n = base.normal;
    var v: vec3<f32>;
    if (frame.camera.w > 0.5) {
        v = frame.camera_dir.xyz;
    } else {
        v = normalize(frame.camera.xyz - in.world_pos);
    }
    let first = draw.feat.z;
    let span = stack[first];
    var seen: Seen;
    seen.facing = saturate(dot(n, v));
    seen.uv = in.uv;
    seen.uv_dx = uv_dx(in);
    seen.uv_dy = uv_dy(in);
    // What lies on top lies over the finest dents.
    seen.near = vec3<f32>(-2.0, -2.0, 0.5 * (n.y + g_geometry_n.y));
    if (WORN) {
        let reaches = stack[first + 1u].xy;
        let p = in.still_pos * span.w;
        let faces = normalize(in.still_normal.xyz + vec3<f32>(0.0, 1e-20, 0.0));
        if (near_too && reaches.x > 0.0 && folds[0].z > 0u) {
            var f = in.felt;
            if (!all_felt(in.felt.y, reaches.x)) {
                f = near_folds(0u, p, faces, reaches.x, 1.0);
            }
            seen.near.x = min((f.x - FLAT) / (1.0 - FLAT), 1.0) - 1.0;
            seen.off.x = f.y;
            seen.corner = f.z;
        }
        if (near_too && reaches.y > 0.0 && folds[1].z > 0u) {
            var f = vec3<f32>(in.body.zw, 0.0);
            if (!all_felt(in.body.w, reaches.y)) {
                f = near_folds(1u, p, faces, reaches.y, -1.0);
            }
            // Dirt keeps to shallow folds too.
            seen.near.y = sqrt(saturate((f.x - SHALLOW) / 0.6)) - 1.0;
            seen.off.y = f.y;
        }
        seen.copy = round(in.still_normal.w) * 7.31;
        seen.near_dx = dpdx(seen.near);
        seen.near_dy = dpdy(seen.near);
        seen.off_dx = dpdx(seen.off);
        seen.off_dy = dpdy(seen.off);
    }
    if (WORN || MASKED) {
        var still = in.local_pos;
        if (WORN) {
            still = in.still_pos;
        }
        seen.world_dx = world_dx(in.world_pos);
        seen.world_dy = world_dy(in.world_pos);
        seen.local_dx = dpdx(still);
        seen.local_dy = dpdy(still);
        if (SUNK) {
            seen.local_dx = select(flat_mesh.local_dx, flat_mesh.still_dx, WORN);
            seen.local_dy = select(flat_mesh.local_dy, flat_mesh.still_dy, WORN);
        }
        seen.across = sqrt(max(dot(seen.local_dx, seen.local_dx), dot(seen.local_dy, seen.local_dy)));
    }
    if (MASKED) {
        seen.view = v;
        seen.faces = g_geometry_n;
        seen.faces_dx = dpdx(g_geometry_n);
        seen.faces_dy = dpdy(g_geometry_n);
        seen.front = front;
    }
    var s: Step;
    if (RICH) {
        s = Step(in.uv, seen.uv_dx, seen.uv_dy, world_dx(in.world_pos), world_dy(in.world_pos), local_dx(in), local_dy(in));
        made.solid = stack[first + 1u].z;
    }
    // Most of a thing is far from its edges and creases, and nothing else may be painted.
    if (WORN && span.z > 0.0 && max(seen.near.x, seen.near.y) <= -1.0) {
        return out;
    }
    seen.higher = 1.0 / max(span.y - span.x, 1e-6);
    seen.high = saturate((in.local_pos.y - span.x) / max(span.y - span.x, 1e-6));
    for (var i = 0u; i < layer_count(); i = i + 1u) {
        let l = first + 2u + i * select(8u, 26u, RICH);
        let amounts = stack[l + 1u];
        if (amounts.z <= 0.0) {
            continue;
        }
        let border = stack[l + 6u];
        var covers = vec3<f32>(1.0, 0.0, 0.0);
        if (MASKED) {
            // All of its masks have to say so.
            let masks = u32(stack[l + 7u].z);
            for (var k = 0u; k <= masks && covers.x > 0.0; k = k + 1u) {
                let one = mask_at(select(first + u32(border.w) + (k - 1u) * 6u, l, k == 0u), in, seen);
                covers = vec3<f32>(covers.x * one.x, covers.yz * one.x + one.yz * covers.x);
            }
        } else {
            covers = mask_at(l, in, seen);
        }
        var mask = amounts.z * covers.x;
        var turn = vec2<f32>(0.0);
        if ((WORN || MASKED) && border.z != 0.0 && any(covers.yz != vec2<f32>(0.0))) {
            // The step at its border, in the world's metres.
            let metre = sqrt((dot(seen.world_dx, seen.world_dx) + dot(seen.world_dy, seen.world_dy)) / max(dot(seen.local_dx, seen.local_dx) + dot(seen.local_dy, seen.local_dy), 1e-24));
            var d = covers.yz * (border.z * metre * amounts.z);
            // No steeper than a pixel shows.
            d = d * min(1.0, STEEPEST * seen.across * metre / max(length(d), 1e-12));
            if (RICH) {
                turn = d;
            } else {
                out.normal = bent(out.normal, seen.world_dx, seen.world_dy, d.x, d.y);
            }
        }
        if (mask <= 0.0) {
            continue;
        }
        var color = stack[l];
        var to = stack[l + 7u];
        if (RICH) {
            let cover = cover_at(l, in, select(out.normal, g_geometry_n, color.w > 0.0), s);
            mask = mask * cover.color.a;
            if (mask <= 0.0) {
                continue;
            }
            color = vec4<f32>(cover.color.rgb, color.w);
            to = vec4<f32>(cover.roughness, cover.metalness, 0.0, 0.0);
            out.normal = normalize(mix(out.normal, cover.normal, mask));
            if ((WORN || MASKED) && any(turn != vec2<f32>(0.0))) {
                out.normal = bent(out.normal, seen.world_dx, seen.world_dy, turn.x, turn.y);
            }
            cover_rest(l, mask);
        }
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
