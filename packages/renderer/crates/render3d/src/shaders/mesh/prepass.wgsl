// ─── Depth and normals ──────────────────────────────────────────────────────

struct Unlit {
    diffuse: vec4<f32>,
    facing: vec3<f32>,
    // light of its own, and whether it takes any
    glow: vec3<f32>,
    matt: bool,
};

fn unlit(in: VsOut, front: bool) -> Unlit {
    var diffuse = base_color(in);
    var glow = draw.emissive.rgb;
    var matt = draw.flags.x == 1u || draw.flags.x == 5u;
    var facing = geometry_normal(in, front);
    if (CUTS && diffuse.a < draw.pbr.z) {
        discard;
    }
    return Unlit(diffuse, facing, glow, matt);
}

// The opaque scene's distance along the view axis, before it is lit.
@fragment
fn fs_prepass(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    // For what it cuts away.
    let seen = unlit(met(in, front), front);
    return vec4<f32>(in.depth_and_off.x, seen.diffuse.a * 0.0, 0.0, 1.0);
}

// ─── The wide view ──────────────────────────────────────────────────────────
// The opaque scene at half size or less and a little past the picture's edges, for indirect light (indirect.wgsl).

struct Wide {
    // `packed_shape`
    @location(0) shape: vec4<f32>,
    // What it sends back of the light that falls on it, and of its own, to anywhere; `packed_kinds`.
    @location(1) light: vec4<f32>,
};

// A fragment of it as one of the picture's pixels, for what a shader reads of its place.
fn in_picture(in: VsOut) -> VsOut {
    var out = in;
    out.clip = vec4<f32>((in.clip.xy + frame.wide.x + 1.0) * frame.wide.y, in.clip.zw);
    return out;
}

@fragment
fn fs_wide(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return packed_shape(normalize((frame.view * vec4<f32>(unlit(in_picture(in), front).facing, 0.0)).xyz), in.depth_and_off.x);
}

@fragment
fn fs_wide_lit(in: VsOut, @builtin(front_facing) front: bool) -> Wide {
    return sent_light(in, unlit(in_picture(in), front), front);
}

// The light a surface sends to anywhere: what comes straight from lights, from all around it, and its own.
struct Sent {
    direct: vec3<f32>,
    around: vec3<f32>,
    own: vec3<f32>,
    color: vec3<f32>,
    facing: vec3<f32>,
};

// `seen` is told by who calls: FXC fails on a `discard` any deeper.
fn sent_light(in: VsOut, seen: Unlit, front: bool) -> Wide {
    let all = sends(in, seen, front);
    let sent = all.direct + all.around + all.own;
    let shares = vec2<f32>(luminance(all.around), luminance(all.own)) / max(luminance(sent), 1e-6);
    return Wide(
        packed_shape(normalize((frame.view * vec4<f32>(all.facing, 0.0)).xyz), in.depth_and_off.x),
        vec4<f32>(clamp(sent, vec3<f32>(0.0), vec3<f32>(WIDE_BRIGHTEST)), packed_kinds(max(all.color.r, max(all.color.g, all.color.b)), saturate(shares))),
    );
}

fn sends(in: VsOut, seen: Unlit, front: bool) -> Sent {
    let n = seen.facing;
    let kind = draw.flags.x;
    var color = seen.diffuse.rgb;
    // @maps
    let face = own_face(in);
    // @end
    var glow = seen.glow;
    made = made_itself();
    // @maps
    if (MAPPED && has(F_EMISSION_MAP)) {
        glow = glow * look(emission_tex, emission_sampler, S_EMISSION).rgb;
    }
    if (STACKED && layer_count() > 0u) {
        g_geometry_n = n;
        // Chips and dirt are too small to tell in the light a surface sends on.
        made.emission = glow;
        color = paint_stack(Painted(color, draw.pbr.x, draw.pbr.y, n), in, false, front).color;
        if (RICH) {
            glow = made.emission;
        }
    }
    // @end
    var direct = vec3<f32>(0.0);
    var around = vec3<f32>(0.0);
    var own = vec3<f32>(0.0);
    if (seen.matt) {
        // A metal's mirrored light goes back to the scene as well: as if it were matt.
        let light = matt_light(in.world_pos, n, frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW));
        direct = light.direct;
        // @maps
        if (SCATTER) {
            enter_body(in.body.xy, n, face, color);
            direct = body_matt(direct, in.world_pos, frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW));
        }
        // @end
        direct = direct * color;
        own = glow;
        around = light.around * color * draw.emissive.w;
    } else if (kind == 0u) {
        own = color;
    } else if (kind == 1u) {
        own = glow;
    } else if (kind == 3u) {
        // The ground: the page, in the light on it.
        let light = matt_light(in.world_pos, n, true);
        around = mix(vec3<f32>(0.5), frame.under.rgb, frame.under.a) * (luminance(light.direct + light.around) / max(light.open, 1e-6));
    }
    return Sent(direct, around, own, color, n);
}

// How bright a surface's colour is, and how much of what it sends comes from all around it and is light of its own: 64 by 21
// by 22 steps, counted in the numbers a half float has, from 2^-14 up.
const KINDS_FROM: u32 = 115712u;
fn packed_kinds(color: f32, shares: vec2<f32>) -> f32 {
    let steps = vec3<u32>(vec3<f32>(saturate(color), shares) * vec3<f32>(63.0, 20.0, 21.0) + 0.5);
    return bitcast<f32>((KINDS_FROM + steps.x + 64u * (steps.y + 21u * steps.z)) << 13u);
}

// A small thing brighter than this is met by too few samples to light what is around it evenly.
const WIDE_BRIGHTEST: f32 = 16.0;

// Where a lens blur takes something for what is seen at a pixel, though it left no depth: its own depth is written, by
// the pipeline. `frame.reflections.x` is the distance in focus.
@fragment
fn fs_through(in: VsOut, @builtin(front_facing) front: bool) {
    let c = unlit(met(in, front), front).diffuse;
    var covers = select(c.a, 1.0, has(F_OPAQUE));
    if (has(F_LIGHT)) {
        covers = covers * max(c.r, max(c.g, c.b));
    }
    if (covers < 0.5) {
        discard;
    }
    if (draw.flags.x == 1u && (draw.layer0.z > 0.0 || (draw.feat.x & G_GLASS) != 0u)) {
        // Glass shows itself and what is behind it: neither may blur the other when that is the one in focus.
        let behind = max(textureLoad(depth_tex, vec2<i32>(in.clip.xy), 0).r, 1e-4);
        let focus = frame.reflections.x;
        if (abs(behind - focus) / behind < abs(in.depth_and_off.x - focus) / max(in.depth_and_off.x, 1e-4)) {
            discard;
        }
    }
}
