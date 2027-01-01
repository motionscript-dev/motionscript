//! Bounced light by rays (`shaders/bounced.wgsl`): spots on the surfaces, what they send and get, and the wide view's points lit by them.

use super::*;
use super::indirect::Indirect;
use super::ray_passes::RayPass;
use super::rays::World;
use std::sync::atomic::{AtomicU8, Ordering::Relaxed};

/// How wide a spot is, of the picture's height: so many pixels at 1080p, and as wide in a smaller or larger picture.
const SPOT: f32 = 24.0 / 1080.0;
/// In a preview that asks for fewer rays.
const LARGE_SPOT: f32 = 2.0 * SPOT;
/// How often light goes from spot to spot before the picture gets it. Even: the last round is written where `gather` reads.
const ROUNDS: u32 = 8;
/// How often all spots are put down again where there were more than there is room for: three times larger, then not all (`fit`).
const AGAIN: u32 = 4;
/// As in shaders/bounced.wgsl.
const PLACES: u64 = 2_097_152;
const SPOT_WORDS: u64 = 819_200 + 131_072 * 5 + 1;
const RAYS: u64 = 65_536 * 256 + 32_768 * 64;
const COLOURED: u32 = 131_072;
const ROW: u32 = 512;
const ATLAS: (u32, u32) = (ROW * 2, COLOURED / ROW * 2);

pub(super) const COLOR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

const SEEN: u32 = 0;
const COARSE: u32 = 1;
const COLOURED_KIND: u32 = 2;

/// The passes over spots every frame takes: each with its spots and round (`spots`).
pub(super) const PASSES: [(&str, u32, u32); 29] = [
    ("fit", SEEN, 0), ("wipe", SEEN, 0), ("look", SEEN, 0), ("next", SEEN, 0), ("next", SEEN, 1), ("stand", SEEN, 0), ("spread", SEEN, 0), ("every", SEEN, 0),
    ("send", SEEN, 0), ("send", SEEN, 1), ("gather", SEEN, 0), ("blend", SEEN, 0), ("show", SEEN, 0),
    ("fit", COLOURED_KIND, 0), ("wipe", COLOURED_KIND, 0), ("next", COLOURED_KIND, 0), ("next", COLOURED_KIND, 1), ("stand_coloured", COLOURED_KIND, 0),
    ("every", COLOURED_KIND, 0), ("join", COLOURED_KIND, 0), ("colour", COLOURED_KIND, 0),
    ("next", COARSE, 0), ("next", COARSE, 1), ("stand", COARSE, 0), ("send", COARSE, 0), ("send", COARSE, 1), ("every", COARSE, 0), ("bounce", COARSE, 0), ("bounce", COARSE, 1),
];

const STORAGE: wgpu::BufferUsages = wgpu::BufferUsages::STORAGE.union(wgpu::BufferUsages::COPY_DST);

/// What a frame's rays need of the GPU, kept while scenes have them.
#[derive(Default)]
pub(super) struct Rays {
    pub(super) world: World,
    spots: Option<Spots>,
    texels: Option<wgpu::Buffer>,
    tiles: Option<Tiles>,
    pub(super) reflected: Option<reflected::Reflected>,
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
    told: Told,
}

/// Whether spots were left out for lack of room, which only the GPU knows: read when a host asks for issues.
struct Told {
    buffer: wgpu::Buffer,
    stage: Arc<AtomicU8>,
}

impl Told {
    const IDLE: u8 = 0;
    const WRITTEN: u8 = 1;
    const ASKED: u8 = 2;
    const THERE: u8 = 3;

    fn ask(&self, enc: &mut Recorder, counts: &wgpu::Buffer) {
        if self.stage.load(Relaxed) < Self::ASKED {
            enc.encoder.copy_buffer_to_buffer(counts, 48, &self.buffer, 0, Some(16));
            self.stage.store(Self::WRITTEN, Relaxed);
        }
    }

    /// Of a frame that was sent. In a browser the answer is there the next time.
    fn lost(&self, device: &wgpu::Device) -> bool {
        if self.stage.load(Relaxed) == Self::WRITTEN {
            self.stage.store(Self::ASKED, Relaxed);
            let stage = self.stage.clone();
            self.buffer.slice(..).map_async(wgpu::MapMode::Read, move |r| stage.store(if r.is_ok() { Self::THERE } else { Self::IDLE }, Relaxed));
            let _ = device.poll(wgpu::PollType::wait_indefinitely());
        }
        if self.stage.load(Relaxed) != Self::THERE {
            return false;
        }
        let lost = self.buffer.slice(..).get_mapped_range().is_ok_and(|data| data[..12].iter().any(|b| *b != 0));
        self.buffer.unmap();
        self.stage.store(Self::IDLE, Relaxed);
        lost
    }
}

/// Which squares of a picture of hits each thing is in (`shaders/tiles.wgsl`).
pub(super) struct Tiles {
    pub(super) things: u32,
    /// How many times a thing in a square.
    room: u32,
    counts: wgpu::Buffer,
    pairs: wgpu::Buffer,
    pub(super) corners: wgpu::Buffer,
    pub(super) args: wgpu::Buffer,
}

pub(super) struct BouncedPasses {
    main: wgpu::BindGroupLayout,
    pictures: wgpu::BindGroupLayout,
    far: wgpu::BindGroupLayout,
    args: wgpu::BindGroupLayout,
    tiles: wgpu::BindGroupLayout,
    module: Arc<Module>,
    tiles_module: Arc<Module>,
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
    /// What the GPU found wrong with the last frame.
    pub(super) fn issue(&self, device: &wgpu::Device) -> Option<String> {
        self.spots.as_ref().filter(|s| s.told.lost(device)).map(|_| "`rays`: this view shows more separate things than there is room to light one by one, so some take the light of what is beside them. Fewer things, or a picture of less of them, are lit right".into())
    }

    pub(super) fn destroy(&mut self) {
        self.world.destroy();
        if let Some(s) = self.spots.take() {
            [&s.table, &s.counts, &s.spots, &s.ends, &s.hits, &s.args, &s.again, &s.frame, &s.told.buffer].into_iter().for_each(wgpu::Buffer::destroy);
            s.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.texels.take().iter().for_each(wgpu::Buffer::destroy);
        self.tiles.take().iter().for_each(Tiles::destroy);
        self.reflected.take().iter().for_each(reflected::Reflected::destroy);
    }
}

impl Tiles {
    pub(super) fn new(device: &wgpu::Device, things: u32, room: u32) -> Tiles {
        let things = things.next_power_of_two();
        let make = |label, size: u64, usage| buffer(device, label, size, usage);
        Tiles {
            things,
            room,
            counts: make("r3d-tile-counts", (things as u64 + 1) * 4, STORAGE),
            pairs: make("r3d-tile-pairs", room as u64 * 8, STORAGE),
            corners: make("r3d-tile-corners", room as u64 * 24, STORAGE | wgpu::BufferUsages::VERTEX),
            args: make("r3d-tile-args", (things as u64 + 1) * 16, STORAGE | wgpu::BufferUsages::INDIRECT),
        }
    }

    pub(super) fn destroy(&self) {
        [&self.counts, &self.pairs, &self.corners, &self.args].into_iter().for_each(wgpu::Buffer::destroy);
    }
}

pub(super) const BOUNCED_WGSL: &str = concat!(include_str!("../shaders/bounced.wgsl"), include_str!("../shaders/mesh/trace.wgsl"));
pub(super) const TILES_WGSL: &str = bare!(include_str!("../shaders/tiles.wgsl"));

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
            far: layout("r3d-bounced-far", &[words(8, true), written(9), written(10), words(11, true)]),
            args: layout("r3d-bounced-args", &[words(0, false)]),
            tiles: layout("r3d-tiles", &[uniform, words(1, true), words(2, false), words(3, false), words(4, false), words(5, true)]),
            module: Module::of("r3d-bounced", || BOUNCED_WGSL.into()),
            tiles_module: Module::of("r3d-tiles", || TILES_WGSL.into()),
        }
    }

    pub(super) fn make(&self, device: &wgpu::Device, RayPass { entry, kind, odd }: RayPass) -> Making {
        match entry {
            "sum" => Working::of(device, &[Some(&self.tiles), Some(&self.args)], &self.tiles_module, entry, &[]),
            "sort_spots" | "sort_pixels" | "lay" => Working::of(device, &[Some(&self.tiles)], &self.tiles_module, entry, &[]),
            _ => {
                let groups: &[_] = match entry {
                    "next" | "fit" => &[Some(&self.main), None, Some(&self.args)],
                    "look_far" | "show_far" => &[Some(&self.main), Some(&self.far)],
                    "every" | "wipe" => &[Some(&self.main)],
                    _ => &[Some(&self.main), Some(&self.pictures)],
                };
                Working::of(device, groups, &self.module, entry, &[("KIND", kind as f64), ("ODD", odd as f64)])
            }
        }
    }
}

impl Shared3D {
    pub(super) fn bounced(&self) -> &BouncedPasses {
        self.bounced.get_or_init(|| BouncedPasses::new(&self.device))
    }
}

/// A frame's bind groups for the passes over spots.
pub(super) struct Bound {
    main: wgpu::BindGroup,
    pictures: wgpu::BindGroup,
    /// The same, to light what light goes through.
    through: Option<wgpu::BindGroup>,
    /// What reflections show.
    far: Vec<Far>,
    args: wgpu::BindGroup,
    again: wgpu::BindGroup,
}

struct Far {
    seen: reflected::Sight,
    /// Not the first ray of each pixel.
    again: bool,
    group: wgpu::BindGroup,
    squares: wgpu::Buffer,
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
    /// Over the squares of a picture of far things that have any.
    Far,
}

impl Renderer3D {
    /// Writes what rays go through, where the scene asks for any, or its `scripts` send their own. False where it doesn't, or this GPU can't: then light is found as
    /// it is without, and `issues` says so.
    pub(super) fn raised(&mut self, rays: &mut Rays, settings: &Settings, draws: &mut Draws, scene: &Scene, placed: &[draws::Placed], scripts: bool) -> bool {
        let asked = settings.lit_by_rays() || settings.mirrored_by_rays().is_some();
        if !asked && !scripts {
            // Nothing is kept for a scene that has none.
            rays.destroy();
            return false;
        }
        let limits = self.device.limits();
        let why = if limits.max_storage_buffers_per_shader_stage < 8 || limits.max_compute_workgroups_per_dimension == 0 {
            "this GPU can't send rays"
        } else if self.raise_world(&mut rays.world, draws, scene, placed, scripts) {
            return true;
        } else {
            "the scene is too large for this GPU's memory for them"
        };
        if asked {
            self.issues.push(format!("`rays`: {why}, so light and reflections are found without them and the picture is another one"));
        }
        if scripts {
            self.issues.push(format!("`trace`: {why}, so it meets nothing and the picture is another one"));
        }
        rays.destroy();
        false
    }

    /// Lights the wide view's points by rays: its shape is drawn already.
    pub(super) fn draw_bounced(&self, rays: &mut Rays, enc: &mut Recorder, f: &Frame, frame: &FrameU, wide_frame: &FrameU, eye: &Eye, settings: &Settings, asked: &Indirect, view: &WideView, sky: &Sky, far: Option<&reflected::Reflected>) -> Option<Bound> {
        let wide = self.wide.as_ref().unwrap();
        self.make_spots(rays, f.draws.uniforms.len() as u32, view);
        let layer = frame.rays[3] as usize;
        let Rays { world, spots: Some(s), texels: Some(texels), tiles: Some(tiles), .. } = &*rays else { return None };
        let world = world.buffer()?;
        let area = view.inner();
        let unproject = (Mat4::from_cols_array_2d(&wide_frame.proj) * eye.view).inverse();
        let spot = if settings.fewer_rays { LARGE_SPOT } else { SPOT };
        let u = BouncedU {
            unproject: mat(unproject),
            eye: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
            forward: v4(-eye.world.z_axis.truncate().normalize(), spot * 2.0 / eye.proj.y_axis.y.abs()),
            up: v4(eye.world.y_axis.truncate().normalize(), 0.0),
            area,
            around: around(frame),
            env: frame.env,
            env_turn: frame.env_turn,
            asked: [asked.bounce, asked.strength, if far.is_some() { 1.0 } else { 0.0 }, 0.0],
        };
        let u = self.scratch.push(bytemuck::bytes_of(&u));
        let passes = self.shared.bounced();
        let group = |label: &str, layout: &wgpu::BindGroupLayout, resources: &[wgpu::BindingResource]| {
            let entries: Vec<_> = resources.iter().zip(0..).map(|(r, binding)| wgpu::BindGroupEntry { binding, resource: r.clone() }).collect();
            self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout, entries: &entries })
        };
        use wgpu::BindingResource::{Sampler, TextureView};
        let whole = wgpu::Buffer::as_entire_binding;
        let pictures = |found: usize, sky_lit: usize| group("r3d-bounced", &passes.pictures, &[TextureView(&wide.layers[0]), TextureView(sky.view), Sampler(&self.shared.sky_sampler), TextureView(&s.light), TextureView(&s.color), TextureView(&wide.layers[found]), TextureView(&wide.layers[sky_lit]), whole(&s.hits)]);
        let bound = Bound {
            main: group("r3d-bounced", &passes.main, &[u.binding(), whole(world), whole(&s.table), whole(&s.counts), whole(&s.spots), whole(&s.ends), whole(texels)]),
            pictures: pictures(2, 1),
            through: (layer > 0).then(|| pictures(layer, layer + 1)),
            far: far.and_then(|r| Some((r, r.light()?))).into_iter().flat_map(|(r, light)| r.hits().map(move |(seen, again, hits, squares)| (seen, again, hits, squares, light))).map(|(seen, again, hits, squares, light)| {
                let entries = [(8, whole(hits)), (9, TextureView(&light.bounce)), (10, TextureView(&light.sky)), (11, whole(squares))].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
                let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-bounced-far"), layout: &passes.far, entries: &entries });
                Far { seen, again, group, squares: squares.clone() }
            }).collect(),
            args: group("r3d-bounced", &passes.args, &[whole(&s.args)]),
            again: group("r3d-bounced", &passes.args, &[whole(&s.again)]),
        };
        for buffer in [&s.table, &s.counts] {
            enc.encoder.clear_buffer(buffer, 0, None);
        }
        // How much larger they are (`larger`).
        enc.encoder.clear_buffer(&s.spots, (SPOT_WORDS - 1) * 16, None);

        let (one, picture) = (Over::All(1, 1), Over::All(area[2].div_ceil(8), area[3].div_ceil(8)));
        self.spot_pass(enc, "r3d-spots-look", s, &bound, |go| {
            for time in 0..=AGAIN {
                let (again, picture) = if time == 0 { (0, picture) } else { (1, Over::Look) };
                if time > 0 {
                    go("fit", SEEN, 0, one);
                    go("wipe", SEEN, 0, Over::Wipe);
                }
                go("look", SEEN, 0, picture);
                if layer > 0 {
                    go("look_through", SEEN, 0, picture);
                }
                for (k, _) in (0..).zip(&bound.far).filter(|(_, far)| !far.again) {
                    go("look_far", SEEN, k, picture);
                }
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
                go("send", SEEN, again, Over::Each);
            });
            self.spot_pass(enc, "r3d-spots-further", s, &bound, |go| {
                for _ in 0..2 {
                    go("next", COLOURED_KIND, again, one);
                    go("stand_coloured", COLOURED_KIND, 0, Over::Many);
                    go("next", COARSE, again, one);
                    go("stand", COARSE, 0, Over::Many);
                    go("send", COARSE, again, Over::Each);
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
            if layer > 0 {
                go("show_through", SEEN, 0, picture);
            }
        });
        s.told.ask(enc, &s.counts);
        Some(bound)
    }

    /// What lights where a picture's rays off smooth surfaces and through glass ended.
    pub(super) fn light_far(&self, rays: &Rays, enc: &mut Recorder, bound: &Bound, seen: reflected::Sight, again: bool) {
        if let (Some(s), Some(k)) = (&rays.spots, bound.far.iter().position(|far| (far.seen, far.again) == (seen, again))) {
            self.spot_pass(enc, "r3d-spots-far", s, bound, |go| go("show_far", SEEN, k as u32, Over::Far));
        }
    }

    fn spot_pass(&self, enc: &mut Recorder, label: &str, s: &Spots, bound: &Bound, passes: impl FnOnce(&mut dyn FnMut(&'static str, u32, u32, Over))) {
        let mut pass = enc.compute(label);
        pass.set_bind_group(0, &bound.main, &[]);
        passes(&mut |entry, kind, odd, over| {
            // Which of the pictures of far things, for what looks at one.
            let far = matches!(entry, "look_far" | "show_far").then(|| &bound.far[odd as usize]);
            let Some(pipeline) = self.ray_pass(entry, kind, if far.is_some() { 0 } else { odd }) else { return };
            pass.set_pipeline(&pipeline);
            // What says how often a pass runs can't be bound to be written while it does.
            let counts = match entry {
                "next" => Some(&bound.args),
                "fit" => Some(&bound.again),
                _ => None,
            };
            let pictures = match entry {
                "look_far" | "show_far" => far.map(|far| &far.group),
                "show_through" => bound.through.as_ref(),
                _ => Some(&bound.pictures),
            };
            pass.set_bind_group(1, pictures.filter(|_| counts.is_none()), &[]);
            pass.set_bind_group(2, counts, &[]);
            match over {
                Over::All(x, y) => pass.dispatch_workgroups(x, y, 1),
                Over::Each => pass.dispatch_workgroups_indirect(&s.args, 0),
                Over::Many => pass.dispatch_workgroups_indirect(&s.args, 12),
                Over::Wipe => pass.dispatch_workgroups_indirect(&s.again, 0),
                Over::Look => pass.dispatch_workgroups_indirect(&s.again, 12),
                Over::Far => far.iter().for_each(|far| pass.dispatch_workgroups_indirect(&far.squares, 0)),
            }
        });
    }

    /// Each thing's own script says what the spots on it send.
    fn colour_spots(&self, enc: &mut Recorder, f: &Frame, frame: &FrameU, world: &wgpu::Buffer, s: &Spots, tiles: &Tiles, sky: &Sky) {
        self.sort_hits(enc, "r3d-spots-sort", tiles, &s.hits, &s.counts, "sort_spots", ATLAS, f.draws.uniforms.len() as u32);
        self.queue.write_buffer(&s.frame, 0, bytemuck::bytes_of(&frame.of_hits(ATLAS, 2)));
        sky.around.iter().for_each(|a| a.light(enc, &s.frame));
        let sh = &self.shared;
        let frames = self.frame_group_of(&s.frame, sky.shadow, &sh.no_layers, &sh.far, sky.view, &sh.no_layers, Some([world, &s.hits]));
        let into = |view| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store } });
        let mut pass = enc.render("r3d-spots-colour", &[into(&s.light), into(&s.color)], None);
        pass.set_bind_group(0, &frames, &[]);
        pass.set_vertex_buffer(0, tiles.corners.slice(..));
        for it in f.draws.opaque.iter().filter(|it| it.met()) {
            if self.bind_hit(&mut pass, f, it, Into::HitMatt) {
                pass.draw_indirect(&tiles.args, 16 + it.uniform as u64 * 16);
            }
        }
    }

    /// Finds which squares of a picture of hits each of the `things` is in: `by`, a pass of `shaders/tiles.wgsl`, over the
    /// `spots`, or the squares, that there are.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn sort_hits(&self, enc: &mut Recorder, label: &str, tiles: &Tiles, hits: &wgpu::Buffer, spots: &wgpu::Buffer, by: &'static str, (w, h): (u32, u32), things: u32) {
        let made = self.shared.bounced();
        enc.encoder.clear_buffer(&tiles.counts, 0, None);
        let u = self.scratch.push(bytemuck::cast_slice(&[w, h, things, tiles.room]));
        let entries: Vec<_> = [hits, &tiles.counts, &tiles.pairs, &tiles.corners, spots].into_iter().zip(1..).map(|(b, binding)| wgpu::BindGroupEntry { binding, resource: b.as_entire_binding() }).chain([wgpu::BindGroupEntry { binding: 0, resource: u.binding() }]).collect();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout: &made.tiles, entries: &entries });
        let sums = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout: &made.args, entries: &[wgpu::BindGroupEntry { binding: 0, resource: tiles.args.as_entire_binding() }] });
        let [Some(sort), Some(sum), Some(lay)] = [by, "sum", "lay"].map(|entry| self.ray_pass(entry, 0, 0)) else { return };
        let mut pass = enc.compute(label);
        pass.set_bind_group(0, &group, &[]);
        pass.set_pipeline(&sort);
        if by == "sort_pixels" {
            pass.dispatch_workgroups_indirect(spots, 0);
        } else {
            pass.dispatch_workgroups(COLOURED / 64, 1, 1);
        }
        pass.set_bind_group(1, &sums, &[]);
        pass.set_pipeline(&sum);
        pass.dispatch_workgroups(1, 1, 1);
        pass.set_bind_group(1, None, &[]);
        pass.set_pipeline(&lay);
        pass.dispatch_workgroups_indirect(&tiles.args, 0);
    }

    fn make_spots(&self, rays: &mut Rays, things: u32, view: &WideView) {
        let make = |label, size: u64, usage| buffer(&self.device, label, size, usage);
        let texels = view.size.0 as u64 * view.size.1 as u64 * if rays.world.through { 32 } else { 16 };
        if rays.texels.as_ref().is_none_or(|b| b.size() < texels) {
            rays.texels.replace(make("r3d-spot-texels", texels, STORAGE)).iter().for_each(wgpu::Buffer::destroy);
        }
        if rays.tiles.as_ref().is_none_or(|t| t.things < things) {
            let old = rays.tiles.replace(Tiles::new(&self.device, things, COLOURED));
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
                counts: make("r3d-spot-counts", 80, STORAGE | wgpu::BufferUsages::COPY_SRC),
                spots: make("r3d-spots", SPOT_WORDS * 16, STORAGE),
                ends: make("r3d-spot-ends", RAYS * 4, STORAGE),
                hits: make("r3d-spot-hits", ATLAS.0 as u64 * ATLAS.1 as u64 * 32, STORAGE),
                args: make("r3d-spot-args", 24, STORAGE | wgpu::BufferUsages::INDIRECT),
                again: make("r3d-spot-again", 24, STORAGE | wgpu::BufferUsages::INDIRECT),
                frame: make("r3d-frame-hits", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                textures,
                light,
                color,
                told: Told { buffer: make("r3d-spots-told", 16, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST), stage: Default::default() },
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
            glass: [0.0; 4],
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
