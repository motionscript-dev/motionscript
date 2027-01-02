//! Native checks: three's tessellation counts, Euler orders, `lookAt`, and a
//! hand-written scene stream through the decoder.

use glam::{Mat4, Quat, Vec3, Vec4};
use ms_model::shapes::{Shape, Turn};
use ms_render3d::geometry::{self, MeshData};
use ms_render3d::renderer;
use ms_render3d::scene::{self, DrawKind, GeometryDesc, ShapeDesc, LightKind, MaterialKind, PostDesc};

fn plain(shape: Shape) -> ShapeDesc {
    ShapeDesc { shape, place: None, part: String::new(), faces: Vec::new(), words: Vec::new() }
}

fn cuboid() -> Shape {
    Shape::Box { size: [1.0; 3], corner_radius: 0.0, segments: [1; 3] }
}

#[test]
fn a_shape_answers_to_its_faces_and_parts() {
    let names = |d: &ShapeDesc| MeshData::of_shape(d).unwrap().groups.iter().map(|g| (g.part.clone(), g.count)).collect::<Vec<_>>();
    let pipe = Shape::Cylinder { top: 1.0, bottom: 1.0, height: 1.0, segments: [32, 1], turn: Turn::FULL, capped: true };
    let count = |n: u32| n * 3;
    assert_eq!(names(&plain(pipe.clone())), [("side".into(), count(64)), ("top".into(), count(32)), ("bottom".into(), count(32))]);
    let top = ms_model::shapes::FACES.iter().position(|f| *f == "top").unwrap() as u32;
    let named = ShapeDesc { part: "can".into(), faces: vec![(top, "lid".into())], ..plain(pipe) };
    assert_eq!(names(&named), [("can".into(), count(64)), ("lid".into(), count(32)), ("can".into(), count(32))]);
}

#[test]
fn a_mirrored_shape_still_faces_out() {
    use ms_model::math::Affine;
    let place = Affine::columns([-2.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [3.0, 0.0, 0.0]);
    let m = MeshData::of_shape(&ShapeDesc { place: Some(place), ..plain(cuboid()) }).unwrap();
    assert_eq!(m.bounds().unwrap(), (Vec3::new(2.0, -0.5, -0.5), Vec3::new(4.0, 0.5, 0.5)));
    for t in m.indices.as_ref().unwrap().chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| Vec3::from(m.positions[i as usize]));
        assert!((b - a).cross(c - a).dot(Vec3::from(m.normals[t[0] as usize])) > 0.0);
    }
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
    fn ball(&mut self, r: f32) -> &mut Self { self.u(1).u(0).f(r).f(r).f(r).u(32).u(16).f(0.0).f(360.0).f(0.0).f(180.0).u(1) }
    fn cube(&mut self) -> &mut Self { self.u(0).u(0).f(1.0).f(1.0).f(1.0).f(0.0).u(1).u(1).u(1) }
    /// v14: nothing around the scene, no ground, and neither indirect light, air, effects nor motion blur.
    fn bare(&mut self) -> &mut Self { self.nothing().u(0) }
    fn nothing(&mut self) -> &mut Self { self.u(0).f(f32::NAN).u(0).u(0).u(0).u(0).u(0) }
    /// A lit (0), unlit (1) or toon (2) material with nothing but a colour and roughness.
    fn material(&mut self, ty: u32, color: [f32; 4]) -> &mut Self {
        self.common(ty, color, 0).lit(0)
    }
    fn common(&mut self, ty: u32, color: [f32; 4], flags: u32) -> &mut Self {
        self.u(ty).u(flags).color(Some(color)).f(f32::NAN).u(0).f(f32::NAN)
    }
    /// Strength, roughness, metalness, emission and its strength, environment, ior, which groups follow.
    fn lit(&mut self, groups: u32) -> &mut Self {
        self.f(1.0).f(0.4).f(0.0).color(None).f(1.0).f(1.0).f(1.5).u(groups)
    }
}

#[test]
fn decodes_a_scene_stream() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    // tone aces, exposure, shadows on/medium, no fog
    w.u(4).f(f32::NAN).u(1).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN);
    // one environment, not a background: a studio at 0.5 with a white floor and one panel; neither air nor effects
    w.u(0).f(f32::NAN).u(1).u(0).f(0.5).f(f32::NAN).f(0.0).f(0.0).f(0.0).f(f32::NAN).color(Some([1.0; 4])).color(None);
    w.u(1).f(0.0).f(3.0).f(1.0).f(2.0).f(1.0).f(f32::NAN).color(Some([1.0, 0.0, 0.0, 1.0])).f(12.0);
    w.u(1).f(f32::NAN).u(0).u(0).u(0).u(0); // a ground under all there is, no indirect light nor motion blur
    w.u(5); // ops
    // push: position (0, 2, 0), hidden=false
    w.u(1).u(1).f(0.0).f(2.0).f(0.0);
    // a sun from (3, 4, 0), 2 strong, casting; a lamp a metre up; neither written
    w.u(3).u(2).f(2.0).f(2.0).f(2.0).f(0.0).f(0.0).f(0.0).f(3.0).f(4.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).u(1).f(2.0).f(0.0).f(0.0).u(0).u(0);
    w.u(3).u(3).f(1.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(1.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).f(0.0).u(0).f(0.1).f(0.0).f(0.0).u(0).u(0);
    // mesh: box 2x1x1, plain, one part, lit translucent red, at x=1
    w.u(5).u(0).u(0).f(2.0).f(1.0).f(1.0).f(0.0).u(1).u(1).u(1);
    w.material(0, [1.0, 0.0, 0.0, 0.5]).u(0);
    w.u(1).f(1.0).f(0.0).f(0.0);
    w.u(2);
    w.u(0); // no geometry defs
    w.u(1).u(0).u(2).u(4).u(3); // the first light is for what ops 3 and 4 draw
    w.u(0); // no outline for some of them
    w.u(0); // no GPU programs
    w.u(1).u(3).u(2).u(7).u(9); // a surface they'd ask about, of two words
    w.u(2).u(6).u(8); // textures to let go of
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.dropped_textures, [6, 8]);
    assert_eq!(s.surfaces, [(3, vec![7, 9])]);
    assert!(s.settings.shadows);
    let panel = scene::PanelDesc { position: Vec3::new(0.0, 3.0, 1.0), width: 2.0, height: 1.0, softness: 0.0, color: Vec3::X * 12.0 };
    let studio = scene::StudioDesc { floor: Vec3::ONE, backdrop: Vec3::ZERO, panels: vec![panel] };
    assert_eq!(s.settings.environments, [scene::EnvDesc { source: scene::EnvSource::Studio(studio), intensity: 0.5, weight: 1.0, rotation: glam::Mat3::IDENTITY, shadow: 1.0 }]);
    assert!(s.settings.ground.is_some_and(f32::is_nan));
    let [sun, lamp] = &s.lights[..] else { panic!("{} lights", s.lights.len()) };
    assert_eq!((sun.kind, lamp.kind), (LightKind::Directional, LightKind::Point));
    assert!(sun.position.abs_diff_eq(Vec3::new(0.6, 0.8, 0.0), 1e-6) && lamp.position.abs_diff_eq(Vec3::new(0.0, 3.0, 0.0), 1e-6));
    assert!((sun.color / std::f32::consts::PI).abs_diff_eq(Vec3::splat(2.0), 1e-5) && (lamp.color / std::f32::consts::PI).abs_diff_eq(Vec3::X, 1e-5));
    assert_eq!((sun.shadow, sun.size, lamp.shadow), (scene::Casts::Asked, 2.0, scene::Casts::No));
    assert_eq!([2, 3, 4].map(|op| (sun.lights(op), lamp.lights(op))), [(false, true), (true, true), (true, true)]);
    assert_eq!(s.draws.len(), 1);
    let d = &s.draws[0];
    assert_eq!(d.kind, DrawKind::Mesh);
    assert!(d.world.w_axis.truncate().abs_diff_eq(Vec3::new(1.0, 2.0, 0.0), 1e-6));
    let m = &d.materials[0];
    assert_eq!(m.kind, MaterialKind::Lit);
    assert!(m.transparent && !m.depth_write && (m.opacity - 0.5).abs() < 1e-6);
    assert!((m.roughness - 0.4).abs() < 1e-6);
}

#[test]
fn decodes_what_moved() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).nothing();
    let blur = scene::MotionBlur { amount: 0.5, x: 1.0, y: 1.0, phase: 0.0 };
    w.u(1).f(0.5).f(1.0).f(1.0).f(0.0).u(6).u(8);
    let cube = |w: &mut W| { w.u(5).cube().material(0, [1.0; 4]).u(0); };
    // stands still
    cube(&mut w);
    w.u(0);
    // a node that went from x = 1 to 3, a cube on it, and one that went on it by itself
    w.u(1).u(1 + 256).f(3.0).f(0.0).f(0.0).u(1).f(1.0).f(0.0).f(0.0);
    cube(&mut w);
    w.u(0);
    cube(&mut w);
    w.u(1 + 256).f(0.0).f(1.0).f(0.0).u(0);
    w.u(2);
    // a node smeared twice the frame's way, a cube on it
    w.u(1).u(512).f(2.0).f(1.0).f(1.0).f(-1.0);
    cube(&mut w);
    w.u(0);
    w.u(2);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let motion = s.motion.expect("a motion blur");
    assert_eq!((motion.blur, motion.ghosts), (blur, Some(5)));
    let [still, on, itself, streaky] = &s.draws[..] else { panic!("{} draws", s.draws.len()) };
    let of = |d: &scene::Draw| motion.moves[d.motion as usize - 1];
    assert_eq!(still.motion, 0);
    let was = |d: &scene::Draw| of(d).back.transform_point3(d.world.w_axis.truncate());
    assert!(was(on).abs_diff_eq(Vec3::X, 1e-6) && was(itself).abs_diff_eq(Vec3::X, 1e-6));
    assert_eq!(of(on).blur, blur);
    assert_eq!((of(streaky).back, of(streaky).blur), (Mat4::IDENTITY, scene::MotionBlur { amount: 2.0, phase: -1.0, ..blur }));
}

#[test]
fn geometry_defs_and_refs() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    // a mesh drawing def 7, and a hidden one drawing def 9 (still kept)
    w.u(5).u(16).u(7).material(0, [1.0; 4]).u(0).u(0);
    w.u(5).u(16).u(9).material(0, [1.0; 4]).u(0).u(32);
    // def 7 is new this frame: a sphere of radius 2
    w.u(1).u(7).ball(2.0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.draws.len(), 1);
    assert_eq!(s.draws[0].geometry, GeometryDesc::Ref(7));
    assert_eq!(s.geometry_refs, vec![7, 9]);
    assert_eq!(s.geometry_defs.len(), 1);
    assert!(matches!(&s.geometry_defs[0], (7, GeometryDesc::Shape(d)) if matches!(d.shape, Shape::Sphere { radius: [2.0, ..], .. })));
}

#[test]
fn a_material_written_before_is_the_same_one() {
    let scene = |third: &dyn Fn(&mut W, u32)| {
        let mut w = W(Vec::new());
        w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
        w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
        w.u(3);
        let mut at = Vec::new();
        for color in [[1.0, 0.0, 0.0, 1.0], [0.0, 1.0, 0.0, 1.0]] {
            w.u(5).cube();
            at.push(w.0.len() as u32);
            w.material(0, color).u(0).u(0);
        }
        w.u(5).cube();
        third(&mut w, at[0]);
        w.u(0).u(0);
        w.u(0).u(0).u(0).u(0).u(0).u(0);
        scene::decode(&w.0)
    };
    let (out, again) = (scene(&|w, _| { w.material(0, [1.0, 0.0, 0.0, 1.0]); }).unwrap(), scene(&|w, at| { w.u(0xffff).u(at); }).unwrap());
    assert_eq!(format!("{:?}", out.draws), format!("{:?}", again.draws));
    for s in [&out, &again] {
        let [a, b, c] = [0, 1, 2].map(|k| &s.draws[k].materials[0]);
        assert!(std::sync::Arc::ptr_eq(a, c) && a.color != b.color);
    }
    assert!(scene(&|w, at| { w.u(0xffff).u(at + 1); }).is_err());
}

#[test]
fn decodes_polygon_offset() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    w.u(5).cube();
    w.common(1, [1.0; 4], 512).f(1.0).f(2.0).lit(0).u(0).u(0);
    w.u(5).cube();
    w.material(1, [1.0; 4]).u(0).u(0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.draws[0].materials[0].polygon_offset, Some((1.0, 2.0)));
    assert_eq!(s.draws[1].materials[0].polygon_offset, None);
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
fn decodes_every_group_of_a_lit_material() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(2);
    w.u(5).cube();
    w.common(0, [1.0; 4], 0).lit(0x7FF);
    // maps: along the mesh's axes; rows, sharpness; a normal and a roughness picture; colour, bump and height noise
    w.u(1).f(2.0).f(0.0).f(0.1).f(0.0).f(3.0).f(0.2).f(6.0);
    w.u(1 << 1 | 1 << 5).u(4).u(1 | 1 << 2 | 16).u(5).u(2 << 7);
    w.u(1 | 1 << 2 | 1 << 3).f(3.0).f(4.0).f(0.0).f(1.0).f(1.0).f(1.0).f(0.0).f(0.0).f(2.0).f(1.0).f(0.5).f(3.0);
    w.color(None).color(Some([1.0, 0.0, 0.0, 1.0]));
    // relief, coat, sheen, glass, brushed, film, mirror
    w.f(0.5).f(0.8).f(0.2).f(0.25).u(0);
    w.f(1.0).f(0.1);
    w.color(Some([1.0; 4])).f(0.5).f(0.3);
    w.f(0.9).f(2.0).color(Some([0.0, 1.0, 0.0, 1.0])).f(3.0);
    w.f(0.8).f(90.0).f(-1.0);
    w.f(1.0).f(1.6).f(100.0).f(400.0);
    w.f(0.6).f(2.5);
    // no layers, a ramp, subsurface
    w.u(0).u(9).u(0);
    w.f(0.7).color(Some([1.0, 0.5, 0.0, 1.0])).f(0.2);
    w.u(0).u(0);
    w.u(5).cube().material(0, [1.0; 4]).u(0).u(0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let m = &s.draws[0].materials[0];
    assert_eq!((m.place.projection, m.place.metres, m.place.rows, m.place.sharpness), (scene::Projection::Object, false, [2.0, 0.0, 0.1, 0.0, 3.0, 0.2], 6.0));
    let normal = m.maps.normal.unwrap();
    assert_eq!((normal.texture, normal.wrap_s, normal.wrap_t, normal.flip_y), (4, 1, 1, true));
    let roughness = m.maps.roughness.unwrap();
    assert_eq!((roughness.texture, roughness.flip_y, roughness.anisotropy), (5, false, 2));
    assert_eq!((m.maps.color, m.maps.opacity), (None, None));
    assert_eq!(m.noise.of, [Some([3.0, 4.0, 0.0, 1.0]), None, Some([1.0, 1.0, 0.0, 0.0]), Some([2.0, 1.0, 0.5, 3.0])]);
    assert_eq!(m.noise.colors, [Vec4::new(0.0, 0.0, 0.0, 1.0), Vec4::new(1.0, 0.0, 0.0, 1.0)]);
    assert_eq!(m.relief, scene::Relief { normal: 0.5, occlusion: 0.8, height: 0.2, level: 0.25, by_pixels: false });
    assert!((m.reach() - 0.15).abs() < 1e-6);
    assert_eq!(m.coat, scene::Coat { amount: 1.0, roughness: 0.1 });
    assert_eq!(m.sheen, scene::Sheen { color: Vec3::splat(0.5), roughness: 0.3 });
    assert_eq!(m.glass, scene::Glass { amount: 0.9, thickness: 2.0, tint: Vec3::Y, depth: 3.0 });
    assert!(m.transparent && !m.depth_write);
    assert!((m.brushed.angle - std::f32::consts::FRAC_PI_2).abs() < 1e-6 && m.brushed.amount == 0.8 && m.brushed.up == -1.0);
    assert_eq!(m.film, scene::Film { amount: 1.0, ior: 1.6, thickness: [100.0, 400.0] });
    assert_eq!(m.mirror, scene::Reflect { amount: 0.6, fade: 2.5 });
    assert_eq!(m.ramp.map(|r| r.texture), Some(9));
    assert_eq!((m.subsurface.amount, m.subsurface.radius), (0.7, 0.2));
    // The colour that goes farthest goes `radius`, and none goes nowhere.
    assert!((m.subsurface.reach().x - 0.2).abs() < 1e-6 && m.subsurface.reach().z > 0.0);
    let plain = &s.draws[1].materials[0];
    assert!(!plain.transparent && plain.reach() == 0.0 && plain.maps == Default::default());
}

#[test]
fn decodes_a_panorama_and_the_built_in_post_passes() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    // panorama 7 at 1.5, background, blur 0.25, turned 90 degrees about y
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).u(1).f(0.25);
    w.u(1).u(1).f(1.5).f(f32::NAN).f(0.0).f(90.0).f(0.0).f(f32::NAN).u(7);
    // its sun, along +X of the picture
    w.u(1).f(1.0).f(0.0).f(0.0).f(2.0).f(1.0).f(0.0);
    // no ground; indirect light, as strong as by default; no air
    w.u(0).u(1).f(0.8).f(0.25).f(f32::NAN).f(0.5).u(0);
    w.u(2);
    w.u(4).color(Some([1.0, 0.0, 0.0, 0.5])).f(3.0).color(None).f(0.0);
    w.u(5).f(f32::NAN).f(6.0).f(f32::NAN);
    // no motion, ops, geometry or lights for some; the outline is of ops 5 and 2
    w.u(0).u(0).u(0).u(0).u(1).u(0).u(2).u(5).u(2).u(0).u(0).u(0);
    let scene::Scene { settings: s, lights, .. } = scene::decode(&w.0).expect("decodes");
    let env = &s.environments[0];
    assert_eq!((&env.source, env.intensity, env.weight), (&scene::EnvSource::Image(7), 1.5, 1.0));
    assert!(s.env_background && s.env_blur == 0.25);
    assert!((env.rotation * Vec3::X).abs_diff_eq(-Vec3::Z, 1e-6));
    // The sun turns and brightens with its sky, and casts a shadow.
    assert!(lights[0].shadow == scene::Casts::Default && lights[0].kind == LightKind::Directional);
    assert!(lights[0].position.abs_diff_eq(-Vec3::Z, 1e-6) && lights[0].color.abs_diff_eq(Vec3::new(3.0, 1.5, 0.0), 1e-6));
    assert_eq!(s.indirect, Some(scene::IndirectDesc { reach: 0.8, own_reach: 0.25, strength: 1.0, bounce: 0.5, rays: false }));
    assert_eq!(s.post[0], PostDesc::Outline(scene::OutlineDesc { edge: (Vec4::new(1.0, 0.0, 0.0, 0.5), 3.0), crease: (Vec4::W, 0.0), only: Some(std::sync::Arc::new(vec![2, 5])) }));
    assert!(matches!(s.post[1], PostDesc::Ssr { strength, reach, thickness, rays: false } if strength == 1.0 && reach == 6.0 && thickness.is_nan()));
}

#[test]
fn decodes_a_models_parts() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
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
    w.material(0, [1.0; 4]).f(0.01).f(0.01).f(0.02).u(1);
    place(&mut w, 0.0);
    w.u(7).u(2);
    (0..24).for_each(|k| { w.f(k as f32); });
    w.u(1).f(0.5);
    (0..6).for_each(|k| { w.f(k as f32); });
    w.u(0).ball(2.0);
    w.material(0, [1.0; 4]).f(0.0).f(f32::NAN).f(1.0).u(2);
    place(&mut w, 1.0);
    place(&mut w, 3.0);
    w.u(0);
    // a hidden model is read past
    w.u(10).u(32).u(0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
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
    // A scale no file means is none.
    assert_eq!((s.draws[0].unit, s.draws[1].unit), (Vec3::new(0.01, 0.01, 0.02), Vec3::ONE));
}

#[test]
fn decodes_a_material_stack() {
    let header = |w: &mut W| {
        w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
        w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    };
    let mesh = |w: &mut W| {
        w.u(5).cube();
    };
    // Bottom first: dirt (bottom, noise, and what faces the camera, a colour and roughness), then wear (rim, a picture, metal and a coat).
    let stack = |w: &mut W, layers: u32| {
        w.u(layers);
        for i in 0..layers {
            if i % 2 == 0 {
                w.f(0.8).f(0.0);
                w.u(3 | (1 << 4)).f(0.5).f(3.0).f(0.0).u(0).f(0.0).f(0.0).f(0.0);
                // And of that, what faces the camera.
                w.u(1).u(2).f(0.4).f(1.0).f(0.0).u(0).f(0.0).f(0.0).f(0.0);
                w.u(2047).color(Some([1.0; 4]));
                w.f(1.0).f(0.6).f(0.0).color(None).f(1.0).f(1.0).f(1.5).u(0);
            } else {
                w.f(1.0).f(-0.001);
                w.u(1 | (2 << 4)).f(0.7).f(2.0).f(0.0);
                w.u(1).u(9).u(1 | (1 << 2) | 16).f(2.0).f(0.0).f(0.0).f(0.0).f(2.0).f(0.0);
                w.f(0.01).f(0.25).f(0.05).u(0).u(2 * (scene::STATES_METALNESS | scene::STATES_COAT)).color(None);
                w.f(1.0).f(1.0).f(1.0).color(None).f(1.0).f(1.0).f(1.5).u(4).f(0.5).f(0.1);
            }
        }
    };
    let mut w = W(Vec::new());
    header(&mut w);
    w.u(1);
    mesh(&mut w);
    w.common(0, [1.0; 4], 0).lit(256);
    stack(&mut w, 2);
    w.u(0).u(0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    let layers = &s.draws[0].materials[0].layers;
    assert_eq!(layers.len(), 2);
    let dirt = &layers[0];
    assert_eq!((dirt.mask.place, dirt.mask.pattern), (scene::LayerWhere::Bottom, scene::LayerPattern::Noise));
    assert_eq!((dirt.strength, dirt.mask.spread, dirt.mask.scale, dirt.mask.seed), (0.8, 0.5, 3.0, 0.0));
    assert_eq!(dirt.also.iter().map(|k| (k.place, k.pattern, k.spread)).collect::<Vec<_>>(), [(scene::LayerWhere::Facing, scene::LayerPattern::Even, 0.4)]);
    assert_eq!((dirt.whole, dirt.states, dirt.material.color, dirt.material.roughness, dirt.material.metalness), (true, 1023, Vec3::ONE, 0.6, 0.0));
    assert_eq!(dirt.mask.picture, None);
    let wear = &layers[1];
    assert_eq!((wear.mask.place, wear.mask.pattern, wear.strength, wear.mask.spread, wear.mask.scale), (scene::LayerWhere::Rim, scene::LayerPattern::Picture, 1.0, 0.7, 2.0));
    let (picture, rows) = wear.mask.picture.expect("a picture");
    assert_eq!(rows, [2.0, 0.0, 0.0, 0.0, 2.0, 0.0]);
    assert_eq!((picture.texture, picture.wrap_s, picture.wrap_t, picture.flip_y), (9, 1, 1, true));
    assert_eq!((wear.whole, wear.states, wear.material.metalness, wear.material.coat.amount), (false, scene::STATES_METALNESS | scene::STATES_COAT, 1.0, 0.5));
    assert_eq!((wear.mask.width, wear.mask.sized, wear.mask.softness, wear.height), (0.01, 0.25, 0.05, -0.001));

    // Past so many layers the stream is refused.
    let mut w = W(Vec::new());
    header(&mut w);
    w.u(1);
    mesh(&mut w);
    w.common(0, [1.0; 4], 0).lit(256);
    stack(&mut w, 65);
    assert!(scene::decode(&w.0).is_err_and(|e| e.contains("at most 64")));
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
fn lines_over_a_box() {
    let b = MeshData::of_shape(&plain(cuboid())).unwrap();
    assert_eq!(geometry::edges(&b, 1.0).vertex_count(), 24);
    assert_eq!(geometry::wireframe(&b).vertex_count(), 36);
}

#[test]
fn a_lens_sees_and_blurs_as_a_thin_one() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    w.u(1);
    // 50 mm at f/2.8 on a full frame, 2 m to what is sharp
    w.u(4).f(0.0).u(0).u(0).f(f32::NAN).f(50.0).f(36.0).f(2.8).u(0).f(2.0).f(0.0).f(0.0).f(10.0).f(f32::NAN).f(f32::NAN).f(2.0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let camera = scene::decode(&w.0).expect("decodes").camera.expect("a camera");
    assert_eq!((camera.focus, camera.f_stop, camera.distance), (scene::Focus::At(2.0), 2.8, 2.0));
    let wide = 16.0 / 9.0;
    assert!((camera.sensor_height(wide) - 20.25).abs() < 1e-4 && (camera.fov(wide).to_degrees() - 22.895).abs() < 1e-2);
    // Upright it is on the side: a 36 mm high picture, or as much of it as is that narrow.
    assert!((camera.sensor_height(2.0 / 3.0) - 36.0).abs() < 1e-4 && (camera.sensor_height(1.0) - 24.0).abs() < 1e-4);
    // 50 / 2.8 × 50 / 1950 mm across at infinity.
    let across = camera.blur(wide, 2.0).unwrap() * 2.0 * 20.25;
    assert!((across - 0.457_875).abs() < 1e-4, "{across}");
}

#[test]
fn copies_come_with_the_first_draw_of_their_set() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    let copies = |w: &mut W, brings: bool, grown: f32| {
        w.u(13).u(3).f(0.0).f(0.02).f(-0.5).f(1.0).f(1.1).f(0.3).f(1.25).f(grown);
        for v in [30.0, 0.4, 2.0, 6.0, 1.5] {
            w.f(v);
        }
        w.u(brings as u32);
        if brings {
            w.f(0.0).f(0.0).f(0.0).f(0.5).f(0.5).f(0.5);
            w.u(2);
            (0..24).for_each(|i| { w.f(i as f32); });
            w.u(1).u(0).u(2).f(-1.0).f(-1.0).f(-1.0).f(1.0).f(1.0).f(1.0);
        }
        w.f(1.0).f(1.0).f(1.0).cube();
        w.material(0, [1.0; 4]).u(0).u(0);
    };
    w.u(3);
    copies(&mut w, true, 1.0);
    copies(&mut w, false, 1.0);
    // Not grown at all: nothing to draw, and still kept.
    copies(&mut w, false, 0.0);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!((s.draws.len(), s.copy_refs.as_slice()), (2, &[3, 3, 3][..]));
    let [(3, set)] = &s.copy_sets[..] else { panic!("{} sets", s.copy_sets.len()) };
    assert_eq!((set.data.len(), set.cells[0].count, set.cells[0].hi), (24, 2, Vec3::ONE));
    assert_eq!(set.bounds, (Vec3::ZERO, Vec3::splat(0.5)));
    let c = s.draws[1].copies.as_ref().unwrap();
    assert_eq!((c.simpler, c.base, c.height, c.wind.gust, c.wind.time), (0.02, -0.5, 1.0, 6.0, 1.5));
    assert_eq!((c.tall, c.blades), (true, 0.25));
}

#[test]
fn a_list_of_copies_comes_with_the_draw_that_brings_it() {
    let mut w = W(Vec::new());
    w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
    w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
    let copies = |w: &mut W, list: u32, brings: bool| {
        w.u(6).cube();
        w.material(0, [1.0; 4]).u(0).u(0);
        w.u(list).u(brings as u32);
        if brings {
            w.u(0).u(2).u(0).u(1).f(4.0).f(0.0).f(0.0);
            w.u(1).f(1.0).f(0.0).f(0.0).f(1.0);
        }
    };
    w.u(3);
    copies(&mut w, 7, true);
    copies(&mut w, 7, false);
    copies(&mut w, 0, true);
    w.u(0).u(0).u(0).u(0).u(0).u(0);
    let s = scene::decode(&w.0).expect("decodes");
    assert_eq!(s.list_refs, [7, 7]);
    let [(7, list)] = &s.lists[..] else { panic!("{} lists", s.lists.len()) };
    assert_eq!((list.places.within(Mat4::IDENTITY)[1].w_axis.x, list.colors.as_slice()), (4.0, &[Vec3::X][..]));
    let of = |k: usize| (s.draws[k].list, s.draws[k].instances.len(), s.draws[k].instance_colors.len());
    assert_eq!([of(0), of(1), of(2)], [(Some(7), 0, 0), (Some(7), 0, 0), (None, 2, 1)]);
}

#[test]
fn flat_places_are_those_of_a_list() {
    // Three copies, by scales of no, one and three numbers, turned or not.
    let places = |flat: bool, scale: u32, turned: bool| {
        let mut w = W(Vec::new());
        w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
        w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
        w.u(1).u(6).cube();
        w.material(0, [1.0; 4]).u(0).u(0);
        w.u(0).u(1).u(flat as u32).u(3);
        let at = |k: usize| [k as f32, 2.5, -(k as f32)];
        let turn = |k: usize| [30.0 * k as f32, -75.0, 11.0];
        let size = |k: usize| if scale == 1 { [0.5 + k as f32; 3] } else { [1.0, 2.0, 0.5 + k as f32] };
        let three = |w: &mut W, v: [f32; 3]| v.iter().for_each(|v| { w.f(*v); });
        if flat {
            w.u(scale).u(turned as u32);
            (0..3).for_each(|k| three(&mut w, at(k)));
            (0..3).filter(|_| turned).for_each(|k| three(&mut w, turn(k)));
            (0..3).for_each(|k| size(k)[..scale as usize].iter().for_each(|v| { w.f(*v); }));
        } else {
            for k in 0..3 {
                w.u(1 | (turned as u32) << 1 | ((scale > 0) as u32) << 3);
                three(&mut w, at(k));
                if turned { three(&mut w, turn(k)); w.u(0); }
                if scale > 0 { three(&mut w, size(k)); }
            }
        }
        w.u(0);
        w.u(0).u(0).u(0).u(0).u(0).u(0);
        scene::decode(&w.0).expect("decodes").draws[0].instances.clone()
    };
    for (scale, turned) in [(0, false), (0, true), (1, false), (1, true), (3, true)] {
        let flat = places(true, scale, turned);
        assert_eq!((flat.len(), &flat), (3, &places(false, scale, turned)));
    }
}

#[test]
fn many_equal_objects_are_one_draw_with_a_copy_for_each() {
    let stream = |n: u32, odd: fn(u32) -> bool| {
        let mut w = W(Vec::new());
        w.u(scene::MAGIC).u(scene::VERSION).f(1.0);
        w.u(4).f(f32::NAN).u(0).u(1).u(0).color(None).f(f32::NAN).f(f32::NAN).f(f32::NAN).bare();
        w.u(n);
        for k in 0..n {
            w.u(5).u(16).u(9);
            w.material(0, [if odd(k) { 0.5 } else { 1.0 }, 1.0, 1.0, 1.0]).u(0);
            w.u(1).f(k as f32).f(0.0).f(0.0);
        }
        w.u(0).u(0).u(0).u(0).u(0).u(0);
        scene::decode(&w.0).expect("decodes")
    };
    // One in four is of another colour: with 40 of the rest, they alone are gathered.
    let s = stream(53, |k| k % 4 == 1);
    let kinds: Vec<(bool, usize)> = s.draws.iter().map(|d| (!d.members.is_empty(), d.instances.len())).collect();
    assert_eq!((kinds[0], kinds.len()), ((true, 40), 14));
    assert!(kinds[1..].iter().all(|k| *k == (false, 0)));
    assert_eq!(s.draws[0].instances[..3].iter().map(|m| m.w_axis.x).collect::<Vec<_>>(), [0.0, 2.0, 3.0]);
    assert_eq!(s.draws[0].members[..3], [(0, 0), (2, 2), (3, 3)]);
    assert_eq!((s.draws[0].made, s.draws[1].world.w_axis.x), ((0, 0), 1.0));
    // A few stay as they are.
    assert!(stream(31, |_| false).draws.iter().all(|d| d.members.is_empty()));
}
