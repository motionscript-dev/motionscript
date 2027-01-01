//! Reflections by rays (`shaders/reflected.wgsl`): which way smooth surfaces face, what the rays off them meet, shaded by its own
//! scripts, and that softened by how rough each surface is. So too what is seen through glass (`shaders/bent.wgsl`).

use super::bounced::Tiles;
use super::scene_passes::How;
use super::user::Laid;
use super::*;
use crate::passes::over_all;

/// Distance, roughness and normal: a half float has too few digits for the first.
pub(super) const FACING_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba32Float;
/// What rays are sent for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Sight {
    /// What the nearest glass reflects, and what is seen through it.
    Glass,
    Bent,
    /// What the solid scene's smooth surfaces reflect. Last, since smeared it ends where the others were drawn (`Told::shown_in`).
    Mirrored,
}

const EVERY: [Sight; 3] = [Sight::Glass, Sight::Bent, Sight::Mirrored];

/// Which of them a frame has, and the first of its layers for them: what rays met, how wide it is softened, and then what each shows.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Told {
    pub(super) first: u32,
    pub(super) has: [bool; 3],
}

impl Told {
    pub(super) fn has(&self, seen: Sight) -> bool {
        self.has[seen as usize]
    }

    /// Whether it is asked which way solid things face, and which way glass does.
    pub(super) fn faces(&self) -> [bool; 2] {
        [self.has(Sight::Mirrored), self.has(Sight::Glass) || self.has(Sight::Bent)]
    }

    /// How many layers they take.
    pub(super) fn layers(has: [bool; 3]) -> u32 {
        2 + has.iter().filter(|h| **h).count() as u32
    }

    /// Where one is kept.
    fn layer(&self, seen: Sight) -> u32 {
        self.first + 2 + self.has[..seen as usize].iter().filter(|h| **h).count() as u32
    }

    /// Which layer surfaces find it in, from 1, and 0 where there is none: smeared, reflections went by the last.
    pub(super) fn shown_in(&self, seen: Sight, slid: bool) -> f32 {
        if !self.has(seen) {
            return 0.0;
        }
        (if slid && seen == Sight::Mirrored { self.first } else { self.layer(seen) } + 1) as f32
    }
}
/// So much of the source as the blend constant says, and of what is there the rest.
pub(super) const MEAN: wgpu::BlendState = {
    let part = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Constant, dst_factor: wgpu::BlendFactor::OneMinusConstant, operation: wgpu::BlendOperation::Add };
    wgpu::BlendState { color: part, alpha: part }
};
/// `SIDE` in shaders/tiles.wgsl.
const SIDE: u32 = 8;
/// How many rays are sent off a pixel of a mirror (`PLACES` in shaders/reflected.wgsl), but for a preview that asks for fewer.
const RAYS: usize = 4;
/// How many things light goes through each of them shows, one behind the other.
const THROUGH: usize = 4;
/// What is in the air before what rays met is worked out for one pixel in so many across and down (`APART` in
/// shaders/reflected.wgsl), in so many steps at most.
const APART: u32 = 4;
const HAZE_STEPS: u32 = 12;

/// What they are drawn into, as large as the picture.
pub(super) struct Reflected {
    pub(super) size: (u32, u32),
    depth: wgpu::TextureView,
    looks: [Option<Look>; 3],
    /// The glass's facing, and what it is made of.
    glass: Option<Facing>,
    mirrors: Option<Facing>,
    /// `tints` in shaders/bent.wgsl.
    tints: Option<wgpu::Buffer>,
    tiles: Tiles,
    frame: wgpu::Buffer,
    /// What lights where rays ended: as the wide view, pixel by pixel. Only where rays find that light.
    light: Option<Light>,
    /// Only where rays go through something.
    through: Option<Through>,
    /// Only where something is in the air.
    haze: Option<Haze>,
    texture: wgpu::Texture,
}

/// The rays that look for what is in the air, where they start and which way and how far they go, and what they found.
struct Haze {
    textures: [wgpu::Texture; 2],
    rays: [wgpu::TextureView; 2],
    both: wgpu::TextureView,
    found: wgpu::TextureView,
}

impl Haze {
    fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }
}

/// The air's script, as it is asked along those rays.
pub(super) struct Air {
    pub(super) laid: Laid,
    pub(super) reach: f32,
}

struct Look {
    hits: wgpu::Buffer,
    /// `later` and `smooth_ones` in shaders/reflected.wgsl: where a pixel's first ray is sent, and where the others are.
    squares: [wgpu::Buffer; 2],
}

impl Look {
    fn destroy(&self) {
        self.squares.iter().chain([&self.hits]).for_each(wgpu::Buffer::destroy);
    }
}

struct Facing {
    views: Vec<wgpu::TextureView>,
    textures: Vec<wgpu::Texture>,
}

pub(super) struct Light {
    texture: wgpu::Texture,
    all: wgpu::TextureView,
    pub(super) bounce: wgpu::TextureView,
    pub(super) sky: wgpu::TextureView,
}

/// What one ray of each pixel met, and what it went through on its way.
struct Through {
    hits: wgpu::Buffer,
    /// Where rays went through anything, and where through one thing more.
    squares: [wgpu::Buffer; 2],
    frame: wgpu::Buffer,
    pictures: [wgpu::Texture; 2],
    /// The first as one of an array, as `layers` is read.
    behind: wgpu::TextureView,
    views: [wgpu::TextureView; 2],
}

impl Through {
    fn destroy(&self) {
        self.pictures.iter().for_each(wgpu::Texture::destroy);
        self.squares.iter().chain([&self.hits, &self.frame]).for_each(wgpu::Buffer::destroy);
    }
}

pub(super) struct ReflectedPasses {
    module: Arc<Module>,
    mark_layout: wgpu::BindGroupLayout,
    aim_layout: wgpu::BindGroupLayout,
    past_layout: wgpu::BindGroupLayout,
    soft_layout: wgpu::BindGroupLayout,
    slid_layout: wgpu::BindGroupLayout,
    bend_layout: wgpu::BindGroupLayout,
    bent_layout: wgpu::BindGroupLayout,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct ReflectedU {
    unproject: [[f32; 4]; 4],
    eye: [f32; 4],
    forward: [f32; 4],
    size: [f32; 4],
    env: [f32; 4],
    env_turn: [[f32; 4]; 3],
    under: [f32; 4],
    sends: [f32; 4],
}

pub(super) const REFLECTED_WGSL: &str = concat!(include_str!("../shaders/reflected.wgsl"), include_str!("../shaders/bent.wgsl"), include_str!("../shaders/mesh/trace.wgsl"));

impl Reflected {
    pub(super) fn destroy(&self) {
        self.texture.destroy();
        [&self.glass, &self.mirrors].into_iter().flatten().flat_map(|f| &f.textures).for_each(wgpu::Texture::destroy);
        self.looks.iter().flatten().for_each(Look::destroy);
        self.tints.iter().chain([&self.frame]).for_each(wgpu::Buffer::destroy);
        self.tiles.destroy();
        self.light.iter().for_each(|l| l.texture.destroy());
        self.through.iter().for_each(Through::destroy);
        self.haze.iter().for_each(Haze::destroy);
    }

    /// What lights where its rays ended, where rays find that.
    pub(super) fn light(&self) -> Option<&Light> {
        self.light.as_ref()
    }

    /// Where each kind of its rays ended, and the squares any did in: of the first of each pixel, and of those sent again.
    pub(super) fn hits(&self) -> impl Iterator<Item = (Sight, bool, &wgpu::Buffer, &wgpu::Buffer)> {
        let looks = EVERY.into_iter().filter_map(|seen| Some((seen, self.looks[seen as usize].as_ref()?)));
        looks.flat_map(|(seen, l)| [false, true].map(|again| (seen, again, &l.hits, &l.squares[again as usize])))
    }

    fn look(&self, seen: Sight) -> &Look {
        self.looks[seen as usize].as_ref().unwrap()
    }

    fn hits_of(&self, seen: Sight) -> &wgpu::Buffer {
        &self.look(seen).hits
    }

    fn facing_of(&self, seen: Sight) -> &Facing {
        if seen == Sight::Mirrored { &self.mirrors } else { &self.glass }.as_ref().unwrap()
    }
}

impl ReflectedPasses {
    fn new(device: &wgpu::Device) -> ReflectedPasses {
        let layout = |label, visibility, entries: &[(u32, wgpu::BindingType)]| {
            let entries: Vec<_> = entries.iter().map(|(binding, ty)| wgpu::BindGroupLayoutEntry { binding: *binding, visibility, ty: *ty, count: None }).collect();
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some(label), entries: &entries })
        };
        let words = |read_only| wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None };
        let uniform = wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None };
        let picture = |filterable| wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false };
        ReflectedPasses {
            module: Module::of("r3d-reflected", || REFLECTED_WGSL.into()),
            mark_layout: layout("r3d-mark", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (2, picture(false)), (3, words(false)), (15, words(false)), (16, words(false))]),
            aim_layout: layout("r3d-aim", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (1, words(true)), (2, picture(false)), (3, words(false)), (14, words(true))]),
            soft_layout: layout("r3d-soften", wgpu::ShaderStages::FRAGMENT, &[(0, uniform), (2, picture(false)), (4, words(true)), (5, picture(true)), (6, picture(true)), (7, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering))]),
            slid_layout: layout("r3d-slid", wgpu::ShaderStages::FRAGMENT, &[(0, uniform), (2, picture(false)), (4, words(true)), (8, words(true))]),
            bend_layout: layout("r3d-bend", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (1, words(true)), (2, picture(false)), (3, words(false)), (9, picture(false)), (10, words(false)), (14, words(true))]),
            bent_layout: layout("r3d-bent", wgpu::ShaderStages::FRAGMENT, &[(0, uniform), (2, picture(false)), (4, words(true)), (5, picture(true)), (6, picture(true)), (9, picture(false)), (11, words(true)), (12, picture(true)), (13, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering))]),
            past_layout: layout("r3d-past", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (1, words(true)), (3, words(false)), (4, words(true)), (14, words(true)), (15, words(false))]),
        }
    }

    pub(super) fn make(&self, device: &wgpu::Device, entry: &'static str) -> Making {
        let layout = match entry {
            "fs_slid" => &self.slid_layout,
            "fs_over_bent" | "fs_width_bent" => &self.bent_layout,
            _ => &self.soft_layout,
        };
        let pictures = |formats: &[wgpu::TextureFormat], blend| Making::Draws(over_all(device, &[Some(layout)], self.module.clone(), ["vs", entry], formats, blend, &[]));
        let picture = |blend| pictures(&[HDR_FORMAT], blend);
        match entry {
            "mark" => Working::of(device, &[Some(&self.mark_layout)], &self.module, entry, &[]),
            "aim" => Working::of(device, &[Some(&self.aim_layout)], &self.module, entry, &[]),
            "bend" => Working::of(device, &[Some(&self.bend_layout)], &self.module, entry, &[]),
            "past_first" | "past_next" => Working::of(device, &[Some(&self.past_layout)], &self.module, entry, &[]),
            "fs_over" | "fs_over_bent" | "fs_missed" => picture(Some(MEAN)),
            "fs_ways" => pictures(&[HDR_FORMAT; 2], None),
            "fs_through_haze" => picture(Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING)),
            _ => picture(None),
        }
    }
}

impl Shared3D {
    pub(super) fn reflected(&self) -> &ReflectedPasses {
        self.reflected.get_or_init(|| ReflectedPasses::new(&self.device))
    }
}

/// The rays of a frame's reflections and glass: what each of a pixel's is told, by what they are for, and where in the layers they draw.
pub(super) struct Aimed {
    rays: [Vec<(crate::scratch::Slice, wgpu::BindGroup)>; 3],
    told: Told,
}

/// What rays that end nowhere show behind glass: the sky there is, as blurred as the picture has it; what is painted under the scene.
pub(super) struct Beyond<'a> {
    pub(super) sky: &'a wgpu::TextureView,
    pub(super) seen: bool,
    /// What is in the air on the way.
    pub(super) air: Option<Air>,
}

impl Renderer3D {
    /// Which way what rays are sent off faces, and what the first ray of each pixel meets.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn aim(&self, r: &Reflected, enc: &mut Recorder, f: &Frame, frame: &FrameU, plan: &Plan, told: Told, settings: &Settings, eye: &Eye, world: &wgpu::Buffer, beyond: &Beyond) -> Aimed {
        self.cut_view(enc, f, View::Picture);
        let sent_off = |it: &Item| it.glossy && !plan.mirror.is_some_and(|m| m.shows_in(it));
        let faces = |enc: &mut Recorder, onto: &Facing, glass: bool| {
            let into: Vec<_> = onto.views.iter().map(|view| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store } })).collect();
            let depth = wgpu::RenderPassDepthStencilAttachment { view: &r.depth, depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }), stencil_ops: None };
            let mut pass = enc.render("r3d-facing", &into, Some(depth));
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.opaque.iter().filter(|it| it.prepass) {
                let into = if glass { Into::HidesGlass } else if sent_off(it) { Into::Facing } else { Into::Hides };
                self.draw_item(&mut pass, f, it, How { into, flip: false }, false);
            }
            for it in f.draws.transparent.iter().filter(|it| glass && it.bent) {
                self.draw_item(&mut pass, f, it, How { into: Into::FacingGlass, flip: false }, false);
            }
        };
        r.mirrors.iter().for_each(|onto| faces(enc, onto, false));
        r.glass.iter().for_each(|onto| faces(enc, onto, true));

        let (w, h) = r.size;
        let passes = self.shared.reflected();
        let unproject = mat((eye.proj * eye.view).inverse());
        let (reach, each) = (settings.mirrored_by_rays().unwrap_or(0.0), if settings.fewer_rays { 1 } else { RAYS });
        let rays = EVERY.map(|seen| {
            if !told.has(seen) {
                return Vec::new();
            }
            let facing = &r.facing_of(seen).views;
            let rays = (0..each).map(|k| {
                let u = self.scratch.push(bytemuck::bytes_of(&ReflectedU {
                    unproject,
                    eye: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
                    forward: v4(-eye.world.z_axis.truncate().normalize(), 2.0 / (h as f32 * eye.proj.y_axis.y.abs())),
                    size: [w as f32, h as f32, reach, k as f32],
                    env: [frame.env[0], frame.env[1], frame.env[2], if beyond.seen { environment::level(frame.camera_dir[3]) } else { -1.0 }],
                    env_turn: frame.env_turn,
                    under: frame.under,
                    // `RAYS_END` in mesh/reflection.wgsl; what is seen through glass has no other way.
                    sends: [if seen == Sight::Bent { 2.0 } else { 0.5 }, beyond.air.as_ref().map_or(0.0, |a| a.reach), 0.0, 0.0],
                }));
                let entry = |binding, resource| wgpu::BindGroupEntry { binding, resource };
                let picture = |binding, view| entry(binding, wgpu::BindingResource::TextureView(view));
                let mut entries = vec![entry(0, u.binding()), entry(1, world.as_entire_binding()), picture(2, &facing[0]), entry(3, r.hits_of(seen).as_entire_binding()), entry(14, r.look(seen).squares[k.min(1)].as_entire_binding())];
                if seen == Sight::Bent {
                    entries.extend([picture(9, &facing[1]), entry(10, r.tints.as_ref().unwrap().as_entire_binding())]);
                }
                let layout = if seen == Sight::Bent { &passes.bend_layout } else { &passes.aim_layout };
                let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-aim"), layout, entries: &entries });
                (u, group)
            });
            rays.collect()
        });
        let aimed = Aimed { rays, told };
        for seen in EVERY.into_iter().filter(|seen| told.has(*seen)) {
            self.mark(r, enc, &aimed, seen);
            self.send(r, enc, &aimed, seen, 0);
        }
        aimed
    }

    /// Finds the squares anything is sent off, for all that follows to be done in those alone.
    fn mark(&self, r: &Reflected, enc: &mut Recorder, aimed: &Aimed, seen: Sight) {
        let Some(pipeline) = self.ray_pass("mark", 0, 0) else { return };
        let look = r.look(seen);
        look.squares.iter().for_each(|b| enc.encoder.clear_buffer(b, 0, Some(16)));
        let facing = wgpu::BindingResource::TextureView(&r.facing_of(seen).views[0]);
        let [first, again] = look.squares.each_ref().map(|b| b.as_entire_binding());
        let entries = [(0, aimed.rays[seen as usize][0].0.binding()), (2, facing), (3, look.hits.as_entire_binding()), (15, first), (16, again)].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-mark"), layout: &self.shared.reflected().mark_layout, entries: &entries });
        let mut pass = enc.compute("r3d-mark");
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(r.size.0.div_ceil(SIDE), r.size.1.div_ceil(SIDE), 1);
    }

    fn send(&self, r: &Reflected, enc: &mut Recorder, aimed: &Aimed, seen: Sight, ray: usize) {
        let bends = seen == Sight::Bent;
        let Some(pipeline) = self.ray_pass(if bends { "bend" } else { "aim" }, 0, 0) else { return };
        let mut pass = enc.compute(if bends { "r3d-bend" } else { "r3d-aim" });
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &aimed.rays[seen as usize][ray].1, &[]);
        pass.dispatch_workgroups_indirect(&r.look(seen).squares[ray.min(1)], 0);
    }

    /// What the rays met as it looks, and as each surface shows it. `light` finds what lights where they ended.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_reflected(&self, r: &Reflected, enc: &mut Recorder, f: &Frame, frame: &FrameU, aimed: &Aimed, world: &wgpu::Buffer, sky: &bounced::Sky, beyond: &Beyond, slid: Option<&Motion>, light: impl Fn(&mut Recorder, Sight, bool)) {
        let mut hit = frame.of_hits(r.size, SIDE);
        if r.light.is_some() {
            hit.wide = [0.0, 1.0, 1.0, 1.0];
            hit.rays[0] = frame.rays[0];
        }
        self.queue.write_buffer(&r.frame, 0, bytemuck::bytes_of(&hit));
        sky.around.iter().for_each(|a| a.light(enc, &r.frame));
        if let Some(t) = &r.through {
            // What light goes through shows what is behind it: the one layer there is.
            hit.places[2] = 0.0;
            self.queue.write_buffer(&t.frame, 0, bytemuck::bytes_of(&hit));
            sky.around.iter().for_each(|a| a.light(enc, &t.frame));
        }
        for seen in EVERY.into_iter().filter(|seen| aimed.told.has(*seen)) {
            self.draw_seen(r, enc, f, aimed, seen, world, sky, beyond, slid.filter(|_| seen == Sight::Mirrored), &|enc, again| light(enc, seen, again));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_seen(&self, r: &Reflected, enc: &mut Recorder, f: &Frame, aimed: &Aimed, seen: Sight, world: &wgpu::Buffer, sky: &bounced::Sky, beyond: &Beyond, slid: Option<&Motion>, light: &dyn Fn(&mut Recorder, bool)) {
        let sh = &self.shared;
        let hits = r.hits_of(seen);
        let rays = &aimed.rays[seen as usize];
        let bends = seen == Sight::Bent;
        let wide = r.light.as_ref().map_or(&sh.no_layers, |l| &l.all);
        let frames = self.frame_group_of(&r.frame, sky.shadow, &sh.no_layers, &sh.far, sky.view, wide, Some([world, hits]));
        let layers = self.layers.as_ref().unwrap();
        let first = aimed.told.first;
        let [raw, width, last] = [first, first + 1, aimed.told.layer(seen)].map(|i| &layers.levels[i as usize][0]);
        let ends_of = |ray: usize| Ends { r, seen, u: &rays[ray].0, sky: beyond.sky };
        let ends = ends_of(0);
        let through = r.through.as_ref().map(|t| {
            // Which squares it is for: those of a pixel's first ray, those of the others, and those the time before was in.
            let [first, again] = &r.look(seen).squares;
            let [one, other] = &t.squares;
            let past = [(first, one), (again, one), (one, other), (other, one)].map(|(squares, later)| {
                let entries = [(0, rays[0].0.binding()), (1, world.as_entire_binding()), (3, t.hits.as_entire_binding()), (4, hits.as_entire_binding()), (14, squares.as_entire_binding()), (15, later.as_entire_binding())].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
                (self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-past"), layout: &sh.reflected().past_layout, entries: &entries }), squares)
            });
            (self.frame_group_of(&t.frame, sky.shadow, &t.behind, &sh.far, sky.view, wide, Some([world, &t.hits])), past)
        });
        // What is seen through glass the picture's own air lies over.
        let haze = beyond.air.as_ref().filter(|_| !bends).zip(r.haze.as_ref());
        for ray in 0..rays.len() {
            if ray > 0 {
                self.send(r, enc, aimed, seen, ray);
            }
            light(enc, ray > 0);
            self.sort_hits(enc, "r3d-reflected-sort", &r.tiles, hits, &r.look(seen).squares[ray.min(1)], "sort_pixels", r.size, f.draws.uniforms.len() as u32);
            // The mean of so many so far.
            let part = 1.0 / (ray + 1) as f64;
            let part = wgpu::Color { r: part, g: part, b: part, a: part };
            let mut pass = match &r.through {
                None => enc.over("r3d-reflected", raw, ray > 0),
                Some(t) => enc.over("r3d-reflected", &t.views[0], false),
            };
            pass.set_blend_constant(if r.through.is_some() { wgpu::Color::WHITE } else { part });
            pass.set_bind_group(0, &frames, &[]);
            pass.set_vertex_buffer(0, r.tiles.corners.slice(..));
            for it in f.draws.opaque.iter().filter(|it| it.met()) {
                if self.bind_hit(&mut pass, f, it, Into::Hit) {
                    pass.draw_indirect(&r.tiles.args, 16 + it.uniform as u64 * 16);
                }
            }
            if ray > 0 && r.through.is_none() && let Some(missed_pipeline) = self.ray_picture("fs_missed") {
                pass.set_pipeline(&missed_pipeline);
                pass.set_bind_group(0, &self.softening(&ends_of(ray), [&sh.white, &sh.white]), &[]);
                pass.draw(0..3, 0..1);
            }
            drop(pass);
            if let (Some(t), Some((frames, past))) = (&r.through, &through) {
                for k in 0..THROUGH {
                    let Some(pipeline) = self.ray_pass(["past_first", "past_next"][k.min(1)], 0, 0) else { continue };
                    let (group, squares) = &past[if k == 0 { ray.min(1) } else { 3 - k % 2 }];
                    let later = &t.squares[k % 2];
                    enc.encoder.clear_buffer(later, 0, Some(16));
                    let mut pass = enc.compute("r3d-past");
                    pass.set_pipeline(&pipeline);
                    pass.set_bind_group(0, group, &[]);
                    pass.dispatch_workgroups_indirect(squares, 0);
                    drop(pass);
                    self.sort_hits(enc, "r3d-past-sort", &r.tiles, &t.hits, later, "sort_pixels", r.size, f.draws.uniforms.len() as u32);
                    let mut pass = enc.over("r3d-past", &t.views[1], k > 0);
                    pass.set_bind_group(0, frames, &[]);
                    pass.set_vertex_buffer(0, r.tiles.corners.slice(..));
                    for it in f.draws.readers.iter().chain(&f.draws.transparent).filter(|it| it.met_through()) {
                        if self.bind_hit(&mut pass, f, it, Into::HitThrough) {
                            pass.draw_indirect(&r.tiles.args, 16 + it.uniform as u64 * 16);
                        }
                    }
                }
                let pictures = [&t.views[0], &t.views[1]];
                let group = if bends { self.bending(&ends_of(ray), pictures) } else { self.softening(&ends_of(ray), pictures) };
                let mut pass = enc.over("r3d-reflected-over", raw, ray > 0);
                pass.set_blend_constant(part);
                if let Some(pipeline) = self.ray_picture(if bends { "fs_over_bent" } else { "fs_over" }) {
                    pass.set_pipeline(&pipeline);
                    pass.set_bind_group(0, &group, &[]);
                    pass.draw(0..3, 0..1);
                }
            }
            if ray == 0 {
                if let (Some(motion), Some(moved)) = (slid, &self.moved) {
                    self.slide(&ends, enc, motion, &moved.smears);
                }
                let white = [&sh.white, &sh.white];
                if bends {
                    self.soften(enc, "fs_width_bent", width, &self.bending(&ends, white));
                } else {
                    self.soften(enc, "fs_width", width, &self.softening(&ends, white));
                }
                if let Some((air, haze)) = haze {
                    if let Some(pipeline) = self.ray_picture("fs_ways") {
                        let mut pass = enc.over_all("r3d-reflected-haze", &haze.rays.each_ref(), false);
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(0, &self.softening(&ends, white), &[]);
                        pass.draw(0..3, 0..1);
                    }
                    let read = self.frame_group_for(&r.frame, sky.shadow, &haze.both, &sh.far, sky.view, &sh.no_layers);
                    self.lay(&mut enc.over("r3d-reflected-haze", &haze.found, false), &air.laid, &read);
                    self.draw_haze(enc, "fs_haze", last, false, &self.softening(&ends, [&haze.found, &haze.rays[1]]));
                }
            }
        }
        if haze.is_some() {
            self.draw_haze(enc, "fs_through_haze", raw, true, &self.softening(&ends, [&layers.one(aimed.told.layer(seen)), &sh.white]));
        }
        let (met, kept) = if let Some(motion) = slid {
            self.smear_reflected(enc, motion, raw, last);
            (aimed.told.layer(seen), first)
        } else {
            (first, aimed.told.layer(seen))
        };
        self.draw_mips(enc, met);
        self.draw_mips(enc, first + 1);
        for (entry, from, into) in [("fs_soften", met, kept), ("fs_soften_again", kept, met), ("fs_soften_last", met, kept)] {
            self.soften(enc, entry, &layers.levels[into as usize][0], &self.softening(&ends, [&layers.one(from), &layers.one(first + 1)]));
        }
    }

    fn draw_haze(&self, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, keep: bool, group: &wgpu::BindGroup) {
        let Some(pipeline) = self.ray_picture(entry) else { return };
        let mut pass = enc.over("r3d-reflected-haze", target, keep);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// The air's script for where rays go, if they do and there is any.
    pub(super) fn air_met(&self, plan: &Plan, programs: &Programs3D, lights: &Uses, reach: f32) -> Option<Air> {
        let air = plan.air.filter(|_| plan.reflected.is_some_and(|told| told.has(Sight::Mirrored) || told.has(Sight::Glass)))?;
        let reach = if air.reach.is_nan() { reach } else { air.reach };
        Some(Air { laid: self.laid(programs, &air.shader, Stage::Hazed, (air.steps.min(HAZE_STEPS), reach), plan.many, lights)?, reach })
    }

    /// How far what each pixel reflects went on the picture, by the first ray of each.
    fn slide(&self, ends: &Ends, enc: &mut Recorder, motion: &Motion, smears: &wgpu::TextureView) {
        let slides = self.scratch.push(&motion.slid());
        let entries = [(0, ends.u.binding()), (2, ends.facing(0)), (4, ends.hits()), (8, slides.binding())].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-slid"), layout: &self.shared.reflected().slid_layout, entries: &entries });
        self.soften(enc, "fs_slid", smears, &group);
    }

    fn softening(&self, ends: &Ends, [raw, width]: [&wgpu::TextureView; 2]) -> wgpu::BindGroup {
        use wgpu::BindingResource::{Sampler, TextureView};
        let entries = [(0, ends.u.binding()), (2, ends.facing(0)), (4, ends.hits()), (5, TextureView(raw)), (6, TextureView(width)), (7, Sampler(&self.shared.mip_sampler))].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-soften"), layout: &self.shared.reflected().soft_layout, entries: &entries })
    }

    /// The same for what glass does to it.
    fn bending(&self, ends: &Ends, [raw, over]: [&wgpu::TextureView; 2]) -> wgpu::BindGroup {
        use wgpu::BindingResource::{Sampler, TextureView};
        let entries = [(0, ends.u.binding()), (2, ends.facing(0)), (4, ends.hits()), (5, TextureView(raw)), (6, TextureView(over)), (9, ends.facing(1)), (11, ends.r.tints.as_ref().unwrap().as_entire_binding()), (12, TextureView(ends.sky)), (13, Sampler(&self.shared.sky_sampler))].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-bent"), layout: &self.shared.reflected().bent_layout, entries: &entries })
    }

    /// Draws all of `target` from what rays met, and the pictures made of that before.
    fn soften(&self, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, group: &wgpu::BindGroup) {
        let Some(pipeline) = self.ray_picture(entry) else { return };
        let mut pass = enc.over("r3d-reflected-soften", target, false);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// As large as the picture, for what is `told`, and with room for that many `things`; `lit`: rays find what lights what they meet;
    /// `through`: they go through some of it; `hazed`: something is in the air.
    pub(super) fn ensure_reflected(&self, kept: &mut Option<Reflected>, size: (u32, u32), told: Told, things: u32, lit: bool, through: bool, hazed: bool) {
        let whole = wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 };
        let image = |label, format, usage| {
            self.device.create_texture(&wgpu::TextureDescriptor { label: Some(label), size: whole, mip_level_count: 1, sample_count: 1, dimension: wgpu::TextureDimension::D2, format, usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage, view_formats: &[] })
        };
        let pixels = size.0 as u64 * size.1 as u64;
        let squares = || ["r3d-squares"; 2].map(|label| buffer(&self.device, label, 16 + (size.0.div_ceil(SIDE) * size.1.div_ceil(SIDE)) as u64 * 4, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::INDIRECT | wgpu::BufferUsages::COPY_DST));
        if kept.as_ref().is_none_or(|r| r.size != size) {
            kept.take().iter().for_each(Reflected::destroy);
            let texture = image("r3d-facing-depth", DEPTH_FORMAT, wgpu::TextureUsages::empty());
            *kept = Some(Reflected {
                size,
                depth: texture.create_view(&Default::default()),
                looks: [None, None, None],
                glass: None,
                mirrors: None,
                tints: None,
                tiles: Tiles::new(&self.device, things, pairs(size)),
                frame: buffer(&self.device, "r3d-frame-reflected", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                light: None,
                through: None,
                haze: None,
                texture,
            });
        }
        let r = kept.as_mut().unwrap();
        for seen in EVERY {
            let look = &mut r.looks[seen as usize];
            if !told.has(seen) {
                look.take().iter().for_each(Look::destroy);
            } else if look.is_none() {
                *look = Some(Look { hits: buffer(&self.device, "r3d-reflected-hits", pixels * 32, wgpu::BufferUsages::STORAGE), squares: squares() });
            }
        }
        for (facing, on, targets) in [(&mut r.mirrors, told.has(Sight::Mirrored), 1), (&mut r.glass, told.has(Sight::Glass) || told.has(Sight::Bent), 2)] {
            if !on {
                facing.take().iter().flat_map(|f| &f.textures).for_each(wgpu::Texture::destroy);
            } else if facing.is_none() {
                let textures: Vec<_> = (0..targets).map(|_| image("r3d-facing", FACING_FORMAT, wgpu::TextureUsages::TEXTURE_BINDING)).collect();
                *facing = Some(Facing { views: textures.iter().map(|t| t.create_view(&Default::default())).collect(), textures });
            }
        }
        if !told.has(Sight::Bent) {
            r.tints.take().iter().for_each(wgpu::Buffer::destroy);
        } else if r.tints.is_none() {
            r.tints = Some(buffer(&self.device, "r3d-tints", pixels * 8, wgpu::BufferUsages::STORAGE));
        }
        if r.tiles.things < things {
            std::mem::replace(&mut r.tiles, Tiles::new(&self.device, things, pairs(size))).destroy();
        }
        if !through {
            r.through.take().iter().for_each(Through::destroy);
        } else if r.through.is_none() {
            let pictures = ["r3d-behind", "r3d-through"].map(|label| image(label, HDR_FORMAT, wgpu::TextureUsages::TEXTURE_BINDING));
            r.through = Some(Through {
                hits: buffer(&self.device, "r3d-through-hits", pixels * 32, wgpu::BufferUsages::STORAGE),
                squares: squares(),
                frame: buffer(&self.device, "r3d-frame-through", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                behind: pictures[0].create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() }),
                views: pictures.each_ref().map(|t| t.create_view(&Default::default())),
                pictures,
            });
        }
        if !hazed {
            r.haze.take().iter().for_each(Haze::destroy);
        } else if r.haze.is_none() {
            let textures = [("r3d-haze-rays", 2), ("r3d-haze", 1)].map(|(label, layers)| {
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: size.0.div_ceil(APART), height: size.1.div_ceil(APART), depth_or_array_layers: layers },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: HDR_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
            });
            let layer = |i| textures[0].create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2), base_array_layer: i, array_layer_count: Some(1), ..Default::default() });
            r.haze = Some(Haze { rays: [layer(0), layer(1)], both: textures[0].create_view(&Default::default()), found: textures[1].create_view(&Default::default()), textures });
        }
        if !lit {
            r.light.take().iter().for_each(|l| l.texture.destroy());
        } else if r.light.is_none() {
            let texture = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("r3d-reflected-light"),
                size: wgpu::Extent3d { depth_or_array_layers: 3, ..whole },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: HDR_FORMAT,
                usage: wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            });
            let layer = |i| texture.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2), base_array_layer: i, array_layer_count: Some(1), ..Default::default() });
            r.light = Some(Light { all: texture.create_view(&Default::default()), sky: layer(1), bounce: layer(2), texture });
        }
    }
}

/// Where rays sent for something ended, for what is drawn of that.
struct Ends<'a> {
    r: &'a Reflected,
    seen: Sight,
    u: &'a crate::scratch::Slice,
    sky: &'a wgpu::TextureView,
}

impl Ends<'_> {
    fn facing(&self, i: usize) -> wgpu::BindingResource<'_> {
        wgpu::BindingResource::TextureView(&self.r.facing_of(self.seen).views[i])
    }

    fn hits(&self) -> wgpu::BindingResource<'_> {
        self.r.hits_of(self.seen).as_entire_binding()
    }
}

/// How many times a thing in a square there is room for.
fn pairs((w, h): (u32, u32)) -> u32 {
    w.div_ceil(SIDE) * h.div_ceil(SIDE) * 12
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_passes_are_sound() {
        crate::programs::validated(super::REFLECTED_WGSL);
    }

    #[test]
    fn smeared_reflections_end_where_nothing_else_is_kept() {
        use super::*;
        for has in [[false, false, true], [true, true, true], [false, true, false], [true, true, false]] {
            let told = Told { first: 1, has };
            let kept: Vec<f32> = EVERY.into_iter().map(|s| told.shown_in(s, false)).filter(|l| *l > 0.0).collect();
            assert_eq!(kept, (4..4 + kept.len()).map(|l| l as f32).collect::<Vec<_>>());
            assert_eq!(told.first + Told::layers(has), kept.last().map_or(0, |l| *l as u32));
            assert_eq!(told.shown_in(Sight::Mirrored, true), if has[2] { 2.0 } else { 0.0 });
        }
    }
}
