// ─── Depth and normals ──────────────────────────────────────────────────────

struct Prepass {
    // in view space, 0 to 1
    @location(0) normal: vec4<f32>,
    // along the view axis
    @location(1) distance: vec4<f32>,
};

struct Unlit {
    diffuse: vec4<f32>,
    facing: vec3<f32>,
};

fn unlit(in: VsOut, front: bool) -> Unlit {
    var diffuse = base_color(in);
    var facing = geometry_normal(in, front);
    if (CUTS && diffuse.a < draw.pbr.z) {
        discard;
    }
    return Unlit(diffuse, facing);
}

// What the opaque scene is, before it is lit.
@fragment
fn fs_prepass(in: VsOut, @builtin(front_facing) front: bool) -> Prepass {
    let facing = (frame.view * vec4<f32>(unlit(in, front).facing, 0.0)).xyz;
    return Prepass(vec4<f32>(facing * 0.5 + 0.5, 1.0), vec4<f32>(in.fog_depth, 0.0, 0.0, 1.0));
}

// Where a lens blur takes something for what is seen at a pixel, though it left no depth: its own depth is written, by
// the pipeline. `frame.reflections.x` is the distance in focus.
@fragment
fn fs_through(in: VsOut, @builtin(front_facing) front: bool) {
    let c = unlit(in, front).diffuse;
    var covers = select(c.a, 1.0, has(F_OPAQUE));
    if (has(F_LIGHT)) {
        covers = covers * max(c.r, max(c.g, c.b));
    }
    if (covers < 0.5) {
        discard;
    }
    if (draw.flags.x == 1u && draw.layer0.z > 0.0) {
        // Glass shows itself and what is behind it: neither may blur the other when that is the one in focus.
        let behind = max(textureLoad(depth_tex, vec2<i32>(in.clip.xy), 0).r, 1e-4);
        let focus = frame.reflections.x;
        if (abs(behind - focus) / behind < abs(in.fog_depth - focus) / max(in.fog_depth, 1e-4)) {
            discard;
        }
    }
}
