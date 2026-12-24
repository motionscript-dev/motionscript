// ─── Rect area light (LTC_Evaluate with mInv = identity) ────────────────────
// As three without RectAreaLightUniformsLib.init(), whose LTC textures are
// empty: the specular term (Fresnel from ltc_2) is zero and the
// diffuse term needs no table, only the clipped polygon form factor.

fn ltc_edge_vector_form_factor(v1: vec3<f32>, v2: vec3<f32>) -> vec3<f32> {
    let x = dot(v1, v2);
    let y = abs(x);
    let a = 0.8543985 + (0.4965155 + 0.0145206 * y) * y;
    let b = 3.4175940 + (4.1616724 + y) * y;
    let v = a / b;
    var theta_sintheta = v;
    if (x <= 0.0) {
        theta_sintheta = 0.5 * inverseSqrt(max(1.0 - x * x, 1e-7)) - v;
    }
    return cross(v1, v2) * theta_sintheta;
}

struct AreaLight {
    diffuse: f32,
    specular: vec3<f32>,
};

// A rectangle's light at `p`, as factors of its colour: on a diffuse surface, and reflected (nothing yet).
fn area_light(light: LightU, n: vec3<f32>, v: vec3<f32>, p: vec3<f32>, m: Material) -> AreaLight {
    let c = light.position.xyz;
    let hw = light.direction.xyz;
    let hh = light.ground.xyz;
    return AreaLight(ltc_diffuse(n, v, p, c + hw - hh, c - hw - hh, c - hw + hh, c + hw + hh), vec3<f32>(0.0));
}

fn ltc_diffuse(n: vec3<f32>, v: vec3<f32>, p: vec3<f32>, r0: vec3<f32>, r1: vec3<f32>, r2: vec3<f32>, r3: vec3<f32>) -> f32 {
    let light_normal = cross(r1 - r0, r3 - r0);
    if (dot(light_normal, p - r0) < 0.0) {
        return 0.0;
    }
    var t1 = v - n * dot(v, n);
    if (dot(t1, t1) < 1e-12) {
        // Any tangent: the form factor is symmetric about N.
        t1 = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.x) > 0.9);
        t1 = t1 - n * dot(t1, n);
    }
    t1 = normalize(t1);
    let t2 = -cross(n, t1);
    let basis = transpose(mat3x3<f32>(t1, t2, n));
    let c0 = normalize(basis * (r0 - p));
    let c1 = normalize(basis * (r1 - p));
    let c2 = normalize(basis * (r2 - p));
    let c3 = normalize(basis * (r3 - p));
    let f = ltc_edge_vector_form_factor(c0, c1) + ltc_edge_vector_form_factor(c1, c2)
        + ltc_edge_vector_form_factor(c2, c3) + ltc_edge_vector_form_factor(c3, c0);
    // LTC_ClippedSphereFormFactor
    let l = length(f);
    return max((l * l + f.z) / (l + 1.0), 0.0);
}
