//! Bounced light by rays (`shaders/bounced.wgsl`): spots on the surfaces, what they send and get, and the wide view's points lit by them.

use super::*;
use super::indirect::Indirect;
use super::rays::World;

/// How wide a spot is, of the picture's height: so many pixels at 1080p, and as wide in a smaller or larger picture.
const SPOT: f32 = 24.0 / 1080.0;
/// How often light goes from spot to spot before the picture gets it. Even: the last round is written where `gather` reads.
const ROUNDS: u32 = 8;
/// How often all spots are put down again where there were more than there is room for.
const AGAIN: u32 = 3;
/// As in shaders/bounced.wgsl.
const PLACES: u64 = 524_288;
const SPOT_WORDS: u64 = 753_664 + 131_072 * 5;
const RAYS: u64 = 65_536 * 256 + 32_768 * 64;
const COLOURED: u32 = 131_072;
const ROW: u32 = 512;
const ATLAS: (u32, u32) = (ROW * 2, COLOURED / ROW * 2);

pub(super) const COLOR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

const SEEN: u32 = 0;
const COARSE: u32 = 1;
const COLOURED_KIND: u32 = 2;

const STORAGE: wgpu::BufferUsages = wgpu::BufferUsages::STORAGE.union(wgpu::BufferUsages::COPY_DST);

/// What a frame's rays need of the GPU, kept while scenes have them.
#[derive(Default)]
pub(super) struct Rays {
    pub(super) world: World,
    spots: Option<Spots>,
    texels: Option<wgpu::Buffer>,
    tiles: Option<Tiles>,
}

struct Spots {
    table: wgpu::Buffer,
    counts: wgpu::Buffer,
    spots: wgpu::Buffer,
    ends: wgpu::Buffer,
    hits: wgpu::Buffer,
    args: wgpu::Buffer,
    again: wgpu::Buffer,
    frame: wgpu::Buffer,
    textures: [wgpu::Texture; 2],
    light: wgpu::TextureView,
    color: wgpu::TextureView,
}

/// Which squares of a picture of hits each thing is in (`shaders/tiles.wgsl`).
struct Tiles {
    things: u32,
    counts: wgpu::Buffer,
    pairs: wgpu::Buffer,
    corners: wgpu::Buffer,
    args: wgpu::Buffer,
}

pub(super) struct BouncedPasses {
    main: wgpu::BindGroupLayout,
    pictures: wgpu::BindGroupLayout,
    args: wgpu::BindGroupLayout,
    tiles: wgpu::BindGroupLayout,
    module: wgpu::ShaderModule,
    tiles_module: wgpu::ShaderModule,
    made: RefCell<HashMap<(&'static str, u32, u32), wgpu::ComputePipeline>>,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct BouncedU {
    unproject: [[f32; 4]; 4],
    eye: [f32; 4],
    forward: [f32; 4],
    up: [f32; 4],
    area: [u32; 4],
    around: [[f32; 4]; 3],
    env: [f32; 4],
    env_turn: [[f32; 4]; 3],
    asked: [f32; 4],
}

/// What the pictures of a frame's surroundings are, for the hits it shades.
pub(super) struct Sky<'a> {
    pub(super) shadow: &'a wgpu::TextureView,
    pub(super) view: &'a wgpu::TextureView,
    pub(super) around: Option<&'a environment::Surroundings>,
}

impl Rays {
    pub(super) fn destroy(&mut self) {
        self.world.destroy();
        if let Some(s) = self.spots.take() {
            [&s.table, &s.counts, &s.spots, &s.ends, &s.hits, &s.args, &s.again, &s.frame].into_iter().for_each(wgpu::Buffer::destroy);
            s.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.texels.take().iter().for_each(wgpu::Buffer::destroy);
        self.tiles.take().iter().for_each(Tiles::destroy);
    }
}

impl Tiles {
    fn destroy(&self) {
        [&self.counts, &self.pairs, &self.corners, &self.args].into_iter().for_each(wgpu::Buffer::destroy);
    }
}

const BOUNCED_WGSL: &str = concat!(include_str!("../shaders/bounced.wgsl"), include_str!("../shaders/mesh/trace.wgsl"));
const TILES_WGSL: &str = include_str!("../shaders/tiles.wgsl");

impl BouncedPasses {
    fn new(device: &wgpu::Device) -> BouncedPasses {
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::COMPUTE, ty, count: None };
        let words = |binding, read_only| entry(binding, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None });
        let uniform = entry(0, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None });
        let picture = |binding| entry(binding, wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false });
        let written = |binding| entry(binding, wgpu::BindingType::StorageTexture { access: wgpu::StorageTextureAccess::WriteOnly, format: HDR_FORMAT, view_dimension: wgpu::TextureViewDimension::D2 });
        let layout = |label, entries: &[_]| device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some(label), entries });
        BouncedPasses {
            main: layout("r3d-bounced", &[uniform, words(1, true), words(2, false), words(3, false), words(4, false), words(5, false), words(6, false)]),
            pictures: layout("r3d-bounced-pictures", &[picture(0), picture(1), entry(2, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering)), picture(3), picture(4), written(5), written(6), words(7, false)]),
            args: layout("r3d-bounced-args", &[words(0, false)]),
            tiles: layout("r3d-tiles", &[uniform, words(1, true), words(2, false), words(3, false), words(4, false), words(5, true)]),
            module: crate::programs::module_of(device, "r3d-bounced", BOUNCED_WGSL.into()),
            tiles_module: crate::programs::module_of(device, "r3d-tiles", TILES_WGSL.into()),
            made: Default::default(),
        }
    }

    /// The pass `entry`, for spots of a `kind`, in a round that is `odd` or not.
    fn pass(&self, device: &wgpu::Device, entry: &'static str, kind: u32, odd: u32) -> wgpu::ComputePipeline {
        self.made
            .borrow_mut()
            .entry((entry, kind, odd))
            .or_insert_with(|| {
                let tiles = matches!(entry, "sort_spots" | "sum" | "lay");
                let layouts: &[Option<&wgpu::BindGroupLayout>] = match entry {
                    "sum" => &[Some(&self.tiles), Some(&self.args)],
                    _ if tiles => &[Some(&self.tiles)],
                    "next" | "fit" => &[Some(&self.main), None, Some(&self.args)],
                    "every" | "wipe" => &[Some(&self.main)],
                    _ => &[Some(&self.main), Some(&self.pictures)],
                };
                let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(entry), bind_group_layouts: layouts, immediate_size: 0 });
                let constants: &[(&str, f64)] = if tiles { &[] } else { &[("KIND", kind as f64), ("ODD", odd as f64)] };
                device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                    label: Some(entry),
                    layout: Some(&layout),
                    module: if tiles { &self.tiles_module } else { &self.module },
                    entry_point: Some(entry),
                    compilation_options: wgpu::PipelineCompilationOptions { constants, ..Default::default() },
                    cache: None,
                })
            })
            .clone()
    }
}

impl Shared3D {
    pub(super) fn bounced(&self) -> &BouncedPasses {
        self.bounced.get_or_init(|| BouncedPasses::new(&self.device))
    }
}

/// A frame's bind groups for the passes over spots.
struct Bound {
    main: wgpu::BindGroup,
    pictures: wgpu::BindGroup,
    args: wgpu::BindGroup,
    again: wgpu::BindGroup,
}

/// How a pass is handed out: over so many groups, a group to each spot that is new, or one to each sixty-four.
#[derive(Clone, Copy)]
enum Over {
    All(u32, u32),
    Each,
    Many,
    /// Only where spots are put down again: those that wipe a table, those that go over the picture.
    Wipe,
    Look,
}

impl Renderer3D {
    /// Writes what rays go through, where the scene asks for any. False where it doesn't, or this GPU can't: then light is found as
    /// it is without, and `issues` says so.
    pub(super) fn raised(&mut self, rays: &mut Rays, settings: &Settings, draws: &Draws, scene: &Scene, placed: &[draws::Placed]) -> bool {
        if !settings.indirect.as_ref().is_some_and(|i| i.rays && i.strength > 0.0) {
            // Nothing is kept for a scene that has none.
            rays.destroy();
            return false;
        }
        let limits = self.device.limits();
        let why = if limits.max_storage_buffers_per_shader_stage < 8 || limits.max_compute_workgroups_per_dimension == 0 {
            "this GPU can't send rays"
        } else if self.raise_world(&mut rays.world, draws, scene, placed) {
            return true;
        } else {
            "the scene is too large for this GPU's memory for them"
        };
        self.issues.push(format!("`rays`: {why}, so light is found without them and the picture is another one"));
        false
    }

    /// Lights the wide view's points by rays: its shape is drawn already.
    pub(super) fn draw_bounced(&self, rays: &mut Rays, enc: &mut Recorder, f: &Frame, frame: &FrameU, wide_frame: &FrameU, eye: &Eye, asked: &Indirect, view: &WideView, sky: &Sky) {
        let wide = self.wide.as_ref().unwrap();
        self.make_spots(rays, f.draws.uniforms.len() as u32, view);
        let Rays { world, spots: Some(s), texels: Some(texels), tiles: Some(tiles) } = &*rays else { return };
        let Some(world) = world.buffer() else { return };
        let area = view.inner();
        let unproject = (Mat4::from_cols_array_2d(&wide_frame.proj) * eye.view).inverse();
        let u = BouncedU {
            unproject: mat(unproject),
            eye: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
            forward: v4(-eye.world.z_axis.truncate().normalize(), SPOT * 2.0 / eye.proj.y_axis.y.abs()),
            up: v4(eye.world.y_axis.truncate().normalize(), 0.0),
            area,
            around: around(frame),
            env: frame.env,
            env_turn: frame.env_turn,
            asked: [asked.bounce, asked.strength, 0.0, 0.0],
        };
        let u = self.scratch.push(bytemuck::bytes_of(&u));
        let passes = self.shared.bounced();
        let group = |label: &str, layout: &wgpu::BindGroupLayout, resources: &[wgpu::BindingResource]| {
            let entries: Vec<_> = resources.iter().zip(0..).map(|(r, binding)| wgpu::BindGroupEntry { binding, resource: r.clone() }).collect();
            self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout, entries: &entries })
        };
        use wgpu::BindingResource::{Sampler, TextureView};
        let whole = wgpu::Buffer::as_entire_binding;
        let bound = Bound {
            main: group("r3d-bounced", &passes.main, &[u.binding(), whole(world), whole(&s.table), whole(&s.counts), whole(&s.spots), whole(&s.ends), whole(texels)]),
            pictures: group("r3d-bounced", &passes.pictures, &[TextureView(&wide.layers[0]), TextureView(sky.view), Sampler(&self.shared.sky_sampler), TextureView(&s.light), TextureView(&s.color), TextureView(&wide.layers[2]), TextureView(&wide.layers[1]), whole(&s.hits)]),
            args: group("r3d-bounced", &passes.args, &[whole(&s.args)]),
            again: group("r3d-bounced", &passes.args, &[whole(&s.again)]),
        };
        for buffer in [&s.table, &s.counts, &tiles.counts] {
            enc.encoder.clear_buffer(buffer, 0, None);
        }

        let (one, picture) = (Over::All(1, 1), Over::All(area[2].div_ceil(8), area[3].div_ceil(8)));
        self.spot_pass(enc, "r3d-spots-look", s, &bound, |go| {
            for time in 0..=AGAIN {
                let (again, picture) = if time == 0 { (0, picture) } else { (1, Over::Look) };
                if time > 0 {
                    go("fit", SEEN, 0, one);
                    go("wipe", SEEN, 0, Over::Wipe);
                }
                go("look", SEEN, 0, picture);
                go("next", SEEN, again, one);
                go("stand", SEEN, 0, Over::Many);
                go("spread", SEEN, 0, Over::Many);
                go("next", SEEN, again, one);
                go("stand", SEEN, 0, Over::Many);
            }
        });
        for time in 0..=AGAIN {
            let again = (time > 0) as u32;
            self.spot_pass(enc, "r3d-spots-send", s, &bound, |go| {
                if time > 0 {
                    go("fit", COLOURED_KIND, 0, one);
                    go("wipe", COLOURED_KIND, 0, Over::Wipe);
                }
                go("every", SEEN, 0, one);
                go("next", SEEN, again, one);
                go("send", SEEN, 0, Over::Each);
            });
            self.spot_pass(enc, "r3d-spots-further", s, &bound, |go| {
                for _ in 0..2 {
                    go("next", COLOURED_KIND, again, one);
                    go("stand_coloured", COLOURED_KIND, 0, Over::Many);
                    go("next", COARSE, again, one);
                    go("stand", COARSE, 0, Over::Many);
                    go("send", COARSE, 0, Over::Each);
                }
                go("next", COLOURED_KIND, again, one);
                go("stand_coloured", COLOURED_KIND, 0, Over::Many);
            });
        }

        self.colour_spots(enc, f, frame, world, s, tiles, sky);

        self.spot_pass(enc, "r3d-spots-light", s, &bound, |go| {
            go("every", COLOURED_KIND, 0, Over::All(1, 1));
            go("next", COLOURED_KIND, 0, Over::All(1, 1));
            go("join", COLOURED_KIND, 0, Over::Many);
            go("colour", COLOURED_KIND, 0, Over::Many);
            go("every", COARSE, 0, Over::All(1, 1));
            go("next", COARSE, 0, Over::All(1, 1));
            for round in 0..ROUNDS {
                go("bounce", COARSE, round % 2, Over::Many);
            }
        });
        self.spot_pass(enc, "r3d-spots-gather", s, &bound, |go| {
            go("every", SEEN, 0, Over::All(1, 1));
            go("next", SEEN, 0, Over::All(1, 1));
            go("gather", SEEN, 0, Over::Many);
            go("blend", SEEN, 0, Over::Many);
            go("show", SEEN, 0, picture);
        });
    }

    fn spot_pass(&self, enc: &mut Recorder, label: &str, s: &Spots, bound: &Bound, passes: impl FnOnce(&mut dyn FnMut(&'static str, u32, u32, Over))) {
        let made = self.shared.bounced();
        let mut pass = enc.compute(label);
        pass.set_bind_group(0, &bound.main, &[]);
        passes(&mut |entry, kind, odd, over| {
            pass.set_pipeline(&made.pass(&self.device, entry, kind, odd));
            // What says how often a pass runs can't be bound to be written while it does.
            let counts = match entry {
                "next" => Some(&bound.args),
                "fit" => Some(&bound.again),
                _ => None,
            };
            pass.set_bind_group(1, counts.is_none().then_some(&bound.pictures), &[]);
            pass.set_bind_group(2, counts, &[]);
            match over {
                Over::All(x, y) => pass.dispatch_workgroups(x, y, 1),
                Over::Each => pass.dispatch_workgroups_indirect(&s.args, 0),
                Over::Many => pass.dispatch_workgroups_indirect(&s.args, 12),
                Over::Wipe => pass.dispatch_workgroups_indirect(&s.again, 0),
                Over::Look => pass.dispatch_workgroups_indirect(&s.again, 12),
            }
        });
    }

    /// Each thing's own script says what the spots on it send.
    fn colour_spots(&self, enc: &mut Recorder, f: &Frame, frame: &FrameU, world: &wgpu::Buffer, s: &Spots, tiles: &Tiles, sky: &Sky) {
        let made = self.shared.bounced();
        let u = self.scratch.push(bytemuck::cast_slice(&[ATLAS.0, ATLAS.1, f.draws.uniforms.len() as u32, COLOURED]));
        let entries: Vec<_> = [&s.hits, &tiles.counts, &tiles.pairs, &tiles.corners, &s.counts].into_iter().zip(1..).map(|(b, binding)| wgpu::BindGroupEntry { binding, resource: b.as_entire_binding() }).chain([wgpu::BindGroupEntry { binding: 0, resource: u.binding() }]).collect();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-tiles"), layout: &made.tiles, entries: &entries });
        let sums = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-tiles"), layout: &made.args, entries: &[wgpu::BindGroupEntry { binding: 0, resource: tiles.args.as_entire_binding() }] });
        let mut pass = enc.compute("r3d-spots-sort");
        pass.set_bind_group(0, &group, &[]);
        pass.set_pipeline(&made.pass(&self.device, "sort_spots", 0, 0));
        pass.dispatch_workgroups(COLOURED / 64, 1, 1);
        pass.set_bind_group(1, &sums, &[]);
        pass.set_pipeline(&made.pass(&self.device, "sum", 0, 0));
        pass.dispatch_workgroups(1, 1, 1);
        pass.set_bind_group(1, None, &[]);
        pass.set_pipeline(&made.pass(&self.device, "lay", 0, 0));
        pass.dispatch_workgroups_indirect(&tiles.args, 0);
        drop(pass);

        self.queue.write_buffer(&s.frame, 0, bytemuck::bytes_of(&frame.of_hits(ATLAS, 2)));
        sky.around.iter().for_each(|a| a.light(enc, &s.frame));
        let sh = &self.shared;
        let frames = self.frame_group_of(&s.frame, sky.shadow, &sh.no_layers, &sh.far, sky.view, &sh.no_layers, Some([world, &s.hits]));
        let into = |view| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store } });
        let mut pass = enc.render("r3d-spots-colour", &[into(&s.light), into(&s.color)], None);
        pass.set_bind_group(0, &frames, &[]);
        pass.set_vertex_buffer(0, tiles.corners.slice(..));
        for it in f.draws.opaque.iter().filter(|it| it.met()) {
            if self.bind_hit(&mut pass, f, it, true) {
                pass.draw_indirect(&tiles.args, 16 + it.uniform as u64 * 16);
            }
        }
    }

    fn make_spots(&self, rays: &mut Rays, things: u32, view: &WideView) {
        let make = |label, size: u64, usage| buffer(&self.device, label, size, usage);
        let texels = view.size.0 as u64 * view.size.1 as u64 * 16;
        if rays.texels.as_ref().is_none_or(|b| b.size() < texels) {
            rays.texels.replace(make("r3d-spot-texels", texels, STORAGE)).iter().for_each(wgpu::Buffer::destroy);
        }
        if rays.tiles.as_ref().is_none_or(|t| t.things < things) {
            let things = things.next_power_of_two();
            let old = rays.tiles.replace(Tiles {
                things,
                counts: make("r3d-tile-counts", (things as u64 + 1) * 4, STORAGE),
                pairs: make("r3d-tile-pairs", COLOURED as u64 * 8, STORAGE),
                corners: make("r3d-tile-corners", COLOURED as u64 * 24, STORAGE | wgpu::BufferUsages::VERTEX),
                args: make("r3d-tile-args", (things as u64 + 1) * 16, STORAGE | wgpu::BufferUsages::INDIRECT),
            });
            old.iter().for_each(Tiles::destroy);
        }
        rays.spots.get_or_insert_with(|| {
            let atlas = |label, format| {
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: ATLAS.0, height: ATLAS.1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
            };
            let textures = [atlas("r3d-spot-light", HDR_FORMAT), atlas("r3d-spot-color", COLOR_FORMAT)];
            let [light, color] = textures.each_ref().map(|t| t.create_view(&Default::default()));
            Spots {
                table: make("r3d-spot-table", PLACES * 12, STORAGE),
                counts: make("r3d-spot-counts", 64, STORAGE),
                spots: make("r3d-spots", SPOT_WORDS * 16, STORAGE),
                ends: make("r3d-spot-ends", RAYS * 4, STORAGE),
                hits: make("r3d-spot-hits", ATLAS.0 as u64 * ATLAS.1 as u64 * 32, STORAGE),
                args: make("r3d-spot-args", 24, STORAGE | wgpu::BufferUsages::INDIRECT),
                again: make("r3d-spot-again", 24, STORAGE | wgpu::BufferUsages::INDIRECT),
                frame: make("r3d-frame-hits", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                textures,
                light,
                color,
            }
        });
    }
}

impl FrameU {
    /// It as a picture of hits is drawn with, in squares so many pixels wide.
    pub(super) fn of_hits(&self, (w, h): (u32, u32), square: u32) -> FrameU {
        FrameU {
            viewport: [w as f32, h as f32, 1.0 / w as f32, 1.0 / h as f32],
            places: [-1.0, -1.0, -1.0, self.places[3]],
            reflections: [0.0; 4],
            wide: [-1.0, 0.0, 1.0, 1.0],
            rays: [0.0, square as f32, 0.0, 0.0],
            ..*self
        }
    }
}

/// What a white matt surface sends back of the scene's even lights and skies, by its normal: a row for each colour.
fn around(frame: &FrameU) -> [[f32; 4]; 3] {
    let mut rows = [[0.0f32; 4]; 3];
    let over = std::f32::consts::FRAC_1_PI;
    for (row, a) in rows.iter_mut().zip(frame.ambient) {
        row[3] = a * over;
    }
    for l in frame.lights.iter().take(frame.tone[3] as usize).filter(|l| l.info[0] == 1.0) {
        for (c, row) in rows.iter_mut().enumerate() {
            let (up, down) = (l.color[c] * over, l.ground[c] * over);
            (0..3).for_each(|i| row[i] += 0.5 * (up - down) * l.position[i]);
            row[3] += 0.5 * (up + down);
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_passes_are_sound() {
        crate::programs::validated(BOUNCED_WGSL);
        crate::programs::validated(TILES_WGSL);
    }

    #[test]
    fn a_hemisphere_light_is_told_by_the_normal() {
        let mut frame = FrameU::zeroed();
        frame.tone[3] = 1.0;
        frame.lights[0] = LightU { info: [1.0, -1.0, 0.0, 0.0], color: [2.0, 0.0, 0.0, 0.0], ground: [0.0, 1.0, 0.0, 0.0], position: [0.0, 1.0, 0.0, 0.0], ..Default::default() };
        let rows = around(&frame);
        let at = |n: Vec3| rows.map(|r| (Vec3::new(r[0], r[1], r[2]).dot(n) + r[3]) * std::f32::consts::PI);
        for (n, wanted) in [(Vec3::Y, [2.0, 0.0, 0.0]), (Vec3::NEG_Y, [0.0, 1.0, 0.0]), (Vec3::X, [1.0, 0.5, 0.0])] {
            at(n).iter().zip(wanted).for_each(|(a, b)| assert!((a - b).abs() < 1e-5, "{n}: {:?}", at(n)));
        }
    }
}
