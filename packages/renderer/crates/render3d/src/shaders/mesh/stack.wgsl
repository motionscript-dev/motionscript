// ─── Material stack ─────────────────────────────────────────────────────────
// @maps

struct Painted {
    color: vec3<f32>,
    roughness: f32,
    metalness: f32,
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

// The material's stack painted over its base, bottom layer first: each change moves its slot by the layer's
// strength x region x pattern x the change's amount.
fn paint_stack(base: Painted, n: vec3<f32>, world_pos: vec3<f32>, local_pos: vec3<f32>, uv: vec2<f32>) -> Painted {
    var out = base;
    var v: vec3<f32>;
    if (frame.camera.w > 0.5) {
        v = frame.camera_dir.xyz;
    } else {
        v = normalize(frame.camera.xyz - world_pos);
    }
    let facing = saturate(dot(n, v));
    let duv_dx = dpdx(uv);
    let duv_dy = dpdy(uv);
    let first = draw.feat.z;
    let span = stack[first];
    let height = saturate((local_pos.y - span.x) / max(span.y - span.x, 1e-6));
    for (var i = 0u; i < draw.feat.w; i = i + 1u) {
        let l = first + 1u + i * 6u;
        let color = stack[l];
        let amounts = stack[l + 1u];
        let kinds = stack[l + 2u];
        let place = u32(kinds.x);
        var mask = amounts.z;
        if (place == 1u) { // rim
            mask = mask * reach(1.0 - facing, amounts.w);
        } else if (place == 2u) { // facing
            mask = mask * reach(facing, amounts.w);
        } else if (place == 3u) { // bottom
            mask = mask * reach(1.0 - height, amounts.w);
        }
        let pattern_kind = u32(kinds.y);
        if (pattern_kind == 1u) {
            mask = mask * smoothstep(0.38, 0.62, noise_at(vec4<f32>(kinds.z, 4.0, kinds.w, 0.0), local_pos).x);
        } else if (pattern_kind == 2u) {
            mask = mask * stack_picture(l, uv, duv_dx, duv_dy);
        }
        out.color = mix(out.color, color.rgb, mask * color.w);
        out.roughness = mix(out.roughness, 1.0, mask * amounts.x);
        out.metalness = mix(out.metalness, 1.0, mask * amounts.y);
    }
    return out;
}
// @end
