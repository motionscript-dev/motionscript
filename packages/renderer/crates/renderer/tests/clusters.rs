//! A mesh drawn by its clusters is the mesh: on the machine's own GPU, where it has one.
#![cfg(feature = "native")]

use std::rc::Rc;
use std::sync::Arc;

use glam::{Mat4, Quat, Vec3};
use ms_render3d::scene::*;
use ms_render3d::{Program3D, Programs3D, Renderer3D, Shared3D};

const W: u32 = 640;
const H: u32 = 360;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

struct Gpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
}

fn gpu() -> Option<Gpu> {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() })).map_err(|e| eprintln!("skipped, no adapter: {e}")).ok()?;
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor { required_limits: wgpu::Limits::default(), ..Default::default() })).unwrap();
    Some(Gpu { device, queue })
}

impl Gpu {
    fn renderer(&self, pixels: Option<f32>) -> Renderer3D {
        self.renderer_of(pixels, false)
    }

    fn renderer_of(&self, pixels: Option<f32>, by_host: bool) -> Renderer3D {
        let mut shared = Shared3D::new(&self.device, &self.queue, FORMAT);
        shared.cluster_pixels = pixels;
        shared.clusters_for_all = true;
        shared.clusters_by_host = by_host;
        self.renderer_with(shared)
    }

    fn renderer_with(&self, shared: Shared3D) -> Renderer3D {
        #[allow(clippy::arc_with_non_send_sync)]
        Renderer3D::with_shared(&Arc::new(shared), FORMAT)
    }

    fn picture(&self, r: &mut Renderer3D, scene: Scene, programs: &Programs3D) -> Vec<u8> {
        let size = wgpu::Extent3d { width: W, height: H, depth_or_array_layers: 1 };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor { label: None, size, mip_level_count: 1, sample_count: 1, dimension: wgpu::TextureDimension::D2, format: FORMAT, usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC, view_formats: &[] });
        let row = W * 4;
        assert_eq!(row % 256, 0);
        let read = self.device.create_buffer(&wgpu::BufferDescriptor { label: None, size: (row * H) as u64, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        r.set_scene(scene);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        r.render(&mut encoder, &texture.create_view(&Default::default()), W, H, programs);
        encoder.copy_texture_to_buffer(texture.as_image_copy(), wgpu::TexelCopyBufferInfo { buffer: &read, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: Some(H) } }, size);
        self.queue.submit([encoder.finish()]);
        r.submitted();
        read.slice(..).map_async(wgpu::MapMode::Read, |r| r.unwrap());
        self.device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
        assert!(r.issues.is_empty(), "{:?}", r.issues);
        read.slice(..).get_mapped_range().unwrap().to_vec()
    }
}

/// A closed bumpy ball of 80,000 triangles, its seam shared.
fn ball() -> BufferDesc {
    let (across, down) = (200u32, 201u32);
    let at = |i: u32, j: u32| {
        let (u, v) = (i as f32 / across as f32 * std::f32::consts::TAU, j as f32 / down as f32 * std::f32::consts::PI);
        let r = 1.0 + 0.05 * (u * 9.0).sin() * (v * 7.0).sin() * v.sin();
        Vec3::new(v.sin() * u.cos(), v.cos(), -v.sin() * u.sin()) * r
    };
    let mut places = vec![at(0, 0)];
    places.extend((1..down).flat_map(|j| (0..across).map(move |i| (i, j))).map(|(i, j)| at(i, j)));
    places.push(at(0, down));
    let (last, name) = (places.len() as u32 - 1, |i: u32, j: u32| 1 + (j - 1) * across + i % across);
    let mut indices = Vec::new();
    for i in 0..across {
        indices.extend([0, name(i, 1), name(i + 1, 1), last, name(i + 1, down - 1), name(i, down - 1)]);
        for j in 1..down - 1 {
            indices.extend([name(i, j), name(i, j + 1), name(i + 1, j + 1), name(i, j), name(i + 1, j + 1), name(i + 1, j)]);
        }
    }
    BufferDesc { positions: places.iter().flat_map(|p| p.to_array()).collect(), indices: Some(indices), compute_normals: true, stays: true, ..Default::default() }
}

/// From close by to far off, turned, stretched and mirrored.
fn copies() -> Vec<Mat4> {
    (0..26)
        .map(|i| {
            let far = (i as f32 * 0.42).exp2();
            let aside = ((i * 7 % 5) as f32 - 2.0) * 0.3 * (far + 2.0);
            let scale = Vec3::new(1.0, 1.0 + (i % 3) as f32 * 0.4, if i % 6 == 5 { -1.0 } else { 1.0 });
            Mat4::from_scale_rotation_translation(scale, Quat::from_rotation_y(i as f32) * Quat::from_rotation_x(i as f32 * 0.7), Vec3::new(aside, (i % 4) as f32 - 1.5, -far))
        })
        .collect()
}

fn scene(material: MaterialDesc, orbit: f32, kind: CameraKind) -> Scene {
    let from = Vec3::new(orbit.sin() * 4.0, 0.8, orbit.cos() * 4.0);
    let light = Light { kind: LightKind::Directional, color: Vec3::splat(3.0), measured: 1.0, ground: Vec3::ZERO, position: Vec3::new(2.0, 4.0, 3.0), target: Vec3::ZERO, distance: 0.0, angle: 0.0, penumbra: 0.0, shadow: Casts::Asked, size: 1.0, half_width: Vec3::ZERO, half_height: Vec3::ZERO, script: None, shade: None, share: 1.0, only: None };
    let draw = Draw {
        kind: DrawKind::Mesh, geometry: GeometryDesc::Ref(7), materials: vec![material], parts: Vec::new(), world: Mat4::IDENTITY, unit: Vec3::ONE, instances: copies(), instance_colors: Vec::new(), motion: 0, list: None, members: Vec::new(),
        cast_shadow: Casts::Default, receive_shadow: true, render_order: 0.0, order: 0, made: (0, 0), particles: None, size: Vec3::ONE, indirect: None, deform: None, model: None, copies: None, unseen: false,
    };
    Scene {
        draws: vec![draw],
        lights: vec![light],
        camera: Some(CameraDesc { kind, world: Mat4::from_rotation_translation(look_rotation(from, Vec3::ZERO, Vec3::Y), from), near: f32::NAN, far: f32::NAN, fov: 50.0, lens: 50.0, sensor: 36.0, f_stop: 0.0, focus: Focus::At(4.0), frustum_height: 6.0, distance: 4.0 }),
        settings: Settings { shadows: true, ..Default::default() },
        geometry_defs: vec![(7, GeometryDesc::Buffer(ball()))],
        geometry_refs: vec![7],
        ..Default::default()
    }
}

fn lit() -> MaterialDesc {
    MaterialDesc { color: Vec3::new(0.8, 0.5, 0.3), roughness: 0.6, ..Default::default() }
}

/// How far apart two pictures are, in decibels, and how many pixels inside the first's shapes the second has less of.
fn compared(whole: &[u8], cut: &[u8]) -> (f32, usize) {
    let off: f64 = whole.iter().zip(cut).map(|(a, b)| (*a as f64 - *b as f64).powi(2)).sum::<f64>() / whole.len() as f64;
    let full = |x: usize, y: usize| whole[(y * W as usize + x) * 4 + 3] == 255;
    let mut holes = 0;
    for y in 1..H as usize - 1 {
        for x in 1..W as usize - 1 {
            let inside = (y - 1..=y + 1).all(|y| (x - 1..=x + 1).all(|x| full(x, y)));
            holes += (inside && cut[(y * W as usize + x) * 4 + 3] != 255) as usize;
        }
    }
    (10.0 * (255.0f64 * 255.0 / off.max(1e-9)).log10() as f32, holes)
}

#[test]
fn a_mesh_drawn_by_its_clusters_looks_the_same() {
    let Some(gpu) = gpu() else { return };
    let source = "fn surface(in: SurfaceIn) -> Surface {\n    var s = new_surface(in);\n    s.color = 0.5 + 0.5 * sin(in.local * 6.0 + f32(in.instance));\n    s.roughness = 0.7;\n    return s;\n}";
    let program = ms_renderer::user_shader::compile(ms_render3d::programs::KIND_SURFACE, source).unwrap().program(ms_render3d::programs::KIND_SURFACE);
    let programs = Programs3D::from_iter([(3, Rc::new(Program3D::new(&gpu.device, program)))]);
    let surface = SurfaceDesc { shader: ShaderUse { program: 3, time: 0.0, params: Vec::new(), textures: Vec::new(), buffers: Vec::new() }, mirror: false, reach: 0.0, steps: 0, volume: false };
    let authors = MaterialDesc { surface: Some(surface), ..lit() };
    let both = MaterialDesc { side: Side::Both, kind: MaterialKind::Lit, ..lit() };
    for (name, material) in [("lit", lit()), ("both sides", both), ("an author's", authors)] {
        for kind in [CameraKind::Perspective, CameraKind::Orthographic] {
            let of = |pixels, orbit| {
                let mut r = gpu.renderer(pixels);
                gpu.picture(&mut r, scene(material.clone(), orbit, kind), &programs)
            };
            for orbit in [0.0, 2.6] {
                let whole = of(None, orbit);
                assert!(whole.chunks(4).filter(|p| p[3] == 255).count() > 20_000);
                let (near, holes) = compared(&whole, &of(Some(0.25), orbit));
                eprintln!("{name} {kind:?} {orbit}: {near:.1} dB, {holes} holes");
                assert!(holes == 0 && near > 38.0, "{name} {kind:?} {orbit}: {near} dB, {holes} holes");
                // An error large enough to see is one that was asked for: the clusters are what is drawn.
                assert!(compared(&whole, &of(Some(8.0), orbit)).0 < near - 3.0);
            }
        }
    }
}

/// Two parts, each with a material, that meet along two lines from pole to pole.
fn in_parts(orbit: f32) -> Scene {
    let mut s = scene(lit(), orbit, CameraKind::Perspective);
    let GeometryDesc::Buffer(mesh) = &mut s.geometry_defs[0].1 else { unreachable!() };
    let half = mesh.indices.as_ref().unwrap().len() as u32 / 2;
    mesh.parts = vec![ms_render3d::geometry::Group { start: half, count: half, part: "back".into() }];
    s.draws[0].parts = vec!["back".into()];
    s.draws[0].materials.push(MaterialDesc { color: Vec3::new(0.2, 0.4, 0.9), roughness: 0.3, ..Default::default() });
    s
}

#[test]
fn every_kind_of_mesh_looks_the_same_by_its_clusters() {
    let Some(gpu) = gpu() else { return };
    let source = "fn surface(in: SurfaceIn) -> Surface {\n    return new_surface(in);\n}\nfn vertex(in: VertexIn) -> Vertex {\n    var v = new_vertex(in);\n    v.position += in.normal * 0.03 * sin(in.position.y * 9.0);\n    return v;\n}";
    let program = ms_renderer::user_shader::compile(ms_render3d::programs::KIND_SURFACE, source).unwrap().program(ms_render3d::programs::KIND_SURFACE);
    let programs = Programs3D::from_iter([(3, Rc::new(Program3D::new(&gpu.device, program)))]);
    let moved = |reach| MaterialDesc { surface: Some(SurfaceDesc { shader: ShaderUse { program: 3, time: 0.0, params: Vec::new(), textures: Vec::new(), buffers: Vec::new() }, mirror: false, reach, steps: 0, volume: false }), ..lit() };
    let on = |m: MaterialDesc| scene(m, 0.4, CameraKind::Perspective);
    let bumpy = MaterialDesc { noise: Noises { of: [None, None, None, Some([4.0, 2.0, 1.0, 0.0])], ..Default::default() }, relief: Relief { height: 0.05, ..Default::default() }, ..lit() };
    let brushed = MaterialDesc { metalness: 1.0, roughness: 0.35, brushed: Brushed { amount: 0.8, angle: 0.3, up: 1.0 }, ..lit() };
    let waxy = MaterialDesc { subsurface: Subsurface { amount: 0.8, color: Vec3::new(1.0, 0.4, 0.2), radius: 0.2 }, ..lit() };
    let edge = StackLayer { mask: LayerMask { place: LayerWhere::Edges, spread: 0.5, width: 0.05, softness: 0.3, ..Default::default() }, strength: 1.0, whole: true, material: Box::new(MaterialDesc { color: Vec3::ONE, ..lit() }), ..Default::default() };
    let worn = MaterialDesc { layers: vec![edge], ..lit() };
    for (name, scene) in [("parts", in_parts(1.6)), ("heights", on(bumpy)), ("moved", on(moved(0.03))), ("brushed", on(brushed)), ("waxy", on(waxy)), ("worn", on(worn))] {
        let of = |pixels| {
            let mut r = gpu.renderer(pixels);
            let picture = gpu.picture(&mut r, scene.clone(), &programs);
            (picture, r.stats.clustered)
        };
        let ((whole, _), (cut, by), (coarse, _)) = (of(None), of(Some(0.25)), of(Some(8.0)));
        let (near, holes) = compared(&whole, &cut);
        eprintln!("{name}: {near:.1} dB, {holes} holes, {by} by clusters");
        assert!(by > 0, "{name} is drawn whole");
        assert!(holes == 0 && near > 38.0, "{name}: {near} dB, {holes} holes");
        assert!(compared(&whole, &coarse).0 < near - 3.0, "{name}");
    }
    // How far it moves is not said, so nothing is known of what it takes.
    let mut r = gpu.renderer(Some(0.25));
    gpu.picture(&mut r, on(moved(0.0)), &programs);
    assert_eq!(r.stats.clustered, 0);
}

/// Over a floor that shows what shadows they cast, by `kind` of light.
fn on_a_floor(material: MaterialDesc, kind: LightKind) -> Scene {
    let mut s = scene(material, 0.4, CameraKind::Perspective);
    let (wide, low) = (400.0, -3.2);
    let floor = BufferDesc { positions: vec![-wide, low, -wide, wide, low, -wide, wide, low, wide, -wide, low, wide], indices: Some(vec![0, 2, 1, 0, 3, 2]), compute_normals: true, ..Default::default() };
    s.geometry_defs.push((8, GeometryDesc::Buffer(floor)));
    s.geometry_refs.push(8);
    let ball = s.draws[0].clone();
    s.draws.push(Draw { geometry: GeometryDesc::Ref(8), materials: vec![MaterialDesc::default()], parts: Vec::new(), instances: Vec::new(), order: 1, made: (1, 0), ..ball });
    let color = Vec3::splat(if kind == LightKind::Directional { 3.0 } else { 300.0 });
    s.lights[0] = Light { kind, color, position: Vec3::new(2.0, 7.0, 3.0), ..s.lights[0].clone() };
    s
}

#[test]
fn shadows_by_clusters_look_the_same() {
    let Some(gpu) = gpu() else { return };
    let source = "fn surface(in: SurfaceIn) -> Surface {\n    return new_surface(in);\n}\nfn vertex(in: VertexIn) -> Vertex {\n    var v = new_vertex(in);\n    v.position += in.normal * 0.03 * sin(in.position.y * 9.0);\n    return v;\n}";
    let program = ms_renderer::user_shader::compile(ms_render3d::programs::KIND_SURFACE, source).unwrap().program(ms_render3d::programs::KIND_SURFACE);
    let programs = Programs3D::from_iter([(3, Rc::new(Program3D::new(&gpu.device, program)))]);
    let moved = MaterialDesc { surface: Some(SurfaceDesc { shader: ShaderUse { program: 3, time: 0.0, params: Vec::new(), textures: Vec::new(), buffers: Vec::new() }, mirror: false, reach: 0.03, steps: 0, volume: false }), ..lit() };
    let bumpy = MaterialDesc { noise: Noises { of: [None, None, None, Some([4.0, 2.0, 1.0, 0.0])], ..Default::default() }, relief: Relief { height: 0.05, ..Default::default() }, ..lit() };
    let waxy = MaterialDesc { subsurface: Subsurface { amount: 0.8, color: Vec3::new(1.0, 0.4, 0.2), radius: 0.2 }, ..lit() };
    for (name, material) in [("lit", lit()), ("heights", bumpy), ("moved", moved), ("waxy", waxy), ("cut out", MaterialDesc { alpha_test: 0.5, ..lit() })] {
        for kind in [LightKind::Directional, LightKind::Point] {
            let of = |pixels| {
                let mut r = gpu.renderer(pixels);
                (gpu.picture(&mut r, on_a_floor(material.clone(), kind), &programs), r.stats.clustered_shadows)
            };
            let ((whole, none), (cut, by)) = (of(None), of(Some(0.25)));
            let (near, holes) = compared(&whole, &cut);
            eprintln!("{name} {kind:?}: {near:.1} dB, {by} casters by clusters");
            assert!(none == 0 && by > 0, "{name} {kind:?} casts whole");
            assert!(holes == 0 && near > 38.0, "{name} {kind:?}: {near} dB, {holes} holes");
        }
    }
}

#[test]
fn indirect_light_and_mirrors_by_clusters_look_the_same() {
    let Some(gpu) = gpu() else { return };
    let mut indirect = on_a_floor(lit(), LightKind::Directional);
    indirect.settings.indirect = Some(IndirectDesc { reach: 0.0, own_reach: 1.0, strength: 1.0, bounce: 1.0, rays: false });
    let mut mirror = on_a_floor(lit(), LightKind::Directional);
    mirror.draws[1].materials[0].mirror = Reflect { amount: 1.0, fade: 0.0 };
    for (name, scene) in [("indirect", indirect), ("mirror", mirror)] {
        let of = |pixels| {
            let mut r = gpu.renderer(pixels);
            (gpu.picture(&mut r, scene.clone(), &Programs3D::default()), r.stats.clustered)
        };
        let ((whole, _), (cut, views)) = (of(None), of(Some(0.25)));
        let (near, holes) = compared(&whole, &cut);
        eprintln!("{name}: {near:.1} dB, by clusters in {views} views");
        assert_eq!(views, 2, "{name}");
        assert!(holes == 0 && near > 38.0, "{name}: {near} dB, {holes} holes");
    }
}

/// A number from 0 to 1 that looks drawn at random.
fn chance(k: u32) -> f32 {
    (k as f32 * 12.9898).sin().abs() * 43758.547 % 1.0
}

/// More than a processor picks for are the same picture as draws of fewer, which it does.
#[test]
fn a_crowd_picked_on_the_card_is_the_one_a_processor_picks() {
    let Some(gpu) = gpu() else { return };
    let all: Vec<Mat4> = (0..260)
        .map(|i| {
            let scale = Vec3::new(1.0, 1.0 + chance(i), if i % 6 == 5 { -1.0 } else { 1.0 }) * (0.1 + 0.2 * chance(i + 900));
            Mat4::from_scale_rotation_translation(scale, Quat::from_rotation_y(i as f32), Vec3::new((i % 20) as f32 * 3.0 - 30.0, 3.0 * chance(i + 70) - 1.0, (i / 20) as f32 * -4.0 + 9.0))
        })
        .collect();
    for (kind, light) in [(CameraKind::Perspective, LightKind::Directional), (CameraKind::Orthographic, LightKind::Directional), (CameraKind::Perspective, LightKind::Point), (CameraKind::Orthographic, LightKind::Point)] {
        let picture = |parts: usize| {
            let mut s = on_a_floor(lit(), light);
            let camera = s.camera.as_mut().unwrap();
            (camera.kind, camera.frustum_height) = (kind, 40.0);
            let ball = s.draws.remove(0);
            s.draws.extend(all.chunks(all.len() / parts).enumerate().map(|(k, some)| Draw { instances: some.to_vec(), order: 2 + k as u32, made: (2 + k as u32, 0), render_order: k as f32, ..ball.clone() }));
            let mut r = gpu.renderer(Some(0.25));
            (gpu.picture(&mut r, s, &Programs3D::default()), r.stats.clustered, r.stats.clustered_shadows)
        };
        let ((one, by_one, casts_one), (two, by_two, casts_two)) = (picture(1), picture(2));
        eprintln!("{kind:?}: {:.1} dB, {by_one} and {by_two} draws, {casts_one} and {casts_two} casters", compared(&two, &one).0);
        assert_eq!((by_one, by_two), (1, 2));
        assert!(one == two, "{kind:?}: {:.1} dB", compared(&two, &one).0);
    }
}

/// `count` copies in cells of 32, as `web/src/r3d/scatter.ts` has them.
fn scattered(count: u32, copies: CopiesDesc, material: MaterialDesc, light: LightKind) -> Scene {
    let mut s = on_a_floor(material, light);
    let (mut data, mut cells) = (Vec::new(), Vec::new());
    for first in (0..count).step_by(32) {
        let many = (count - first).min(32);
        let corner = Vec3::new((first / 32 % 8) as f32 * 8.0 - 32.0, -3.0, (first / 256) as f32 * -12.0 + 2.0);
        let (mut lo, mut hi) = (Vec3::INFINITY, Vec3::NEG_INFINITY);
        for k in 0..many {
            let n = first + k;
            let (at, size) = (corner + Vec3::new(chance(n) * 8.0, 0.0, chance(n + 5000) * 12.0), 0.2 + 0.3 * chance(n + 9000));
            let q = Quat::from_rotation_y(n as f32) * Quat::from_rotation_x(0.2 * chance(n + 3));
            data.extend([at.x, at.y, at.z, size]);
            data.extend(q.to_array());
            data.extend([0.4 + 0.6 * chance(n + 11), 0.7, 0.5, k as f32 / many as f32]);
            (lo, hi) = (lo.min(at - size * 2.5), hi.max(at + size * 2.5));
        }
        cells.push(CopyCell { first, count: many, lo, hi });
    }
    let bounds = cells.iter().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |b, c| (b.0.min(c.lo), b.1.max(c.hi)));
    s.copy_refs.push(copies.set);
    s.copy_sets.push((copies.set, CopySetDesc { data, cells, bounds }));
    s.draws[0] = Draw { instances: Vec::new(), world: Mat4::from_rotation_y(0.1), copies: Some(copies), ..s.draws[0].clone() };
    s
}

#[test]
fn scattered_copies_look_the_same_by_their_clusters() {
    let Some(gpu) = gpu() else { return };
    let source = "fn surface(in: SurfaceIn) -> Surface {\n    var s = new_surface(in);\n    s.color = 0.5 + 0.5 * sin(in.local * 6.0 + f32(in.instance));\n    return s;\n}\nfn vertex(in: VertexIn) -> Vertex {\n    var v = new_vertex(in);\n    v.position += in.normal * 0.003 * sin(in.position.y * 9.0);\n    return v;\n}";
    let program = ms_renderer::user_shader::compile(ms_render3d::programs::KIND_SURFACE, source).unwrap().program(ms_render3d::programs::KIND_SURFACE);
    let programs = Programs3D::from_iter([(3, Rc::new(Program3D::new(&gpu.device, program)))]);
    let own = MaterialDesc { surface: Some(SurfaceDesc { shader: ShaderUse { program: 3, time: 0.0, params: Vec::new(), textures: Vec::new(), buffers: Vec::new() }, mirror: false, reach: 0.003, steps: 0, volume: false }), ..lit() };
    let copies = |tall: bool, strength: f32| CopiesDesc { set: 5, error: 0.0, simpler: 0.0, base: -1.0, height: 2.0, high: 0.7, fine: 0.05, tall, blades: 0.0, grow: 1.0, wind: WindDesc { way: 30.0, strength, speed: 2.0, gust: 5.0, time: 1.3 } };
    for (name, material) in [("lit", lit()), ("own", own)] {
        for (tall, wind, light) in [(false, 0.0, LightKind::Directional), (true, 0.0, LightKind::Point), (true, 0.7, LightKind::Directional), (false, 0.3, LightKind::Point)] {
            let of = |pixels| {
                let mut r = gpu.renderer(pixels);
                (gpu.picture(&mut r, scattered(600, copies(tall, wind), material.clone(), light), &programs), r.stats.clustered, r.stats.clustered_shadows)
            };
            let ((whole, ..), (cut, by, shadows)) = (of(None), of(Some(0.25)));
            let (near, holes) = compared(&whole, &cut);
            eprintln!("{name}, tall {tall}, wind {wind}: {near:.1} dB, {holes} holes, {shadows} casters");
            // Bent as much, more of them has to be fine in a map than a buffer of this device holds.
            assert!(by == 1 && (shadows > 0 || wind > 0.5), "{name} is drawn whole");
            assert!(holes == 0 && near > 34.0, "{name}, tall {tall}, wind {wind}: {near} dB, {holes} holes");
        }
    }
}

/// Scripts by their kind, each under its place from 3 on, and what uses them.
fn scripts(gpu: &Gpu, sources: &[(u32, &str)]) -> (Programs3D, Vec<ShaderUse>) {
    let compiled = |(kind, source): &(u32, &str)| Rc::new(Program3D::new(&gpu.device, ms_renderer::user_shader::compile(*kind, source).unwrap().program(*kind)));
    let ids = 3..3 + sources.len() as u32;
    (ids.clone().zip(sources.iter().map(compiled)).collect(), ids.map(|program| ShaderUse { program, time: 0.0, params: Vec::new(), textures: Vec::new(), buffers: Vec::new() }).collect())
}

const STEPPED: &str = "fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f {\n    let lit = max(dot(s.normal, l.direction), 0.0) * l.shadow;\n    return s.color * l.color * mix(lit, smoothstep(0.2, 0.6, lit), 0.5) * (0.8 + 0.2 * sin(in.local.y * 6.0));\n}\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {\n    return s.color * around * vec3f(0.6, 0.7, 1.0);\n}";
const SWELLING: &str = "fn surface(in: SurfaceIn) -> Surface {\n    var s = new_surface(in);\n    s.color *= 0.7 + 0.3 * sin(in.local * 6.0);\n    return s;\n}\nfn vertex(in: VertexIn) -> Vertex {\n    var v = new_vertex(in);\n    v.position += in.normal * 0.03 * sin(in.position.y * 9.0);\n    return v;\n}";
const SHADED: &str = "fn shade(in: SurfaceIn) -> vec4f {\n    return vec4f(0.5 + 0.5 * in.normal, 1.0);\n}";
const WARM: &str = "fn light(in: LightIn) -> Light {\n    var o = new_light(in);\n    o.color *= mix(vec3f(1.0, 0.4, 0.2), vec3f(1.0), smoothstep(-1.0, 1.0, in.world.y));\n    return o;\n}";

#[test]
fn clusters_take_light_as_it_is_written() {
    use ms_render3d::programs::{KIND_LIGHT, KIND_LIGHTING, KIND_SURFACE};
    let Some(gpu) = gpu() else { return };
    let (programs, uses) = scripts(&gpu, &[(KIND_LIGHTING, STEPPED), (KIND_SURFACE, SWELLING), (KIND_LIGHT, WARM), (KIND_SURFACE, SHADED)]);
    let written = |m: MaterialDesc| MaterialDesc { lighting: Some(uses[0].clone()), ..m };
    let surface = |at: usize, reach| MaterialDesc { surface: Some(SurfaceDesc { shader: uses[at].clone(), mirror: false, reach, steps: 0, volume: false }), ..lit() };
    let edge = StackLayer { mask: LayerMask { place: LayerWhere::Edges, spread: 0.5, width: 0.05, softness: 0.3, ..Default::default() }, strength: 1.0, whole: true, material: Box::new(MaterialDesc { color: Vec3::ONE, ..lit() }), ..Default::default() };
    let on = |m: MaterialDesc| on_a_floor(m, LightKind::Directional);
    let mut warm = on(written(lit()));
    warm.lights[0].script = Some(uses[2].clone());
    // What reads the light beside the picture draws it by the renderer's own shader.
    let mut indirect = on(written(lit()));
    indirect.settings.indirect = Some(IndirectDesc { reach: 0.0, own_reach: 1.0, strength: 1.0, bounce: 1.0, rays: false });
    let copies = CopiesDesc { set: 5, error: 0.0, simpler: 0.0, base: -1.0, height: 2.0, high: 0.7, fine: 0.05, tall: false, blades: 0.0, grow: 1.0, wind: WindDesc { way: 30.0, strength: 0.0, speed: 2.0, gust: 5.0, time: 1.3 } };
    for (name, scene, least) in [
        ("lighting", on(written(lit())), 38.0),
        ("lighting on a surface that moves", on(written(surface(1, 0.03))), 38.0),
        ("lighting on layers", on(written(MaterialDesc { layers: vec![edge], ..lit() })), 38.0),
        ("a light", warm, 38.0),
        ("a colour of its own", on(surface(3, 0.0)), 38.0),
        ("indirect", indirect, 38.0),
        ("scattered", scattered(600, copies, written(lit()), LightKind::Directional), 34.0),
    ] {
        let of = |pixels, scene: &Scene| {
            let mut r = gpu.renderer(pixels);
            (gpu.picture(&mut r, scene.clone(), &programs), r.stats.clustered)
        };
        let mut plain = scene.clone();
        plain.lights[0].script = None;
        plain.draws.iter_mut().flat_map(|d| &mut d.materials).for_each(|m| (m.lighting, m.surface) = (None, None));
        let ((whole, _), (cut, by), (unwritten, _)) = (of(None, &scene), of(Some(0.25), &scene), of(None, &plain));
        let (near, holes) = compared(&whole, &cut);
        eprintln!("{name}: {near:.1} dB, {holes} holes, {by} by clusters");
        assert!(by > 0, "{name} is drawn whole");
        assert!(compared(&whole, &unwritten).0 < 34.0, "{name}: the script is not in the picture");
        assert!(holes == 0 && near > least, "{name}: {near} dB, {holes} holes");
    }
}

/// The smears are drawn by the clusters the picture is, whichever program draws those.
#[test]
fn what_moves_is_smeared_by_its_clusters() {
    use ms_render3d::programs::{KIND_LIGHTING, KIND_SURFACE};
    let Some(gpu) = gpu() else { return };
    let (programs, uses) = scripts(&gpu, &[(KIND_LIGHTING, STEPPED), (KIND_SURFACE, SWELLING), (KIND_SURFACE, SHADED)]);
    let surface = |at: usize, reach| MaterialDesc { surface: Some(SurfaceDesc { shader: uses[at].clone(), mirror: false, reach, steps: 0, volume: false }), ..lit() };
    let written = MaterialDesc { lighting: Some(uses[0].clone()), ..lit() };
    let on = |m: MaterialDesc| on_a_floor(m, LightKind::Directional);
    let copies = CopiesDesc { set: 5, error: 0.0, simpler: 0.0, base: -1.0, height: 2.0, high: 0.7, fine: 0.05, tall: false, blades: 0.0, grow: 1.0, wind: WindDesc { way: 30.0, strength: 0.0, speed: 2.0, gust: 5.0, time: 1.3 } };
    for (name, scene) in [
        ("lit", on(lit())),
        ("cut out", on(MaterialDesc { alpha_test: 0.5, ..lit() })),
        ("a surface that moves", on(surface(1, 0.03))),
        ("a colour of its own", on(surface(2, 0.0))),
        ("a written lighting", on(written)),
        ("scattered", scattered(600, copies, lit(), LightKind::Directional)),
    ] {
        let of = |pixels, moves: bool| {
            let mut scene = scene.clone();
            if moves {
                let blur = MotionBlur { amount: 1.0, x: 1.0, y: 1.0, phase: 0.0 };
                scene.motion = Some(MotionDesc { blur, camera: None, moves: vec![Movement { back: Mat4::from_translation(Vec3::new(0.3, 0.1, 0.0)), blur }], ghosts: None });
                scene.draws[0].motion = 1;
            }
            let mut r = gpu.renderer(pixels);
            (gpu.picture(&mut r, scene, &programs), r.stats.clustered)
        };
        let ((still, _), (whole, _)) = (of(None, false), of(None, true));
        let smeared = compared(&still, &whole).0;
        for pixels in [0.25, 4.0] {
            let ((cut, by), (sharp, _)) = (of(Some(pixels), true), of(Some(pixels), false));
            let (near, unsmeared) = (compared(&whole, &cut).0, compared(&still, &sharp).0);
            eprintln!("{name} at {pixels}: {near:.1} dB smeared, {unsmeared:.1} dB still; {smeared:.1} dB from one to the other");
            assert!(by > 0 && smeared < 34.0, "{name}: {by} by clusters, {smeared} dB smeared");
            assert!(near > if pixels < 1.0 { 38.0 } else { unsmeared }, "{name} at {pixels}: {near} dB, {unsmeared} dB still");
        }
    }
}

/// What a grid of a script has of the scene, what a pass over the picture asks of it, whom a light is for, and heights each pixel looks for.
#[test]
fn what_scripts_ask_of_a_scene_is_told_by_its_clusters() {
    use ms_render3d::programs::{KIND_POST, KIND_SCENE, KIND_SURFACE};
    let Some(gpu) = gpu() else { return };
    const GRID: &str = "\u{1}tex\u{1f}shapes\u{1f}2d\u{1f}1\u{2}fn post(in: PostIn) -> vec4f { return vec4f(sample_shapes(in.uv).rgb, 1.0); }";
    let asks = |of: &str| format!("fn post(in: PostIn) -> vec4f {{ {of} }}");
    let normal = asks("return vec4f(in.normal * 0.5 + 0.5, 1.0);");
    let object = asks("let i = f32(in.object); return vec4f(fract(i * vec3f(0.381, 0.618, 0.273)), 1.0);");
    let motion = asks("return vec4f(0.5 + in.motion * 8.0, 0.5, 1.0);");
    let (programs, uses) = scripts(&gpu, &[(KIND_POST, GRID), (KIND_POST, &normal), (KIND_POST, &object), (KIND_POST, &motion), (KIND_SURFACE, SWELLING)]);
    let sun = |m: MaterialDesc| on_a_floor(m, LightKind::Directional);
    let post = |mut s: Scene, at: usize| {
        s.settings.post = vec![PostDesc::Shader(uses[at].clone())];
        s
    };
    let grid = |s: Scene, size: [u32; 3], material: Option<MaterialDesc>| {
        let mut s = post(s, 0);
        let PostDesc::Shader(shown) = &mut s.settings.post[0] else { unreachable!() };
        shown.textures = vec![TextureUse::Gpu { at: ResourceRef { program: 1, resource: 0 }, sampler: 0 }];
        let of = SceneUse { ops: Some(vec![0]), material };
        let pass = PassDesc { kind: KIND_SCENE, program: 0, over: Over::Resource(0), repeat: 1, params: Vec::new(), inputs: Vec::new(), draw: None, scene: Some(Box::new(of)) };
        s.programs = vec![GpuProgramDesc { slot: 1, resources: vec![ResourceDesc::Grid { size, three_d: false, format: 0 }], textures: Vec::new(), buffers: Vec::new(), surfaces: Vec::new(), init: Vec::new(), passes: vec![pass], time: 0.0, step: 0.0, checkpoint: 1, target: 0, seed: 0.0 }];
        s
    };
    let swelling = MaterialDesc { surface: Some(SurfaceDesc { shader: uses[4].clone(), mirror: false, reach: 0.03, steps: 0, volume: false }), ..lit() };
    let moving = |mut s: Scene| {
        let blur = MotionBlur { amount: 0.0, x: 1.0, y: 1.0, phase: 0.0 };
        s.motion = Some(MotionDesc { blur, camera: None, moves: vec![Movement { back: Mat4::from_translation(Vec3::new(0.3, 0.1, 0.0)), blur }], ghosts: None });
        s.draws[0].motion = 1;
        s
    };
    let lit_by = |op: u32| {
        let mut s = sun(lit());
        s.lights[0].only = Some(Arc::new(vec![op]));
        s
    };
    let sunk = MaterialDesc { noise: Noises { of: [None, None, None, Some([4.0, 2.0, 1.0, 0.0])], ..Default::default() }, relief: Relief { height: 0.05, by_pixels: true, ..Default::default() }, ..lit() };
    for (name, scene, least) in [
        ("a grid", grid(sun(lit()), [0, 0, 1], None), 38.0),
        ("half a grid", grid(sun(lit()), [W / 2, H / 2, 1], None), 38.0),
        ("a grid in one material", grid(sun(swelling.clone()), [0, 0, 1], Some(MaterialDesc { color: Vec3::new(0.2, 0.9, 0.4), ..lit() })), 38.0),
        ("a grid of a script's", grid(sun(swelling.clone()), [0, 0, 1], None), 38.0),
        ("which way it faces", post(sun(lit()), 1), 34.0),
        ("which way a script's faces", post(sun(swelling), 1), 34.0),
        ("whose it is", post(sun(lit()), 2), 30.0),
        ("how far it moved", post(moving(sun(lit())), 3), 34.0),
        ("a light for it", lit_by(0), 38.0),
        ("a light for others", lit_by(1), 38.0),
        ("heights by pixels", sun(sunk), 34.0),
    ] {
        let of = |pixels| {
            let mut r = gpu.renderer(pixels);
            (gpu.picture(&mut r, scene.clone(), &programs), r.stats.clustered)
        };
        let ((whole, _), (cut, by), (coarse, _)) = (of(None), of(Some(0.25)), of(Some(8.0)));
        let ((near, _), far) = (compared(&whole, &cut), compared(&whole, &coarse).0);
        eprintln!("{name}: {near:.1} dB, {far:.1} dB at 8 pixels, {by} by clusters");
        assert!(by > 0, "{name} is drawn whole");
        assert!(near > least, "{name}: {near} dB");
        assert!(far < near - 3.0, "{name}: {far} dB at 8 pixels");
    }
}

/// A stage reads eight buffers, seven or six of which are a cluster's and one is every script's: what brings more is drawn whole.
#[test]
fn scripts_with_buffers_of_their_own_leave_room_for_clusters_or_go_without() {
    use ms_render3d::programs::{KIND_KERNEL, KIND_LIGHT, KIND_LIGHTING, KIND_SURFACE};
    let Some(gpu) = gpu() else { return };
    let source = |names: &[&str], body: &str| format!("\u{1}{}\u{2}{body}", names.iter().map(|n| format!("buf\u{1f}{n}\u{1f}f32")).collect::<Vec<_>>().join("\u{1e}"));
    let surface = source(&["a"], "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color *= a[0]; return s; }");
    let shade = source(&["a", "b"], "fn shade(in: SurfaceIn) -> vec4f { return vec4f((0.5 + 0.5 * in.normal) * a[0] * b[1], 1.0); }");
    let light = source(&["a"], "fn light(in: LightIn) -> Light { var o = new_light(in); o.color *= a[0]; return o; }");
    let lighting = source(&["a"], "fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * max(dot(s.normal, l.direction), 0.0) * a[0]; }");
    let filled = "\u{1}state\u{1f}cells\u{1f}f32\u{2}@compute @workgroup_size(2) fn fill(@builtin(global_invocation_id) at: vec3u) { cells[at.x] = 0.9 - 0.1 * f32(at.x); }";
    let (programs, mut uses) = scripts(&gpu, &[(KIND_SURFACE, &surface), (KIND_SURFACE, &shade), (KIND_LIGHT, &light), (KIND_LIGHTING, &lighting), (KIND_KERNEL, filled)]);
    let at = Some(ResourceRef { program: 1, resource: 0 });
    uses.iter_mut().zip([1, 2, 1, 1]).for_each(|(u, n)| u.buffers = vec![at; n]);
    let made = |k: usize| MaterialDesc { surface: Some(SurfaceDesc { shader: uses[k].clone(), mirror: false, reach: 0.0, steps: 0, volume: false }), ..lit() };
    let mut by_light = on_a_floor(made(1), LightKind::Directional);
    by_light.lights[0].script = Some(uses[2].clone());
    let mut plain = on_a_floor(lit(), LightKind::Directional);
    plain.lights[0].script = Some(uses[2].clone());
    for (name, mut scene, clustered) in [
        ("a surface", on_a_floor(made(0), LightKind::Directional), false),
        ("a colour of its own", on_a_floor(made(1), LightKind::Directional), true),
        ("and a light", by_light, true),
        ("a light", plain, false),
        ("a lighting", on_a_floor(MaterialDesc { lighting: Some(uses[3].clone()), ..lit() }, LightKind::Directional), false),
    ] {
        let fill = PassDesc { kind: KIND_KERNEL, program: uses[4].program, over: Over::Groups([1; 3]), repeat: 1, params: vec![Vec::new()], inputs: vec![PassInput::Own(0)], draw: None, scene: None };
        scene.programs = vec![GpuProgramDesc { slot: 1, resources: vec![ResourceDesc::Buffer { count: 2, init: Vec::new() }], textures: Vec::new(), buffers: Vec::new(), surfaces: Vec::new(), init: Vec::new(), passes: vec![fill], time: 0.0, step: 0.0, checkpoint: 1, target: 0, seed: 0.0 }];
        let of = |pixels| {
            let mut r = gpu.renderer(pixels);
            (gpu.picture(&mut r, scene.clone(), &programs), r.stats.clustered)
        };
        let ((whole, _), (cut, by)) = (of(None), of(Some(0.25)));
        assert!(whole.chunks(4).filter(|p| p[3] == 255).count() > 20_000, "{name} isn't there");
        assert_eq!(by > 0, clustered, "{name}");
        assert!(compared(&whole, &cut).0 > 38.0, "{name}");
    }
}

#[test]
fn lines_and_what_is_refilled_are_drawn_whole() {
    let Some(gpu) = gpu() else { return };
    let none = Programs3D::default();
    let coil = (0..12_000).flat_map(|i| { let a = i as f32 * 0.05; [a.cos(), i as f32 / 6000.0 - 1.0, a.sin()] }).collect();
    let line = ms_render3d::lines::LineDesc { solid: true, width: 0.02, ..Default::default() };
    let mut coiled = on_a_floor(lit(), LightKind::Directional);
    coiled.geometry_defs[0].1 = GeometryDesc::Buffer(BufferDesc { positions: coil, stays: true, ..Default::default() });
    coiled.draws[0].geometry = GeometryDesc::Line { source: Box::new(GeometryDesc::Ref(7)), line };
    let mut r = gpu.renderer(Some(0.25));
    let picture = gpu.picture(&mut r, coiled.clone(), &none);
    assert!(r.stats.triangles > 4_000_000, "{} triangles", r.stats.triangles);
    assert_eq!((r.stats.clustered, r.stats.clustered_shadows), (0, 0));
    assert!(picture == gpu.picture(&mut gpu.renderer(None), coiled, &none));

    // The same ball, then with its vertices elsewhere.
    let mut r = gpu.renderer(Some(0.25));
    let first = scene(lit(), 0.4, CameraKind::Perspective);
    gpu.picture(&mut r, first.clone(), &none);
    assert_eq!(r.stats.clustered, 1);
    let lower = BufferDesc { positions: ball().positions.chunks(3).flat_map(|p| [p[0], p[1] * 0.7, p[2]]).collect(), ..ball() };
    let refilled = |defs| Scene { geometry_defs: defs, geometry_refs: vec![9], draws: vec![Draw { geometry: GeometryDesc::Ref(9), ..first.draws[0].clone() }], ..first.clone() };
    let picture = gpu.picture(&mut r, refilled(vec![(9, GeometryDesc::Moved { of: 7, positions: lower.positions.clone(), normals: None })]), &none);
    assert_eq!(r.stats.clustered, 0);
    assert_eq!(r.cluster_bytes(), 0, "the clusters of what it was are let go");
    assert!(picture == gpu.picture(&mut gpu.renderer(None), refilled(vec![(9, GeometryDesc::Buffer(lower))]), &none));
}

#[test]
fn a_frame_hangs_on_its_view_alone() {
    let Some(gpu) = gpu() else { return };
    let mut r = gpu.renderer(Some(0.5));
    let mut at = |orbit: f32| gpu.picture(&mut r, scene(lit(), orbit, CameraKind::Perspective), &Programs3D::default());
    let first = at(0.3);
    let other = at(2.0);
    assert!(first != other);
    assert!(at(0.3) == first);
    let mut fresh = gpu.renderer(Some(0.5));
    assert!(gpu.picture(&mut fresh, scene(lit(), 0.3, CameraKind::Perspective), &Programs3D::default()) == first);
}

/// What a worker sends back.
fn made(w: &ms_render3d::WantedClusters) -> Vec<u32> {
    let m = ms_clusters::Mesh { positions: &w.mesh.positions, normals: &w.mesh.normals, uvs: &w.mesh.uvs, colors: w.mesh.colors.as_deref().unwrap_or(&[]), indices: w.mesh.indices.as_ref().unwrap(), part: w.part() };
    assert_eq!(ms_clusters::pack::key(&m), w.key);
    ms_clusters::pack::pack(&m, &ms_clusters::build(&m, 6))
}

#[test]
fn clusters_that_came_with_a_file_are_taken() {
    let Some(gpu) = gpu() else { return };
    let ball = ball();
    let indices = ball.indices.clone().unwrap();
    // Indices, and normals worked out.
    let mut words = vec![9, 8 | 16, ball.positions.len() as u32 / 3, indices.len() as u32];
    words.extend(ball.positions.iter().map(|v| v.to_bits()));
    words.extend(&indices);
    let own = ms_render3d::WantedClusters::of(&words).unwrap();
    assert!(ms_render3d::WantedClusters::of(&words[..100]).is_none());
    // One whose vertices may differ in their second uvs alone is drawn whole.
    let (first, corners) = words.split_at(4 + ball.positions.len());
    let mut twice = [first, &vec![0; ball.positions.len() / 3 * 2], corners].concat();
    twice[1] |= 256;
    assert!(ms_render3d::WantedClusters::of(&twice).is_none());
    let list = own.build();
    let pictures = [Some(list.clone()), Some(vec![1; 40]), None].map(|kept| {
        let mut shared = Shared3D::new(&gpu.device, &gpu.queue, FORMAT);
        shared.cluster_pixels = Some(0.25);
        shared.clusters_for_all = true;
        shared.clusters_by_host = false;
        if let Some(kept) = kept {
            shared.kept_clusters.borrow_mut().insert(own.key, std::rc::Rc::new(kept));
        }
        let mut r = gpu.renderer_with(shared);
        let mut scene = scene(lit(), 0.3, CameraKind::Perspective);
        scene.draws[0].geometry = GeometryDesc::Buffer(BufferDesc { positions: ball.positions.clone(), compute_normals: true, indices: ball.indices.clone(), stays: true, ..Default::default() });
        (gpu.picture(&mut r, scene, &Programs3D::default()), r.stats.clustered)
    });
    assert_eq!(pictures.each_ref().map(|p| p.1), [1, 0, 1]);
    assert!(pictures[0].0 == pictures[2].0);
}

#[test]
fn only_what_came_with_its_clusters_is_drawn_by_them_unasked() {
    let Some(gpu) = gpu() else { return };
    let none = Programs3D::default();
    let now = |prepared: bool| {
        let mut scene = scene(lit(), 0.3, CameraKind::Perspective);
        scene.geometry_defs[0].1 = GeometryDesc::Buffer(BufferDesc { prepared, ..ball() });
        scene
    };
    let whole = gpu.picture(&mut gpu.renderer(None), now(true), &none);
    let by_clusters = gpu.picture(&mut gpu.renderer(Some(0.25)), now(true), &none);
    for (prepared, expected) in [(false, &whole), (true, &by_clusters)] {
        let mut shared = Shared3D::new(&gpu.device, &gpu.queue, FORMAT);
        shared.cluster_pixels = Some(0.25);
        shared.clusters_by_host = false;
        let mut r = gpu.renderer_with(shared);
        assert!(gpu.picture(&mut r, now(prepared), &none) == *expected);
        assert_eq!(r.cluster_bytes() > 0, prepared);
        // Too few of them for it to pay.
        let mut few = now(prepared);
        few.draws[0].instances.truncate(20);
        gpu.picture(&mut r, few, &none);
        assert_eq!(r.stats.clustered, 0);
    }
}

#[test]
fn a_frame_waits_for_clusters() {
    let Some(gpu) = gpu() else { return };
    let none = Programs3D::default();
    let now = || scene(lit(), 0.3, CameraKind::Perspective);
    let whole = gpu.picture(&mut gpu.renderer(None), now(), &none);
    let by_clusters = gpu.picture(&mut gpu.renderer(Some(0.25)), now(), &none);
    assert!(whole != by_clusters);
    let mut r = gpu.renderer_of(Some(0.25), true);
    gpu.picture(&mut r, now(), &none);
    assert!(r.awaits_clusters());
    let wanted = r.wanted_clusters().unwrap();
    assert!(r.wanted_clusters().is_none(), "it is asked for once");
    gpu.picture(&mut r, now(), &none);
    assert!(r.awaits_clusters() && r.wanted_clusters().is_none());
    let list = made(&wanted);
    r.put_clusters(wanted.key, Some((list.len(), &mut |at| list[at].to_vec())));
    assert!(gpu.picture(&mut r, now(), &none) == by_clusters);
    assert!(!r.awaits_clusters());
    // What can't be had, or is no list of clusters, is drawn whole and never waited for.
    for list in [None, Some(vec![1u32; 40])] {
        let mut r = gpu.renderer_of(Some(0.25), true);
        gpu.picture(&mut r, now(), &none);
        let wanted = r.wanted_clusters().unwrap();
        match list {
            Some(l) => r.put_clusters(wanted.key, Some((l.len(), &mut |at| l[at].to_vec()))),
            None => r.put_clusters(wanted.key, None),
        };
        assert!(gpu.picture(&mut r, now(), &none) == whole);
        assert!(!r.awaits_clusters() && r.wanted_clusters().is_none());
    }
}
