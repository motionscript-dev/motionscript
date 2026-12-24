// ─── Depth and normals ──────────────────────────────────────────────────────

struct Prepass {
    // in view space, 0 to 1
    @location(0) normal: vec4<f32>,
    // along the view axis
    @location(1) distance: vec4<f32>,
};

// What the opaque scene is, before it is lit.
@fragment
fn fs_prepass(in: VsOut, @builtin(front_facing) front: bool) -> Prepass {
    var diffuse = base_color(in);
    var facing = geometry_normal(in, front);
    if (CUTS && diffuse.a < draw.pbr.z) {
        discard;
    }
    facing = (frame.view * vec4<f32>(facing, 0.0)).xyz;
    return Prepass(vec4<f32>(facing * 0.5 + 0.5, 1.0), vec4<f32>(in.fog_depth, 0.0, 0.0, 1.0));
}
