// What is nearest to a light: the depth-only pass of a shadow map.

struct ShadowPassU {
    view_proj: mat4x4<f32>,
};
@group(0) @binding(0) var<uniform> shadow_pass: ShadowPassU;

struct ShadowIn {
    @location(0) position: vec3<f32>,
    @location(4) m0: vec4<f32>,
    @location(5) m1: vec4<f32>,
    @location(6) m2: vec4<f32>,
    @location(7) m3: vec4<f32>,
};

@vertex
fn vs_shadow(v: ShadowIn) -> @builtin(position) vec4<f32> {
    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
    let m = shadow_pass.view_proj;
    var at = m * model * vec4<f32>(v.position, 1.0);
    // Nearer to a sun than its map begins still blocks it. A lamp's map begins nearer than anything that casts, and a corner
    // moved there would bend a triangle that reaches past the lamp.
    if (all(vec3<f32>(m[0].w, m[1].w, m[2].w) == vec3<f32>(0.0))) {
        at.z = max(at.z, 0.0);
    }
    return at;
}
