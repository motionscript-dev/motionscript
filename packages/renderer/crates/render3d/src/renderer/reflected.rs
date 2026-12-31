//! Reflections by rays (`shaders/reflected.wgsl`): which way smooth surfaces face, what the rays off them meet, shaded by its own
//! scripts, and that softened by how rough each surface is.

use super::bounced::Tiles;
use super::scene_passes::How;
use super::*;
use crate::passes::over_all;

/// Distance, roughness and normal: a half float has too few digits for the first.
pub(super) const FACING_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba32Float;
/// The layers a frame needs for them: what rays met, how wide it is softened, and what surfaces reflect.
pub(super) const LAYERS: u32 = 3;
/// Which layer surfaces find them in: smeared, they went by the last.
pub(super) fn shown_in(first: u32, slid: bool) -> u32 {
    first + if slid { 0 } else { 2 }
}
/// So much of the source as the blend constant says, and of what is there the rest.
pub(super) const MEAN: wgpu::BlendState = {
    let part = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Constant, dst_factor: wgpu::BlendFactor::OneMinusConstant, operation: wgpu::BlendOperation::Add };
    wgpu::BlendState { color: part, alpha: part }
};
/// `SIDE` in shaders/tiles.wgsl.
const SIDE: u32 = 8;
/// How many rays are sent off a pixel of a mirror (`PLACES` in shaders/reflected.wgsl).
const RAYS: usize = 4;
/// How many things light goes through each of them shows, one behind the other.
const THROUGH: usize = 4;

/// What they are drawn into, as large as the picture.
pub(super) struct Reflected {
    pub(super) size: (u32, u32),
    facing: wgpu::TextureView,
    depth: wgpu::TextureView,
    pub(super) hits: wgpu::Buffer,
    tiles: Tiles,
    frame: wgpu::Buffer,
    /// What lights where rays ended: as the wide view, pixel by pixel. Only where rays find that light.
    light: Option<Light>,
    /// Only where rays go through something.
    through: Option<Through>,
    textures: [wgpu::Texture; 2],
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
    frame: wgpu::Buffer,
    pictures: [wgpu::Texture; 2],
    /// The first as one of an array, as `layers` is read.
    behind: wgpu::TextureView,
    views: [wgpu::TextureView; 2],
}

impl Through {
    fn destroy(&self) {
        self.pictures.iter().for_each(wgpu::Texture::destroy);
        [&self.hits, &self.frame].into_iter().for_each(wgpu::Buffer::destroy);
    }
}

pub(super) struct ReflectedPasses {
    module: Arc<Module>,
    aim_layout: wgpu::BindGroupLayout,
    past_layout: wgpu::BindGroupLayout,
    soft_layout: wgpu::BindGroupLayout,
    slid_layout: wgpu::BindGroupLayout,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct ReflectedU {
    unproject: [[f32; 4]; 4],
    eye: [f32; 4],
    forward: [f32; 4],
    size: [f32; 4],
}

pub(super) const REFLECTED_WGSL: &str = concat!(include_str!("../shaders/reflected.wgsl"), include_str!("../shaders/mesh/trace.wgsl"));

impl Reflected {
    pub(super) fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
        [&self.hits, &self.frame].into_iter().for_each(wgpu::Buffer::destroy);
        self.tiles.destroy();
        self.light.iter().for_each(|l| l.texture.destroy());
        self.through.iter().for_each(Through::destroy);
    }

    /// What lights where its rays ended, where rays find that.
    pub(super) fn light(&self) -> Option<&Light> {
        self.light.as_ref()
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
            module: Module::of("r3d-reflected", REFLECTED_WGSL.into()),
            aim_layout: layout("r3d-aim", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (1, words(true)), (2, picture(false)), (3, words(false))]),
            soft_layout: layout("r3d-soften", wgpu::ShaderStages::FRAGMENT, &[(0, uniform), (2, picture(false)), (4, words(true)), (5, picture(true)), (6, picture(true)), (7, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering))]),
            slid_layout: layout("r3d-slid", wgpu::ShaderStages::FRAGMENT, &[(0, uniform), (2, picture(false)), (4, words(true)), (8, words(true))]),
            past_layout: layout("r3d-past", wgpu::ShaderStages::COMPUTE, &[(0, uniform), (1, words(true)), (3, words(false)), (4, words(true))]),
        }
    }

    pub(super) fn make(&self, device: &wgpu::Device, entry: &'static str) -> Making {
        let layout = if entry == "fs_slid" { &self.slid_layout } else { &self.soft_layout };
        let picture = |blend| Making::Draws(over_all(device, &[Some(layout)], self.module.clone(), ["vs", entry], &[HDR_FORMAT], blend, &[]));
        match entry {
            "aim" => Working::of(device, &[Some(&self.aim_layout)], &self.module, entry, &[]),
            "past_first" | "past_next" => Working::of(device, &[Some(&self.past_layout)], &self.module, entry, &[]),
            "fs_over" | "fs_missed" => picture(Some(MEAN)),
            _ => picture(None),
        }
    }
}

impl Shared3D {
    pub(super) fn reflected(&self) -> &ReflectedPasses {
        self.reflected.get_or_init(|| ReflectedPasses::new(&self.device))
    }
}

/// The rays of a frame's reflections: what each of a pixel's is told, and where in the layers they draw.
pub(super) struct Aimed {
    rays: Vec<(crate::scratch::Slice, wgpu::BindGroup)>,
    layer: u32,
}

impl Renderer3D {
    /// Which way what rays are sent off faces, and what the first ray of each pixel meets.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn aim(&self, r: &Reflected, enc: &mut Recorder, f: &Frame, plan: &Plan, layer: u32, reach: f32, eye: &Eye, world: &wgpu::Buffer) -> Aimed {
        let told = |it: &Item| it.glossy && !plan.mirror.is_some_and(|m| m.shows_in(it));
        let into = wgpu::RenderPassColorAttachment { view: &r.facing, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store } };
        let depth = wgpu::RenderPassDepthStencilAttachment { view: &r.depth, depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }), stencil_ops: None };
        let mut pass = enc.render("r3d-facing", &[Some(into)], Some(depth));
        pass.set_bind_group(0, &f.standins, &[]);
        for it in f.draws.opaque.iter().filter(|it| it.prepass) {
            self.draw_item(&mut pass, f, it, How { into: if told(it) { Into::Facing } else { Into::Hides }, flip: false }, false);
        }
        drop(pass);

        let (w, h) = r.size;
        let passes = self.shared.reflected();
        let rays = (0..RAYS).map(|k| {
            let u = self.scratch.push(bytemuck::bytes_of(&ReflectedU {
                unproject: mat((eye.proj * eye.view).inverse()),
                eye: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
                forward: v4(-eye.world.z_axis.truncate().normalize(), 2.0 / (h as f32 * eye.proj.y_axis.y.abs())),
                size: [w as f32, h as f32, reach, k as f32],
            }));
            let entry = |binding, resource| wgpu::BindGroupEntry { binding, resource };
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("r3d-aim"),
                layout: &passes.aim_layout,
                entries: &[entry(0, u.binding()), entry(1, world.as_entire_binding()), entry(2, wgpu::BindingResource::TextureView(&r.facing)), entry(3, r.hits.as_entire_binding())],
            });
            (u, group)
        });
        let aimed = Aimed { rays: rays.collect(), layer };
        self.send(r, enc, &aimed, 0);
        aimed
    }

    fn send(&self, r: &Reflected, enc: &mut Recorder, aimed: &Aimed, ray: usize) {
        let Some(pipeline) = self.ray_pass("aim", 0, 0) else { return };
        let mut pass = enc.compute("r3d-aim");
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &aimed.rays[ray].1, &[]);
        pass.dispatch_workgroups(r.size.0.div_ceil(8), r.size.1.div_ceil(8), 1);
    }

    /// What the rays met as it looks, and as each surface shows it. `light` finds what lights where they ended.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_reflected(&self, r: &Reflected, enc: &mut Recorder, f: &Frame, frame: &FrameU, aimed: &Aimed, world: &wgpu::Buffer, sky: &bounced::Sky, slid: Option<&Motion>, light: impl Fn(&mut Recorder)) {
        let mut hit = frame.of_hits(r.size, SIDE);
        if r.light.is_some() {
            hit.wide = [0.0, 1.0, 1.0, 1.0];
            hit.rays[0] = frame.rays[0];
        }
        self.queue.write_buffer(&r.frame, 0, bytemuck::bytes_of(&hit));
        sky.around.iter().for_each(|a| a.light(enc, &r.frame));
        let sh = &self.shared;
        let wide = r.light.as_ref().map_or(&sh.no_layers, |l| &l.all);
        let frames = self.frame_group_of(&r.frame, sky.shadow, &sh.no_layers, &sh.far, sky.view, wide, Some([world, &r.hits]));
        let layers = self.layers.as_ref().unwrap();
        let [raw, width, last] = [0, 1, 2].map(|i| &layers.levels[(aimed.layer + i) as usize][0]);
        let missed = self.softening(r, &aimed.rays[0].0, [&sh.white, &sh.white]);
        let through = r.through.as_ref().map(|t| {
            // What light goes through shows what is behind it: the one layer there is.
            hit.places[2] = 0.0;
            self.queue.write_buffer(&t.frame, 0, bytemuck::bytes_of(&hit));
            sky.around.iter().for_each(|a| a.light(enc, &t.frame));
            let entries = [(0, aimed.rays[0].0.binding()), (1, world.as_entire_binding()), (3, t.hits.as_entire_binding()), (4, r.hits.as_entire_binding())].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
            let past = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-past"), layout: &sh.reflected().past_layout, entries: &entries });
            (self.frame_group_of(&t.frame, sky.shadow, &t.behind, &sh.far, sky.view, wide, Some([world, &t.hits])), past)
        });
        for ray in 0..RAYS {
            if ray > 0 {
                self.send(r, enc, aimed, ray);
            }
            light(enc);
            self.sort_hits(enc, "r3d-reflected-sort", &r.tiles, &r.hits, &r.hits, "sort_pixels", r.size, f.draws.uniforms.len() as u32);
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
                pass.set_bind_group(0, &missed, &[]);
                pass.draw(0..3, 0..1);
            }
            drop(pass);
            if let (Some(t), Some((frames, past))) = (&r.through, &through) {
                for k in 0..THROUGH {
                    let Some(pipeline) = self.ray_pass(["past_first", "past_next"][k.min(1)], 0, 0) else { continue };
                    let mut pass = enc.compute("r3d-past");
                    pass.set_pipeline(&pipeline);
                    pass.set_bind_group(0, past, &[]);
                    pass.dispatch_workgroups(r.size.0.div_ceil(8), r.size.1.div_ceil(8), 1);
                    drop(pass);
                    self.sort_hits(enc, "r3d-past-sort", &r.tiles, &t.hits, &t.hits, "sort_pixels", r.size, f.draws.uniforms.len() as u32);
                    let mut pass = enc.over("r3d-past", &t.views[1], k > 0);
                    pass.set_bind_group(0, frames, &[]);
                    pass.set_vertex_buffer(0, r.tiles.corners.slice(..));
                    for it in f.draws.readers.iter().chain(&f.draws.transparent).filter(|it| it.met_through()) {
                        if self.bind_hit(&mut pass, f, it, Into::HitThrough) {
                            pass.draw_indirect(&r.tiles.args, 16 + it.uniform as u64 * 16);
                        }
                    }
                }
                let group = self.softening(r, &aimed.rays[0].0, [&t.views[0], &t.views[1]]);
                let mut pass = enc.over("r3d-reflected-over", raw, ray > 0);
                pass.set_blend_constant(part);
                if let Some(pipeline) = self.ray_picture("fs_over") {
                    pass.set_pipeline(&pipeline);
                    pass.set_bind_group(0, &group, &[]);
                    pass.draw(0..3, 0..1);
                }
            }
            if ray == 0 {
                if let (Some(motion), Some(moved)) = (slid, &self.moved) {
                    self.slide(r, enc, aimed, motion, &moved.smears);
                }
                self.soften(r, enc, aimed, "fs_width", width, [&sh.white, &sh.white]);
            }
        }
        let kept = shown_in(aimed.layer, slid.is_some());
        let (seen, kept) = if let Some(motion) = slid {
            self.smear_reflected(enc, motion, raw, last);
            (aimed.layer + 2, &layers.levels[kept as usize][0])
        } else {
            (aimed.layer, last)
        };
        self.draw_mips(enc, seen);
        self.draw_mips(enc, aimed.layer + 1);
        self.soften(r, enc, aimed, "fs_soften", kept, [&layers.one(seen), &layers.one(aimed.layer + 1)]);
    }

    /// How far what each pixel reflects went on the picture, by the first ray of each.
    fn slide(&self, r: &Reflected, enc: &mut Recorder, aimed: &Aimed, motion: &Motion, smears: &wgpu::TextureView) {
        let Some(pipeline) = self.ray_picture("fs_slid") else { return };
        let slides = self.scratch.push(&motion.slid());
        let entries = [(0, aimed.rays[0].0.binding()), (2, wgpu::BindingResource::TextureView(&r.facing)), (4, r.hits.as_entire_binding()), (8, slides.binding())].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-slid"), layout: &self.shared.reflected().slid_layout, entries: &entries });
        let mut pass = enc.over("r3d-slid", smears, false);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }

    fn softening(&self, r: &Reflected, u: &crate::scratch::Slice, [raw, width]: [&wgpu::TextureView; 2]) -> wgpu::BindGroup {
        use wgpu::BindingResource::{Sampler, TextureView};
        let entries = [(0, u.binding()), (2, TextureView(&r.facing)), (4, r.hits.as_entire_binding()), (5, TextureView(raw)), (6, TextureView(width)), (7, Sampler(&self.shared.mip_sampler))].map(|(binding, resource)| wgpu::BindGroupEntry { binding, resource });
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-soften"), layout: &self.shared.reflected().soft_layout, entries: &entries })
    }

    /// Draws `target` from what rays met, and the pictures made of that before.
    fn soften(&self, r: &Reflected, enc: &mut Recorder, aimed: &Aimed, entry: &'static str, target: &wgpu::TextureView, pictures: [&wgpu::TextureView; 2]) {
        let group = self.softening(r, &aimed.rays[0].0, pictures);
        let Some(pipeline) = self.ray_picture(entry) else { return };
        let mut pass = enc.over("r3d-reflected-soften", target, false);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// As large as the picture, and with room for that many `things`; `lit`: rays find what lights what they meet; `through`: they go
    /// through some of it.
    pub(super) fn ensure_reflected(&self, kept: &mut Option<Reflected>, size: (u32, u32), things: u32, lit: bool, through: bool) {
        if kept.as_ref().is_none_or(|r| r.size != size) {
            kept.take().iter().for_each(Reflected::destroy);
            let image = |label, format, usage| {
                self.device.create_texture(&wgpu::TextureDescriptor { label: Some(label), size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 }, mip_level_count: 1, sample_count: 1, dimension: wgpu::TextureDimension::D2, format, usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage, view_formats: &[] })
            };
            let textures = [image("r3d-facing", FACING_FORMAT, wgpu::TextureUsages::TEXTURE_BINDING), image("r3d-facing-depth", DEPTH_FORMAT, wgpu::TextureUsages::empty())];
            let [facing, depth] = textures.each_ref().map(|t| t.create_view(&Default::default()));
            *kept = Some(Reflected {
                size,
                facing,
                depth,
                hits: buffer(&self.device, "r3d-reflected-hits", size.0 as u64 * size.1 as u64 * 32, wgpu::BufferUsages::STORAGE),
                tiles: Tiles::new(&self.device, things, pairs(size)),
                frame: buffer(&self.device, "r3d-frame-reflected", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                light: None,
                through: None,
                textures,
            });
        }
        let r = kept.as_mut().unwrap();
        if r.tiles.things < things {
            std::mem::replace(&mut r.tiles, Tiles::new(&self.device, things, pairs(size))).destroy();
        }
        if !through {
            r.through.take().iter().for_each(Through::destroy);
        } else if r.through.is_none() {
            let pictures = ["r3d-behind", "r3d-through"].map(|label| {
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: HDR_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
            });
            r.through = Some(Through {
                hits: buffer(&self.device, "r3d-through-hits", size.0 as u64 * size.1 as u64 * 32, wgpu::BufferUsages::STORAGE),
                frame: buffer(&self.device, "r3d-frame-through", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
                behind: pictures[0].create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() }),
                views: pictures.each_ref().map(|t| t.create_view(&Default::default())),
                pictures,
            });
        }
        if !lit {
            r.light.take().iter().for_each(|l| l.texture.destroy());
        } else if r.light.is_none() {
            let texture = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("r3d-reflected-light"),
                size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: 3 },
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
}
