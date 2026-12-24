//! Native checks: three's tessellation counts, Euler orders, `lookAt`, and a
//! hand-written scene stream through the decoder.

use glam::{Mat4, Quat, Vec3, Vec4};
use ms_render3d::geometry::{self, Segments};
use ms_render3d::renderer;
use ms_render3d::scene::{self, DrawKind, GeometryDesc, LightKind, MaterialKind, PostDesc};

#[test]
fn primitive_counts_match_three() {
    let b = geometry::box_geometry(1.0, 1.0, 1.0, 1.0, 1.0, 1.0);
    assert_eq!((b.vertex_count(), b.element_count(), b.groups.len()), (24, 36, 6));
    // SphereGeometry(1, 32, 16): (32+1)*(16+1) vertices, poles single triangles.
    let s = geometry::sphere(1.0, 32.0, 16.0, 0.0, std::f32::consts::TAU, 0.0, std::f32::consts::PI);
    assert_eq!(s.vertex_count(), 33 * 17);
    assert_eq!(s.element_count(), (32 * 16 * 2 - 2 * 32) * 3);
    let c = geometry::cylinder(1.0, 1.0, 1.0, 32.0, 1.0, false, 0.0, std::f32::consts::TAU);
    assert_eq!((c.vertex_count(), c.groups.len()), (33 * 2 + 2 * (32 + 33), 3));
    let t = geometry::torus(1.0, 0.4, 16.0, 48.0, std::f32::consts::TAU, 0.0, std::f32::consts::TAU);
    assert_eq!((t.vertex_count(), t.element_count()), (17 * 49, 16 * 48 * 6));
    assert_eq!(Segments::Scalar(2.7).of(&[1.0, 1.0]), vec![2.0, 2.0]);
    assert_eq!(Segments::Tuple([4.0, f32::NAN, f32::NAN]).of(&[32.0, 16.0]), vec![4.0, 16.0]);
}

#[test]
fn euler_orders_compose_like_three() {
    let (x, y, z) = (0.3, -0.7, 1.1);
    let (qx, qy, qz) = (Quat::from_rotation_x(x), Quat::from_rotation_y(y), Quat::from_rotation_z(z));
    assert!(scene::euler_quat(x, y, z, 0).abs_diff_eq(qx * qy * qz, 1e-6));
    assert!(scene::euler_quat(x, y, z, 1).abs_diff_eq(qy * qx * qz, 1e-6));
    assert!(scene::euler_quat(x, y, z, 3).abs_diff_eq(qz * qy * qx, 1e-6));
}

#[test]
fn look_rotation_points_z_from_target() {
    let q = scene::look_rotation(Vec3::new(0.0, 0.0, 5.0), Vec3::ZERO, Vec3::Y);
    assert!((q * Vec3::Z).abs_diff_eq(Vec3::Z, 1e-6));
    let q = scene::look_rotation(Vec3::new(3.0, 0.0, 0.0), Vec3::ZERO, Vec3::Y);
    assert!((q * Vec3::Z).abs_diff_eq(Vec3::X, 1e-6));
}

struct W(Vec<u32>);
impl W {
    fn u(&mut self, v: u32) -> &mut Self { self.0.push(v); self }
    fn f(&mut self, v: f32) -> &mut Self { self.0.push(v.to_bits()); self }
    fn color(&mut self, c: Option<[f32; 4]>) -> &mut Self {
        match c {
            Some(c) => { self.u(1); c.iter().for_each(|v| { self.f(*v); }); }
            None => { self.u(0); (0..4).for_each(|_| { self.f(0.0); }); }
        }
        self
    }
    /// v9: nothing around the scene, and neither air nor effects.
    fn bare(&mut self) -> &mut Self { self.u(0).f(f32::NAN).u(0).u(0).u(0) }
    fn material(&mut self, ty: u32, color: [f32; 4]) -> &mut Self {
        self.material_with(ty, color, 0, [f32::NAN; 2])
    }
    fn material_with(&mut self, ty: u32, color: [f32; 4], flags: u32, offset: [f32; 2]) -> &mut Self {
        self.material_mirror(ty, color, flags, offset, [f32::NAN; 2])
    }
    fn material_mirror(&mut self, ty: u32, color: [f32; 4], flags: u32, offset: [f32; 2], mirror: [f32; 2]) -> &mut Self {
        // v6: no layers
        self.material_core(ty, color, flags, offset, mirror).u(0)
    }
    fn material_core(&mut self, ty: u32, color: [f32; 4], flags: u32, offset: [f32; 2], mirror: [f32; 2]) -> &mut Self {
        self.u(ty).color(Some(color)).f(f32::NAN).f(0.4).f(f32::NAN).color(None).f(f32::NAN).f(f32::NAN)
            .u(flags).u(0).u(0).f(f32::NAN).f(f32::NAN).color(None).f(f32::NAN)
            .u(0).u(0).f(1.0).f(0.0).f(0.0).f(0.0).f(1.0).f(0.0).u(0)
            // v2: clearcoat, roughness, transmission, thickness, ior, attenuation distance + colour,
            // dash, gap, scale, gradient map slot
            .f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).color(None)
            .f(f32::NAN).f(f32::NAN).f(f32::NAN)
            .u(0).u(0).f(1.0).f(0.0).f(0.0).f(0.0).f(1.0).f(0.0).u(0)
            // v4: polygonOffset factor, units
            .f(offset[0]).f(offset[1])
            // v5: no other maps
            .u(0)
            // v7: mirror strength, fade
            .f(mirror[0]).f(mirror[1])
    }
}

#[test]
fn decodes_a_scene_stream() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    // tone aces, exposure, shadows on/medium, no fog
    w.u(4).f(f32::NAN).u(1).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    // one environment, not a background: a studio at 0.5 with a white floor and one panel; neither air nor effects
    w.u(0).f(f32::NAN).u(1).u(0).f(0.5).f(f32::NAN).f(0.0).f(0.0).f(0.0).color(Some([1.0; 4])).color(None);
    w.u(1).f(0.0).f(3.0).f(1.0).f(2.0).f(1.0).f(f32::NAN).color(Some([1.0, 0.0, 0.0, 1.0])).f(12.0);
    w.u(0).u(0);
    w.u(4); // ops
    // push: position (0, 2, 0), hidden=false
    w.u(1).u(1).f(0.0).f(2.0).f(0.0);
    // directional light with shadow at (3, 4, 0)
    w.u(3).u(2).color(None).f(2.0).color(None).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN)
        .u(0).f(0.0).f(0.0).f(0.0).u(1).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).u(1).f(3.0).f(4.0).f(0.0);
    // mesh: box 2x1x1, unset segments, standard translucent red, at x=1
    w.u(5).u(0).f(2.0).f(f32::NAN).f(f32::NAN).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    w.u(1).material(1, [1.0, 0.0, 0.0, 0.5]);
    w.u(1).f(1.0).f(0.0).f(0.0);
    w.u(2);
    w.u(0).u(0); // no geometry defs, no GPU programs
    let s = scene::decode(&w.0).expect("decodes");
    assert!(s.settings.shadows);
    let panel = scene::PanelDesc { position: Vec3::new(0.0, 3.0, 1.0), width: 2.0, height: 1.0, softness: 0.0, color: Vec3::X * 12.0 };
    let studio = scene::StudioDesc { floor: Vec3::ONE, backdrop: Vec3::ZERO, panels: vec![panel] };
    assert_eq!(s.settings.environments, [scene::EnvDesc { source: scene::EnvSource::Studio(studio), intensity: 0.5, weight: 1.0, rotation: glam::Mat3::IDENTITY }]);
    assert_eq!(s.lights.len(), 1);
    let l = &s.lights[0];
    assert_eq!(l.kind, LightKind::Directional);
    assert!(l.position.abs_diff_eq(Vec3::new(3.0, 6.0, 0.0), 1e-6));
    assert!(l.shadow.is_some());
    assert_eq!(s.draws.len(), 1);
    let d = &s.draws[0];
    assert_eq!(d.kind, DrawKind::Mesh);
    assert!(d.world.w_axis.truncate().abs_diff_eq(Vec3::new(1.0, 2.0, 0.0), 1e-6));
    let m = &d.materials[0];
    assert_eq!(m.kind, MaterialKind::Standard);
    assert!(m.transparent && !m.depth_write && (m.opacity - 0.5).abs() < 1e-6);
    assert!((m.roughness - 0.4).abs() < 1e-6);
}

#[test]
fn geometry_defs_and_refs() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    // a mesh drawing def 7, and a hidden one drawing def 9 (still kept)
    w.u(5).u(16).u(7).u(1).material(0, [1.0; 4]).u(0);
    w.u(5).u(16).u(9).u(1).material(0, [1.0; 4]).u(32);
    // def 7 is new this frame: a sphere of radius 2
    w.u(1).u(7).u(1).f(2.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.draws.len(), 1);
    assert_eq!(s.draws[0].geometry, GeometryDesc::Ref(7));
    assert_eq!(s.geometry_refs, vec![7, 9]);
    assert_eq!(s.geometry_defs.len(), 1);
    assert!(matches!(s.geometry_defs[0], (7, GeometryDesc::Sphere { radius, .. }) if radius == 2.0));
}

#[test]
fn decodes_polygon_offset() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    w.u(5).u(0).f(1.0).f(1.0).f(1.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    w.u(1).material_with(0, [1.0; 4], 2048, [1.0, 2.0]).u(0);
    w.u(5).u(0).f(1.0).f(1.0).f(1.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    w.u(1).material_with(0, [1.0; 4], 0, [1.0, 2.0]).u(0);
    w.u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.draws[0].materials[0].polygon_offset, Some((1.0, 2.0)));
    assert_eq!(s.draws[1].materials[0].polygon_offset, None);
}

#[test]
fn decodes_a_mirror_on_lit_materials_only() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(3);
    for ty in [1, 2, 0] {
        w.u(5).u(2).f(4.0).f(4.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
        w.u(1).material_mirror(ty, [1.0; 4], 0, [f32::NAN; 2], [0.6, 2.5]).u(0);
    }
    w.u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let mirror = |i: usize| (s.draws[i].materials[0].mirror, s.draws[i].materials[0].mirror_fade);
    assert_eq!((mirror(0), mirror(1), mirror(2).0), ((0.6, 2.5), (0.6, 2.5), 0.0));
}

#[test]
fn finds_the_plane_a_flat_mesh_lies_in() {
    let eye = Vec3::new(0.0, 5.0, 5.0);
    // A plane geometry (XY, normal +Z) laid flat: the floor y = 0, facing up toward the eye.
    let floor = Mat4::from_rotation_x(-std::f32::consts::FRAC_PI_2);
    let p = renderer::flat_plane(floor, Some((Vec3::new(-2.0, -2.0, 0.0), Vec3::new(2.0, 2.0, 0.0))), eye).expect("flat");
    assert!(Vec4::from_array(p).abs_diff_eq(Vec4::new(0.0, 1.0, 0.0, 0.0), 1e-5));
    // A thin box: its top face, raised with it.
    let slab = Mat4::from_translation(Vec3::new(0.0, -1.0, 0.0));
    let p = renderer::flat_plane(slab, Some((Vec3::new(-3.0, -0.05, -3.0), Vec3::new(3.0, 0.05, 3.0))), eye).expect("flat");
    assert!(Vec4::from_array(p).abs_diff_eq(Vec4::new(0.0, 1.0, 0.0, -0.95), 1e-5));
    // Seen from below, the bottom face.
    let p = renderer::flat_plane(slab, Some((Vec3::new(-3.0, -0.05, -3.0), Vec3::new(3.0, 0.05, 3.0))), Vec3::new(0.0, -5.0, 0.0)).expect("flat");
    assert!(Vec4::from_array(p).abs_diff_eq(Vec4::new(0.0, -1.0, 0.0, 1.05), 1e-5));
    // A cube is no mirror.
    assert!(renderer::flat_plane(Mat4::IDENTITY, Some((Vec3::splat(-1.0), Vec3::splat(1.0))), eye).is_none());
}

#[test]
fn decodes_material_layers() {
    let no_map = |w: &mut W| { w.u(0).u(0).f(1.0).f(0.0).f(0.0).f(0.0).f(1.0).f(0.0).u(0); };
    let layers = |w: &mut W, ty: u32| {
        w.u(1).material_core(ty, [1.0; 4], 0, [f32::NAN; 2], [f32::NAN; 2]).u(1);
        // sheen colour (white, gamma-encoded), weight, roughness
        w.color(Some([1.0; 4])).f(0.5).f(0.3);
        // anisotropy 0.8 at 90 degrees, no map
        w.f(0.8).f(90.0);
        no_map(w);
        // iridescence 1, ior, thickness range unset, no map
        w.f(1.0).f(1.6).f(f32::NAN).f(f32::NAN);
        no_map(w);
        // displacement map slot, scale, bias
        no_map(w);
        w.f(0.2).f(f32::NAN);
        // sources: map triplanar, roughness uv, normal noise, displacement noise
        w.u(1).f(0.0).f(0.0).f(0.0).f(0.0);
        w.u(0).f(0.0).f(0.0).f(0.0).f(0.0);
        w.u(2).f(3.0).f(4.0).f(0.0).f(1.0);
        w.u(2).f(2.0).f(1.0).f(0.5).f(3.0);
        w.f(f32::NAN).color(None).color(Some([1.0, 0.0, 0.0, 1.0]));
        w.u(0);
    };
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    for ty in [2, 1] {
        w.u(5).u(0).f(1.0).f(1.0).f(1.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
        layers(&mut w, ty);
    }
    w.u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let physical = &s.draws[0].materials[0].layers;
    assert!(physical.sheen.abs_diff_eq(Vec3::splat(0.5), 1e-6));
    assert_eq!(physical.sheen_roughness, 0.3);
    assert_eq!(physical.anisotropy, 0.8);
    assert!((physical.anisotropy_rotation - std::f32::consts::FRAC_PI_2).abs() < 1e-6);
    assert_eq!((physical.iridescence, physical.iridescence_ior, physical.iridescence_thickness), (1.0, 1.6, [100.0, 400.0]));
    assert_eq!(physical.displacement, [0.2, 0.0]);
    assert_eq!(physical.sources[0], scene::Source::Triplanar);
    assert_eq!(physical.sources[1], scene::Source::Uv);
    assert_eq!(physical.sources[2], scene::Source::Noise([3.0, 4.0, 0.0, 1.0]));
    assert_eq!(physical.triplanar_sharpness, 4.0);
    assert!(physical.noise_colors[0].abs_diff_eq(Vec4::new(0.0, 0.0, 0.0, 1.0), 1e-6));
    assert!(physical.noise_colors[1].abs_diff_eq(Vec4::new(1.0, 0.0, 0.0, 1.0), 1e-6));
    // Sheen, anisotropy and iridescence are physical's; a standard material keeps the sources and displacement.
    let standard = &s.draws[1].materials[0].layers;
    assert_eq!((standard.sheen, standard.anisotropy, standard.iridescence), (Vec3::ZERO, 0.0, 0.0));
    assert_eq!(standard.sources[3], scene::Source::Noise([2.0, 1.0, 0.5, 3.0]));
}

#[test]
fn decodes_a_panorama_and_the_built_in_post_passes() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    // panorama 7 at 1.5, background, blur 0.25, turned 90 degrees about y
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).u(1).f(0.25);
    w.u(1).u(1).f(1.5).f(f32::NAN).f(0.0).f(90.0).f(0.0).u(7);
    // its sun, along +X of the picture
    w.u(1).f(1.0).f(0.0).f(0.0).f(2.0).f(1.0).f(0.0);
    w.u(0);
    w.u(4);
    w.u(2).f(0.8).f(f32::NAN);
    w.u(3).f(f32::NAN).f(0.1).f(f32::NAN);
    w.u(4).color(Some([1.0, 0.0, 0.0, 0.5])).f(3.0);
    w.u(5).f(f32::NAN).f(6.0).f(f32::NAN);
    w.u(0).u(0).u(0);
    let scene::Scene { settings: s, lights, .. } = scene::decode(&w.0).expect("decodes");
    let env = &s.environments[0];
    assert_eq!((&env.source, env.intensity, env.weight), (&scene::EnvSource::Image(7), 1.5, 1.0));
    assert!(s.env_background && s.env_blur == 0.25);
    assert!((env.rotation * Vec3::X).abs_diff_eq(-Vec3::Z, 1e-6));
    // The sun turns and brightens with its sky, and casts a shadow.
    assert!(lights[0].distant && lights[0].shadow.is_some() && lights[0].kind == LightKind::Directional);
    assert!(lights[0].position.abs_diff_eq(-Vec3::Z, 1e-6) && lights[0].color.abs_diff_eq(Vec3::new(3.0, 1.5, 0.0), 1e-6));
    assert_eq!(s.post[0], PostDesc::Ssao { radius: 0.8, intensity: 1.0 });
    assert!(matches!(s.post[1], PostDesc::Dof { focus, aperture, max_blur } if focus.is_nan() && aperture == 0.1 && max_blur == 0.02));
    assert_eq!(s.post[2], PostDesc::Outline { color: Vec4::new(1.0, 0.0, 0.0, 0.5), thickness: 3.0 });
    assert!(matches!(s.post[3], PostDesc::Ssr { strength, reach, thickness } if strength == 1.0 && reach == 6.0 && thickness.is_nan()));
}

#[test]
fn decodes_a_models_parts() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    // a model 2 up, of a skinned and morphed triangle and two copies of a sphere
    w.u(10).u(1).f(0.0).f(2.0).f(0.0).u(2);
    let place = |w: &mut W, x: f32| Mat4::from_translation(Vec3::new(x, 0.0, 0.0)).to_cols_array().iter().for_each(|v| { w.f(*v); });
    w.u(0).u(9).u(32 | 64).u(3).u(0);
    (0..9).for_each(|k| { w.f(k as f32); });
    (0..3).for_each(|_| { w.u(1 << 16).u(0).f(0.25).f(0.75).f(0.0).f(0.0); });
    // (joints come first, then weights)
    let at = w.0.len() - 18;
    let (joints, weights): (Vec<u32>, Vec<u32>) = (
        w.0[at..].chunks(6).flat_map(|c| c[..2].to_vec()).collect(),
        w.0[at..].chunks(6).flat_map(|c| c[2..].to_vec()).collect(),
    );
    w.0.truncate(at);
    w.0.extend(joints);
    w.0.extend(weights);
    w.u(1).u(1);
    (0..9).for_each(|_| { w.f(0.5); });
    w.material(1, [1.0; 4]).u(1);
    place(&mut w, 0.0);
    w.u(7).u(2);
    (0..24).for_each(|k| { w.f(k as f32); });
    w.u(1).f(0.5);
    (0..6).for_each(|k| { w.f(k as f32); });
    w.u(0).u(1).f(2.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    w.material(1, [1.0; 4]).u(2);
    place(&mut w, 1.0);
    place(&mut w, 3.0);
    w.u(0);
    // a hidden model is read past
    w.u(10).u(32).u(0);
    w.u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.draws.len(), 2);
    let pose = s.draws[0].deform.as_ref().unwrap();
    assert_eq!((pose.joints.len(), pose.weights.as_slice()), (24, [0.5].as_slice()));
    assert_eq!(pose.bounds, Some((Vec3::new(0.0, 1.0, 2.0), Vec3::new(3.0, 4.0, 5.0))));
    let GeometryDesc::Buffer(b) = &s.draws[0].geometry else { panic!("a buffer") };
    assert_eq!((b.joints.len(), b.weights.len(), b.morphs.len()), (6, 12, 1));
    assert!(s.draws[0].world.w_axis.truncate().abs_diff_eq(Vec3::new(0.0, 2.0, 0.0), 1e-6));
    assert!(s.draws[1].deform.is_none());
    assert_eq!(s.draws[1].instances.len(), 2);
    assert_eq!((s.draws[0].model, s.draws[1].model), (Some(0), Some(0)));
}

#[test]
fn decodes_a_material_stack() {
    let header = |w: &mut W| {
        w.u(scene::MAGIC).u(scene::VERSION);
        w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    };
    let mesh = |w: &mut W| {
        w.u(5).u(0).f(1.0).f(1.0).f(1.0).u(0).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    };
    // Bottom first: dirt (bottom, noise, a colour and roughness), then wear (rim, a picture, metal).
    let stack = |w: &mut W, layers: u32| {
        w.u(layers);
        for i in 0..layers {
            if i % 2 == 0 {
                w.u(3 | (1 << 4)).f(0.8).f(f32::NAN).f(3.0).f(f32::NAN);
                w.u(0).u(0).f(1.0).f(0.0).f(0.0).f(0.0).f(1.0).f(0.0).u(0);
                w.color(Some([1.0, 1.0, 1.0, 1.0])).f(0.5).f(0.6).f(0.0);
            } else {
                w.u(1 | (2 << 4)).f(f32::NAN).f(0.7).f(2.0).f(0.0);
                w.u(1).u(9).f(2.0).f(0.0).f(0.0).f(0.0).f(2.0).f(0.0).u(1 | (1 << 2) | 16);
                w.color(None).f(0.0).f(0.0).f(1.0);
            }
        }
    };
    let mut w = W(Vec::new());
    header(&mut w);
    w.u(3);
    // A standard and a basic material with a stack (the basic one drops it), and a standard one without.
    for ty in [1, 0] {
        mesh(&mut w);
        w.u(1).material_core(ty, [1.0; 4], 4096, [f32::NAN; 2], [f32::NAN; 2]).u(0);
        stack(&mut w, 2);
        w.u(0);
    }
    mesh(&mut w);
    w.u(1).material(1, [1.0; 4]).u(0);
    w.u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let layers = &s.draws[0].materials[0].stack;
    assert_eq!(layers.len(), 2);
    let dirt = &layers[0];
    assert_eq!((dirt.place, dirt.pattern), (scene::LayerWhere::Bottom, scene::LayerPattern::Noise));
    assert_eq!((dirt.strength, dirt.spread, dirt.scale, dirt.seed), (0.8, 0.5, 3.0, 0.0));
    assert_eq!((dirt.color, dirt.roughness, dirt.metal), (Some((Vec3::ONE, 0.5)), 0.6, 0.0));
    assert_eq!(dirt.picture, None);
    let wear = &layers[1];
    assert_eq!((wear.place, wear.pattern, wear.strength, wear.spread, wear.scale), (scene::LayerWhere::Rim, scene::LayerPattern::Picture, 1.0, 0.7, 2.0));
    let picture = wear.picture.as_ref().expect("a picture");
    assert_eq!((picture.texture, picture.wrap_s, picture.wrap_t, picture.flip_y), (9, 1, 1, true));
    assert_eq!((wear.color, wear.metal), (None, 1.0));
    assert!(s.draws[1].materials[0].stack.is_empty());
    assert!(s.draws[2].materials[0].stack.is_empty());

    // Past eight layers the stream is refused.
    let mut w = W(Vec::new());
    header(&mut w);
    w.u(1);
    mesh(&mut w);
    w.u(1).material_core(1, [1.0; 4], 4096, [f32::NAN; 2], [f32::NAN; 2]).u(0);
    stack(&mut w, 9);
    w.u(0);
    w.u(0).u(0);
    assert!(scene::decode(&w.0).is_err_and(|e| e.contains("at most 8")));
}

#[test]
fn rejects_other_stream_versions() {
    assert!(scene::decode(&[scene::MAGIC, scene::VERSION - 1]).is_err());
}

/// A plate 0.002 above a face, 21.5 units away, behind the derived near plane
/// (reach / 1000): standard Z cannot tell them apart; reversed Z can, by far
/// more steps with the infinite far plane used when `far` is derived.
#[test]
fn reversed_depth_separates_thin_gaps() {
    let (near, far, d) = (0.0215, 215.0, 21.5);
    let depth = |proj: Mat4, d: f32| {
        let c = proj * Vec4::new(0.0, 0.0, -d, 1.0);
        c.z / c.w
    };
    let steps = |p: Mat4| (depth(p, d).to_bits() as i64 - depth(p, d + 0.002).to_bits() as i64).abs();

    let reversed = renderer::perspective_reversed(0.6, 1.5, near, far);
    assert!((depth(reversed, near) - 1.0).abs() < 1e-5 && depth(reversed, far).abs() < 1e-6);
    assert!(steps(reversed) > 50, "reversed: {} steps", steps(reversed));
    let infinite = renderer::perspective_reversed(0.6, 1.5, near, f32::INFINITY);
    assert!((depth(infinite, near) - 1.0).abs() < 1e-5);
    assert!(steps(infinite) > 500, "infinite: {} steps", steps(infinite));
    let standard = Mat4::perspective_rh(0.6, 1.5, near, far);
    assert!(steps(standard) < 4, "standard: {} steps", steps(standard));

    let ortho = renderer::orthographic_reversed(-1.0, 1.0, -1.0, 1.0, near, far);
    assert!((depth(ortho, near) - 1.0).abs() < 1e-6 && depth(ortho, far).abs() < 1e-6);
}

#[test]
fn ported_generators_match_three_counts() {
    // CapsuleGeometry(0.5, 1, 8, 16): (2·8 + 1 + 1) rows of 17.
    let c = geometry::capsule(0.5, 1.0, 8.0, 16.0);
    assert_eq!((c.vertex_count(), c.element_count()), (18 * 17, 17 * 16 * 6));
    // Non-indexed polyhedra: faces · 4^detail triangles.
    assert_eq!(geometry::polyhedron(2, 1.0, 0.0).vertex_count(), 20 * 3);
    assert_eq!(geometry::polyhedron(0, 1.0, 1.0).vertex_count(), 4 * 4 * 3);
    assert_eq!(geometry::polyhedron(3, 1.0, 0.0).vertex_count(), 36 * 3);
    let ico = geometry::polyhedron(2, 2.0, 1.0);
    assert!(ico.positions.iter().all(|p| (glam::Vec3::from(*p).length() - 2.0).abs() < 1e-5));
    // LatheGeometry(3 points, 12): 13 columns of 3.
    let l = geometry::lathe(&[[0.5, 0.0], [1.0, 1.0], [0.5, 2.0]], 12.0, 0.0, std::f32::consts::TAU);
    assert_eq!((l.vertex_count(), l.element_count()), (39, 12 * 2 * 6));
    // TubeGeometry(curve, 64, r, 8): 65 rings of 9; the ring centres follow the curve.
    let t = geometry::tube(&[[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [2.0, 0.0, 0.0]], false, 64.0, 0.25, 8.0);
    assert_eq!((t.vertex_count(), t.element_count()), (65 * 9, 64 * 8 * 6));
    let ring0: glam::Vec3 = t.positions[..8].iter().map(|p| glam::Vec3::from(*p)).sum::<glam::Vec3>() / 8.0;
    assert!(ring0.length() < 1e-3);
    // EdgesGeometry(box): 12 edges; WireframeGeometry(box): 18 unique edges.
    let b = geometry::box_geometry(1.0, 1.0, 1.0, 1.0, 1.0, 1.0);
    assert_eq!(geometry::edges(&b, 1.0).vertex_count(), 24);
    assert_eq!(geometry::wireframe(&b).vertex_count(), 36);
}
