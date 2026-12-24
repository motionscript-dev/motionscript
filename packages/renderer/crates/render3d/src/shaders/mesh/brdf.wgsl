// ─── BRDF (lights_physical_pars_fragment) ───────────────────────────────────

fn pow2(x: f32) -> f32 { return x * x; }

fn f_schlick(f0: vec3<f32>, f90: f32, dot_vh: f32) -> vec3<f32> {
    let fresnel = exp2((-5.55473 * dot_vh - 6.98316) * dot_vh);
    return f0 * (1.0 - fresnel) + (f90 * fresnel);
}

fn v_ggx_smith_correlated(alpha: f32, dot_nl: f32, dot_nv: f32) -> f32 {
    let a2 = pow2(alpha);
    let gv = dot_nl * sqrt(a2 + (1.0 - a2) * pow2(dot_nv));
    let gl = dot_nv * sqrt(a2 + (1.0 - a2) * pow2(dot_nl));
    return 0.5 / max(gv + gl, EPSILON);
}

fn d_ggx(alpha: f32, dot_nh: f32) -> f32 {
    let a2 = pow2(alpha);
    let denom = pow2(dot_nh) * (a2 - 1.0) + 1.0;
    return RECIPROCAL_PI * a2 / pow2(denom);
}

struct Material {
    diffuse_color: vec3<f32>,
    diffuse_contribution: vec3<f32>,
    specular_color: vec3<f32>,
    specular_blended: vec3<f32>,
    roughness: f32,
    metalness: f32,
    specular_f90: f32,
};

fn dfg(roughness: f32, dot: f32) -> vec2<f32> {
    // GL samples the 16x16 LUT with (roughness, dotNV) in [0,1] over texel edges. Ours lies beside the soft boxes' tables.
    let at = clamp(vec2<f32>(roughness, dot) * 16.0, vec2<f32>(0.5), vec2<f32>(15.5)) + TABLE;
    return textureSampleLevel(dfg_tex, lin_sampler, at / TABLES, 0.0).rg;
}

fn brdf_ggx(l: vec3<f32>, v: vec3<f32>, n: vec3<f32>, m: Material) -> vec3<f32> {
    let alpha = pow2(m.roughness);
    let h = normalize(l + v);
    let dot_nl = saturate(dot(n, l));
    let dot_nv = saturate(dot(n, v));
    let dot_nh = saturate(dot(n, h));
    let dot_vh = saturate(dot(v, h));
    var f = f_schlick(m.specular_blended, m.specular_f90, dot_vh);
    var vis = v_ggx_smith_correlated(alpha, dot_nl, dot_nv);
    var d = d_ggx(alpha, dot_nh);
    // @maps
    if (LAYERED && feat(G_FILM)) {
        f = mix(f, g_film_fresnel, g_film);
    }
    if (LAYERED && feat(G_BRUSHED)) {
        let alpha_t = max(g_alpha_t, alpha);
        let t = g_brushed_t;
        let b = g_brushed_b;
        vis = v_ggx_smith_correlated_anisotropic(alpha_t, alpha, dot(t, v), dot(b, v), dot(t, l), dot(b, l), dot_nv, dot_nl);
        d = d_ggx_anisotropic(alpha_t, alpha, dot_nh, dot(t, h), dot(b, h));
    }
    // @end
    return f * (vis * d);
}

// What bounces more than once within the surface before it leaves. `dfg_v` is the table's for the view.
fn brdf_multiscatter(dot_nl: f32, dfg_v: vec2<f32>, m: Material) -> vec3<f32> {
    let dfg_l = dfg(m.roughness, dot_nl);
    let fss_v = m.specular_blended * dfg_v.x + m.specular_f90 * dfg_v.y;
    let fss_l = m.specular_blended * dfg_l.x + m.specular_f90 * dfg_l.y;
    let ems_v = 1.0 - (dfg_v.x + dfg_v.y);
    let ems_l = 1.0 - (dfg_l.x + dfg_l.y);
    let favg = m.specular_blended + (1.0 - m.specular_blended) * 0.047619;
    let fms = fss_v * fss_l * favg / (1.0 - ems_v * ems_l * favg + EPSILON);
    return fms * (ems_v * ems_l);
}

struct Scatter {
    single: vec3<f32>,
    multi: vec3<f32>,
};

fn multiscattering(n: vec3<f32>, v: vec3<f32>, spec: vec3<f32>, f90: f32, roughness: f32) -> Scatter {
    let dot_nv = saturate(dot(n, v));
    let fab = dfg(roughness, dot_nv);
    let fss_ess = spec * fab.x + f90 * fab.y;
    let ess = fab.x + fab.y;
    let ems = 1.0 - ess;
    let favg = spec + (1.0 - spec) * 0.047619;
    let fms = fss_ess * favg / (1.0 - ems * favg);
    return Scatter(fss_ess, fms * ems);
}

fn environment_brdf(n: vec3<f32>, v: vec3<f32>, spec: vec3<f32>, f90: f32, roughness: f32) -> vec3<f32> {
    let fab = dfg(roughness, saturate(dot(n, v)));
    return spec * fab.x + f90 * fab.y;
}

// A coat's highlight: F0 0.04, F90 1.
fn brdf_coat(l: vec3<f32>, v: vec3<f32>, n: vec3<f32>, roughness: f32) -> vec3<f32> {
    let alpha = pow2(roughness);
    let h = normalize(l + v);
    let dot_nl = saturate(dot(n, l));
    let dot_nv = saturate(dot(n, v));
    let dot_nh = saturate(dot(n, h));
    let dot_vh = saturate(dot(v, h));
    let f = f_schlick(vec3<f32>(0.04), 1.0, dot_vh);
    return f * (v_ggx_smith_correlated(alpha, dot_nl, dot_nv) * d_ggx(alpha, dot_nh));
}
