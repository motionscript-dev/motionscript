// @maps
// ─── Sheen, brushing and film ────────────────────────────────────────────────
// Three's sheen, anisotropy and iridescence (the dev branch after r185: sheen's energy compensation, iridescence split
// by metalness), each behind a G_* bit.

// A noise bump's height, in mesh units per unit of normalScale and per feature.
const NOISE_BUMP: f32 = 0.25;

// How high a metre of the mesh's own space stands on it in the scene, by its own scale and those of the groups it is in.
fn rise(in: VsOut) -> f32 {
    return 1.0 / max(length(normalize(in.local_normal) * draw.unit.xyz / max(in.model_scale, vec3<f32>(1e-9))), 1e-9);
}

var<private> g_geometry_n: vec3<f32>;
var<private> g_sheen_light: vec3<f32>;
var<private> g_sheen_ambient: vec3<f32>;
var<private> g_brushed: f32;
var<private> g_alpha_t: f32;
var<private> g_brushed_t: vec3<f32>;
var<private> g_brushed_b: vec3<f32>;
var<private> g_film: f32;
var<private> g_film_fresnel: vec3<f32>;
var<private> g_film_f0_dielectric: vec3<f32>;
var<private> g_film_f0_metal: vec3<f32>;

fn feat(bit: u32) -> bool {
    return (draw.feat.x & bit) != 0u;
}

fn max3(c: vec3<f32>) -> f32 {
    return max(c.r, max(c.g, c.b));
}


// ─── Sheen (Charlie distribution, Neubelt visibility) ───────────────────────

fn d_charlie(roughness: f32, dot_nh: f32) -> f32 {
    let alpha = pow2(roughness);
    let inv_alpha = 1.0 / alpha;
    let cos2h = dot_nh * dot_nh;
    let sin2h = max(1.0 - cos2h, 0.0078125);
    return (2.0 + inv_alpha) * pow(sin2h, inv_alpha * 0.5) / (2.0 * PI);
}

fn v_neubelt(dot_nv: f32, dot_nl: f32) -> f32 {
    return saturate(1.0 / (4.0 * (dot_nl + dot_nv - dot_nl * dot_nv)));
}

// Adds what a sheen sends back of a light, and says what that leaves for the layers under it.
fn under_sheen_light(irr: vec3<f32>, l: vec3<f32>, v: vec3<f32>, n: vec3<f32>) -> f32 {
    let roughness = made.sheen.w;
    g_sheen_light = g_sheen_light + irr * brdf_sheen(l, v, n, made.sheen.rgb, roughness);
    return 1.0 - max3(made.sheen.rgb) * max(ibl_sheen(n, v, roughness), ibl_sheen(n, l, roughness));
}

fn brdf_sheen(l: vec3<f32>, v: vec3<f32>, n: vec3<f32>, color: vec3<f32>, roughness: f32) -> vec3<f32> {
    let h = normalize(l + v);
    let dot_nl = saturate(dot(n, l));
    let dot_nv = saturate(dot(n, v));
    let dot_nh = saturate(dot(n, h));
    return color * (d_charlie(roughness, dot_nh) * v_neubelt(dot_nv, dot_nl));
}

// The Charlie sheen's directional albedo, a curve fit (Estevez and Kulla 2017).
fn ibl_sheen(n: vec3<f32>, v: vec3<f32>, roughness: f32) -> f32 {
    let dot_nv = saturate(dot(n, v));
    let r2 = roughness * roughness;
    let r_inv = 1.0 / (roughness + 0.1);
    let a = -1.9362 + 1.0678 * roughness + 0.4573 * r2 - 0.8469 * r_inv;
    let b = -0.6014 + 0.5538 * roughness - 0.4670 * r2 - 0.1255 * r_inv;
    return saturate(exp(a * dot_nv + b));
}

// ─── Brushed (Filament's anisotropic GGX) ────────────────────────────────

fn v_ggx_smith_correlated_anisotropic(alpha_t: f32, alpha_b: f32, dot_tv: f32, dot_bv: f32, dot_tl: f32, dot_bl: f32, dot_nv: f32, dot_nl: f32) -> f32 {
    let gv = dot_nl * length(vec3<f32>(alpha_t * dot_tv, alpha_b * dot_bv, dot_nv));
    let gl = dot_nv * length(vec3<f32>(alpha_t * dot_tl, alpha_b * dot_bl, dot_nl));
    return 0.5 / max(gv + gl, EPSILON);
}

fn d_ggx_anisotropic(alpha_t: f32, alpha_b: f32, dot_nh: f32, dot_th: f32, dot_bh: f32) -> f32 {
    let a2 = alpha_t * alpha_b;
    let w = vec3<f32>(alpha_b * dot_th, alpha_t * dot_bh, a2 * dot_nh);
    let w2 = a2 / dot(w, w);
    return RECIPROCAL_PI * a2 * pow2(w2);
}

// What the mesh's own pictures say of how it is brushed and of its film.
fn read_finish() {
    if (feat(G_BRUSHED_MAP)) {
        let dir = draw.brushed.xy;
        let turn = mat2x2<f32>(dir.x, dir.y, -dir.y, dir.x);
        let polar = look(finish_tex, finish_sampler, S_FINISH).rgb;
        let d2 = (2.0 * polar.rg - vec2<f32>(1.0)) * vec2<f32>(1.0, draw.brushed.z);
        let dl = length(d2);
        made.brushed = turn * select(vec2<f32>(1.0, 0.0), d2 / dl, dl > 1e-5) * polar.b;
    }
    if (feat(G_FILM_MAP)) {
        made.film.z = (draw.film.w - draw.film.z) * look(finish_tex, finish_sampler, S_FINISH).a + draw.film.z;
    }
}

// The direction the highlight stretches along: the way u runs on the unperturbed normal, turned by the rotation or the
// map. The mesh says which way that is, smoothly from vertex to vertex; where it doesn't (a program made it), the uvs'
// own derivatives do (three's getTangentFrame).
fn setup_brushed(in: VsOut, seen: vec3<f32>, roughness: f32, front: bool) {
    var n = g_geometry_n;
    if (RICH) {
        // Where a layer that isn't brushed lies over it, it ends as one that never was.
        n = normalize(mix(seen, n, smoothstep(0.0, 0.2, length(made.brushed))));
    }
    let q0 = world_dx(in.world_pos);
    let q1 = -world_dy(in.world_pos);
    let st0 = uv_dx(in);
    let st1 = -uv_dy(in);
    let q1perp = cross(q1, n);
    let q0perp = cross(n, q0);
    let along = select(q1perp * st0.x + q0perp * st1.x, in.tangent.xyz, dot(in.tangent.xyz, in.tangent.xyz) > 0.0);
    let flat = along - n * dot(n, along);
    let side = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.x) > 0.9);
    var t = normalize(select(side - n * dot(n, side), flat, dot(flat, flat) > 1e-20));
    var b = cross(n, t);
    let up = select(dot(b, q1perp * st0.y + q0perp * st1.y), in.tangent.w * dot(n, in.world_normal), dot(in.tangent.xyz, in.tangent.xyz) > 0.0);
    b = b * select(1.0, -1.0, up < 0.0);
    if (has(F_DOUBLE_SIDED) && !front) {
        t = -t;
        b = -b;
    }
    var dir = made.brushed;
    var s = length(dir);
    if (s == 0.0) {
        dir = vec2<f32>(1.0, 0.0);
    } else {
        dir = dir / s;
        s = saturate(s);
    }
    g_brushed = s;
    g_alpha_t = mix(pow2(roughness), 1.0, pow2(s));
    g_brushed_t = t * dir.x + b * dir.y;
    g_brushed_b = b * dir.x - t * dir.y;
}

// The normal the environment is read through, bent across the stretch.
fn bent_normal(v: vec3<f32>, n: vec3<f32>, roughness: f32) -> vec3<f32> {
    var bent = cross(g_brushed_b, v);
    bent = normalize(cross(bent, g_brushed_b));
    return normalize(mix(bent, n, pow2(pow2(1.0 - g_brushed * (1.0 - roughness)))));
}

// ─── Film (Belcour and Barla 2017, thin film over the base) ──────────

fn fresnel0_to_ior(f0: vec3<f32>) -> vec3<f32> {
    let r = sqrt(f0);
    return (vec3<f32>(1.0) + r) / (vec3<f32>(1.0) - r);
}

fn ior_to_fresnel0_v(transmitted: vec3<f32>, incident: f32) -> vec3<f32> {
    let r = (transmitted - vec3<f32>(incident)) / (transmitted + vec3<f32>(incident));
    return r * r;
}

fn ior_to_fresnel0(transmitted: f32, incident: f32) -> f32 {
    return pow2((transmitted - incident) / (transmitted + incident));
}

fn f_schlick_f(f0: f32, f90: f32, dot_vh: f32) -> f32 {
    let fresnel = exp2((-5.55473 * dot_vh - 6.98316) * dot_vh);
    return f0 * (1.0 - fresnel) + f90 * fresnel;
}

// XYZ sensitivity curves in Fourier space, to linear sRGB.
fn eval_sensitivity(opd: f32, shift: vec3<f32>) -> vec3<f32> {
    let phase = 2.0 * PI * opd * 1.0e-9;
    let val = vec3<f32>(5.4856e-13, 4.4201e-13, 5.2481e-13);
    let pos = vec3<f32>(1.6810e+06, 1.7953e+06, 2.2084e+06);
    let var_ = vec3<f32>(4.3278e+09, 9.3046e+09, 6.6121e+09);
    var xyz = val * sqrt(2.0 * PI * var_) * cos(pos * phase + shift) * exp(-pow2(phase) * var_);
    xyz.x = xyz.x + 9.7470e-14 * sqrt(2.0 * PI * 4.5282e+09) * cos(2.2399e+06 * phase + shift.x) * exp(-4.5282e+09 * pow2(phase));
    xyz = xyz / 1.0685e-7;
    let xyz_to_rec709 = mat3x3<f32>(
        vec3<f32>(3.2404542, -0.9692660, 0.0556434),
        vec3<f32>(-1.5371385, 1.8760108, -0.2040259),
        vec3<f32>(-0.4985314, 0.0415560, 1.0572252),
    );
    return xyz_to_rec709 * xyz;
}

fn film_fresnel(outside_ior: f32, eta2: f32, cos_theta1: f32, thickness: f32, base_f0: vec3<f32>) -> vec3<f32> {
    // The film fades to the outside medium as it thins to nothing.
    let film_ior = mix(outside_ior, eta2, smoothstep(0.0, 0.03, thickness));
    let sin_theta2_sq = pow2(outside_ior / film_ior) * (1.0 - pow2(cos_theta1));
    let cos_theta2_sq = 1.0 - sin_theta2_sq;
    if (cos_theta2_sq < 0.0) {
        return vec3<f32>(1.0);
    }
    let cos_theta2 = sqrt(cos_theta2_sq);
    let r0 = ior_to_fresnel0(film_ior, outside_ior);
    let r12 = f_schlick_f(r0, 1.0, cos_theta1);
    let t121 = 1.0 - r12;
    var phi12 = 0.0;
    if (film_ior < outside_ior) {
        phi12 = PI;
    }
    let phi21 = PI - phi12;
    let base_ior = fresnel0_to_ior(clamp(base_f0, vec3<f32>(0.0), vec3<f32>(0.9999)));
    let r1 = ior_to_fresnel0_v(base_ior, film_ior);
    let r23 = f_schlick(r1, 1.0, cos_theta2);
    let phi23 = select(vec3<f32>(0.0), vec3<f32>(PI), base_ior < vec3<f32>(film_ior));
    let opd = 2.0 * film_ior * thickness * cos_theta2;
    let phi = vec3<f32>(phi21) + phi23;
    let r123 = clamp(r12 * r23, vec3<f32>(1e-5), vec3<f32>(0.9999));
    let rr123 = sqrt(r123);
    let rs = pow2(t121) * r23 / (vec3<f32>(1.0) - r123);
    var i = r12 + rs;
    var cm = rs - t121;
    for (var m = 1; m <= 2; m = m + 1) {
        cm = cm * rr123;
        let sm = 2.0 * eval_sensitivity(f32(m) * opd, f32(m) * phi);
        i = i + cm * sm;
    }
    return max(i, vec3<f32>(0.0));
}

fn schlick_to_f0(f: vec3<f32>, f90: f32, dot_vh: f32) -> vec3<f32> {
    let x = clamp(1.0 - dot_vh, 0.0, 1.0);
    let x2 = x * x;
    let x5 = clamp(x * x2 * x2, 0.0, 0.9999);
    return (f - vec3<f32>(f90) * x5) / (1.0 - x5);
}

fn setup_film(n: vec3<f32>, v: vec3<f32>, m: Material) {
    let thickness = made.film.z;
    g_film = saturate(made.film.x) * smoothstep(0.0, 10.0, thickness);
    let dot_nv = saturate(dot(n, v));
    let dielectric = film_fresnel(1.0, made.film.y, dot_nv, thickness, m.specular_color);
    let metal = film_fresnel(1.0, made.film.y, dot_nv, thickness, m.diffuse_color);
    g_film_fresnel = mix(dielectric, metal, m.metalness);
    g_film_f0_dielectric = schlick_to_f0(dielectric, 1.0, dot_nv);
    g_film_f0_metal = schlick_to_f0(metal, 1.0, dot_nv);
}
// @end
