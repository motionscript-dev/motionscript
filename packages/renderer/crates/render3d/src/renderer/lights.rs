//! The scene's lights as the shaders read them, and where each shadow is cast from.

use super::*;

pub(super) struct Lighting {
    pub(super) lights: [LightU; MAX_LIGHTS],
    pub(super) count: usize,
    pub(super) shadows: [ShadowU; MAX_SHADOWS],
    /// One view-projection per shadow-map layer.
    pub(super) view_projs: Vec<Mat4>,
    pub(super) ambient: Vec3,
}

impl Lighting {
    /// `span` is the scene's widest side, which a shadow that names no extent covers, and `center` its middle.
    pub(super) fn new(scene: &Scene, sample: &crate::sample::Sample3D, span: Option<f32>, center: Vec3) -> Lighting {
        let settings = &scene.settings;
        let mut lights = [LightU::default(); MAX_LIGHTS];
        let mut shadows = [ShadowU::default(); MAX_SHADOWS];
        // One view-projection per shadow-map layer.
        let mut view_projs: Vec<Mat4> = Vec::new();
        let mut n_shadows = 0usize;
        let mut ambient = Vec3::ZERO;
        let mut n_lights = 0usize;
        let map_size = settings.shadow_map_size;
        for l in &scene.lights {
            if l.kind == LightKind::Ambient {
                ambient += l.color;
                continue;
            }
            if n_lights >= MAX_LIGHTS {
                continue;
            }
            let mut u = LightU::default();
            let to_light = (l.position - l.target).normalize_or_zero();
            let mut slot = -1.0;
            match l.kind {
                LightKind::Hemisphere => {
                    u.info[0] = 1.0;
                    u.position = v4(l.position.normalize_or_zero(), 0.0);
                    u.ground = v4(l.ground, 0.0);
                }
                LightKind::Directional => {
                    u.info[0] = 2.0;
                    u.position = v4(to_light, 0.0);
                }
                LightKind::Point | LightKind::Spot => {
                    u.info[0] = if l.kind == LightKind::Point { 3.0 } else { 4.0 };
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(to_light, 0.0);
                    u.params = [l.distance, l.decay, l.angle.cos(), (l.angle * (1.0 - l.penumbra)).cos()];
                }
                LightKind::Area => {
                    // RectAreaLight: centre and half extents (world space).
                    u.info[0] = 5.0;
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(l.half_width, 0.0);
                    u.ground = v4(l.half_height, 0.0);
                }
                _ => {}
            }
            if settings.shadows
                && let Some(sh) = l.shadow
                && matches!(l.kind, LightKind::Directional | LightKind::Spot | LightKind::Point)
                && n_shadows < MAX_SHADOWS
            {
                let extent = if sh.extent.is_nan() { span.map(|s| (s * 0.75).max(1.0)).unwrap_or(10.0) } else { sh.extent };
                let near = (extent * 0.05).max(0.05);
                let far = (extent * 8.0).max(near + 1.0);
                let sfar = if l.kind != LightKind::Directional && l.distance > 0.0 { l.distance } else { far };
                let (position, target) = if l.distant { (center + to_light * extent * 2.0, center) } else { (l.position, l.target) };
                // A sampled frame moves the light across its area instead of filtering one hard shadow.
                let lp = sample.light(position, target, sh.softness);
                let layer = view_projs.len() as f32;
                let matrix: Mat4;
                if l.kind == LightKind::Point {
                    // PointLightShadow: six 90-degree faces around the light.
                    let proj = Mat4::perspective_rh(std::f32::consts::FRAC_PI_2, 1.0, near, sfar);
                    // The shader reads the light position from the translation.
                    matrix = Mat4::from_translation(lp);
                    for (f, up) in CUBE_FACES {
                        view_projs.push(proj * Mat4::look_to_rh(lp, f, up));
                    }
                } else {
                    let sproj = if l.kind == LightKind::Directional {
                        Mat4::orthographic_rh(-extent, extent, -extent, extent, near, far)
                    } else {
                        Mat4::perspective_rh(2.0 * l.angle, 1.0, near, sfar)
                    };
                    let sworld = Mat4::from_rotation_translation(look_rotation(lp, target, Vec3::Y), lp);
                    let svp = sproj * sworld.inverse();
                    let bias_m = Mat4::from_cols(
                        Vec4::new(0.5, 0.0, 0.0, 0.0),
                        Vec4::new(0.0, -0.5, 0.0, 0.0),
                        Vec4::new(0.0, 0.0, 1.0, 0.0),
                        Vec4::new(0.5, 0.5, 0.0, 1.0),
                    );
                    matrix = bias_m * svp;
                    view_projs.push(svp);
                }
                shadows[n_shadows] = ShadowU {
                    matrix: mat(matrix),
                    params: [-(sfar - near) / (map_size as f32 * 512.0), extent * 0.01, if sample.active { 1.0 } else { 1.0 + sh.softness * 8.0 }, map_size as f32],
                    extra: [if l.kind == LightKind::Point { 1.0 } else { 0.0 }, near, sfar, layer],
                };
                slot = n_shadows as f32;
                n_shadows += 1;
            }
            u.info[1] = slot;
            u.color = v4(l.color, 0.0);
            lights[n_lights] = u;
            n_lights += 1;
        }
        Lighting { lights, count: n_lights, shadows, view_projs, ambient }
    }
}
