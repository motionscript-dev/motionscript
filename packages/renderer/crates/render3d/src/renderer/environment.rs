//! What lights a scene from all around: the photo studio, a panorama or a sky shader. Each becomes one map, blurred for
//! every roughness, and nine colours for matt surfaces; two that give way to one another are mixed into a third.

use super::compiled::Of;
use super::*;
use std::cell::OnceCell;

/// Sharp, then ever rougher (`level_roughness`). `ENV_LEVELS` and `ENV_CURVE` are `environment.wgsl`'s too.
const LEVELS: u32 = 6;

/// How the levels are spread: closer together where surfaces are smooth, since a lobe widens with roughness squared.
const CURVE: f32 = 1.4;

/// A studio's map: a panel's edge is sharp in chrome.
const STUDIO: (u32, u32) = (1024, 512);

/// A sky shader's, painted and blurred every frame: a software adapter feels each texel.
const SKY: (u32, u32) = (512, 256);

/// Nine colours as the frame's uniforms hold them.
const LIGHT_BYTES: u64 = 9 * 16;

/// Them, and `cs_light`'s 16 threads.
const LIGHT_BUFFER_BYTES: u64 = LIGHT_BYTES * 17;

/// The roughness a level is blurred for.
fn level_roughness(level: u32) -> f32 {
    (level as f32 / (LEVELS - 1) as f32).powf(CURVE)
}

fn mapped(device: &wgpu::Device, label: &str, (width, height): (u32, u32), levels: u32) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
        mip_level_count: levels,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: HDR_FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    })
}

/// And back: `env_level` in shaders/mesh/environment.wgsl.
pub(super) fn level(roughness: f32) -> f32 {
    roughness.clamp(0.0, 1.0).powf(1.0 / CURVE) * (LEVELS - 1) as f32
}

fn level_view(texture: &wgpu::Texture, level: u32) -> wgpu::TextureView {
    texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: level, mip_level_count: Some(1), ..Default::default() })
}

/// An environment ready to light with.
struct EnvMap {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    light: wgpu::Buffer,
}

impl EnvMap {
    fn new(device: &wgpu::Device, size: (u32, u32)) -> EnvMap {
        let texture = mapped(device, "r3d-environment", size, LEVELS);
        let light = buffer(device, "r3d-environment-light", LIGHT_BUFFER_BYTES, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC);
        EnvMap { view: texture.create_view(&Default::default()), texture, light }
    }

    fn destroy(&self) {
        self.texture.destroy();
        self.light.destroy();
    }
}

/// A panorama the host uploaded.
enum Panorama {
    /// As it came, with mips still to fill.
    Source(wgpu::Texture),
    Ready(EnvMap),
}

impl Panorama {
    fn destroy(&self) {
        match self {
            Panorama::Source(t) => t.destroy(),
            Panorama::Ready(m) => m.destroy(),
        }
    }
}

/// A map painted here, and the studio that is on it; a sky shader's is painted every frame.
struct Painted {
    map: EnvMap,
    of: Option<PaintedOf>,
}

/// What a map was painted from; the same again is the same map.
#[derive(Clone, PartialEq)]
enum PaintedOf {
    Studio(StudioDesc),
    /// Its program, its parameters, and the time if it reads that.
    Sky(Of, Vec<u32>, Option<f32>),
}

/// What a sky's shader paints with; none where it reads pictures or buffers, which may change under it.
fn sky_of(shader: &ShaderUse, programs: &Programs3D) -> Option<PaintedOf> {
    let program = programs.get(&shader.program).filter(|_| shader.textures.is_empty() && shader.buffers.is_empty())?;
    let time = (program.source.uses & user_programs::USES_TIME != 0).then_some(shader.time);
    Some(PaintedOf::Sky(Of(program.clone()), shader.params.clone(), time))
}

/// One renderer's environments. It owns their textures and buffers.
#[derive(Default)]
pub(super) struct Environments {
    /// By the host's id, until a frame doesn't use them.
    panoramas: HashMap<u32, Panorama>,
    painted: [Option<Painted>; 2],
    mixed: Option<EnvMap>,
    /// What a map is painted on before it is blurred. Gone once a frame paints none.
    canvas: Option<wgpu::Texture>,
    /// Read by the frame being recorded, for the last time.
    done: Vec<wgpu::Texture>,
}

impl Environments {
    pub(super) fn destroy(&self) {
        self.panoramas.values().for_each(Panorama::destroy);
        self.painted.iter().flatten().for_each(|p| p.map.destroy());
        self.mixed.iter().for_each(EnvMap::destroy);
        self.canvas.iter().chain(&self.done).for_each(wgpu::Texture::destroy);
    }

    /// The frame is submitted.
    pub(super) fn submitted(&mut self) {
        self.done.drain(..).for_each(|t| t.destroy());
    }

    /// Lets go of what this frame's environments don't use.
    fn keep(&mut self, used: &[&EnvDesc]) {
        self.panoramas.retain(|id, p| {
            let kept = used.iter().any(|e| e.source == EnvSource::Image(*id));
            if !kept {
                p.destroy();
            }
            kept
        });
        let paints = |i: usize| used.get(i).is_some_and(|e| !matches!(e.source, EnvSource::Image(_)));
        // What was second is first once a change is over.
        if let Some(EnvDesc { source: EnvSource::Studio(studio), .. }) = used.first()
            && self.painted[1].as_ref().is_some_and(|p| matches!(&p.of, Some(PaintedOf::Studio(s)) if s == studio))
        {
            self.painted.swap(0, 1);
        }
        for i in 0..2 {
            if !paints(i) && let Some(old) = self.painted[i].take() {
                old.map.destroy();
            }
        }
        if used.len() < 2 && let Some(old) = self.mixed.take() {
            old.destroy();
        }
    }
}

/// What a frame is lit by.
pub(super) struct Surroundings {
    pub(super) view: wgpu::TextureView,
    light: wgpu::Buffer,
    pub(super) intensity: f32,
    pub(super) rotation: Mat3,
}

impl Surroundings {
    /// Puts the nine colours in a frame's uniforms.
    pub(super) fn light(&self, enc: &mut Recorder, frame: &wgpu::Buffer) {
        enc.encoder.copy_buffer_to_buffer(&self.light, 0, frame, std::mem::offset_of!(FrameU, env_light) as u64, Some(LIGHT_BYTES));
    }
}

/// The passes that make environments, built when a scene first has one.
#[derive(Default)]
pub(super) struct EnvPasses {
    made: OnceCell<Made>,
}

struct Made {
    blur: (wgpu::BindGroupLayout, wgpu::RenderPipeline),
    copy: wgpu::RenderPipeline,
    studio: (wgpu::BindGroupLayout, wgpu::RenderPipeline),
    /// Two environments' levels, made when there are two.
    mix: (wgpu::BindGroupLayout, std::cell::OnceCell<wgpu::RenderPipeline>),
    module: wgpu::ShaderModule,
    light: (wgpu::BindGroupLayout, wgpu::ComputePipeline),
    add: (wgpu::BindGroupLayout, wgpu::ComputePipeline),
}

impl Made {
    fn make_mix(&self, device: &wgpu::Device) -> wgpu::RenderPipeline {
        crate::passes::fullscreen(device, &self.mix.0, &self.module, "fs_mix", &[HDR_FORMAT], None, &[])
    }
}

impl EnvPasses {
    fn get(&self, device: &wgpu::Device) -> &Made {
        self.made.get_or_init(|| {
            use crate::passes::{fullscreen, layout, module, Slot};
            let module = module(device, "r3d-environment", bare!(include_str!("../shaders/environment.wgsl")));
            let one = layout(device, "r3d-environment-blur", &[Some(Slot::Uniform), Some(Slot::Picture), None, Some(Slot::Sampler)]);
            let two = layout(device, "r3d-environment-mix", &[Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Picture), Some(Slot::Sampler)]);
            let entry = |binding, visibility, ty| wgpu::BindGroupLayoutEntry { binding, visibility, ty, count: None };
            let storage = |read_only| wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None };
            let studio = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-studio"),
                entries: &[entry(4, wgpu::ShaderStages::FRAGMENT, storage(true))],
            });
            let picture = wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false };
            let light = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-environment-light"),
                entries: &[entry(1, wgpu::ShaderStages::COMPUTE, picture), entry(5, wgpu::ShaderStages::COMPUTE, storage(false))],
            });
            let draw = |l: &wgpu::BindGroupLayout, entry| fullscreen(device, l, &module, entry, &[HDR_FORMAT], None, &[]);
            let uniform = wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None };
            let add = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-environment-add"),
                entries: &[(0, uniform), (5, storage(false)), (6, storage(true)), (7, storage(true))].map(|(at, ty)| entry(at, wgpu::ShaderStages::COMPUTE, ty)),
            });
            let compute = |l: &wgpu::BindGroupLayout, name| {
                device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                    label: Some("r3d-environment-light"),
                    layout: Some(&device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-environment-light"), bind_group_layouts: &[Some(l)], immediate_size: 0 })),
                    module: &module,
                    entry_point: Some(name),
                    compilation_options: Default::default(),
                    cache: None,
                })
            };
            let (reduce, sum) = (compute(&light, "cs_light"), compute(&add, "cs_add"));
            let (blur, copy, room) = (draw(&one, "fs_blur"), draw(&one, "fs_copy"), draw(&studio, "fs_studio"));
            Made { blur: (one, blur), copy, studio: (studio, room), mix: (two, Default::default()), light: (light, reduce), add: (add, sum), module }
        })
    }
}

impl Renderer3D {
    /// A panorama from the host: rows of linear RGBA half floats, top first.
    pub fn upload_environment(&mut self, id: u32, half: &[u8], w: u32, h: u32) {
        let (w, h) = (w.max(1), h.max(1));
        if half.len() < (w * h * 8) as usize || w.max(h) > self.device.limits().max_texture_dimension_2d {
            return;
        }
        let texture = mapped(&self.device, "r3d-panorama", (w, h), w.max(h).ilog2() + 1);
        self.queue.write_texture(
            texture.as_image_copy(),
            &half[..(w * h * 8) as usize],
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 8), rows_per_image: None },
            texture.size(),
        );
        if let Some(old) = self.environments.panoramas.insert(id, Panorama::Source(texture)) {
            old.destroy();
        }
    }

    /// The frame's surroundings. `None` without any, or while they can't be drawn.
    pub(super) fn surroundings(&mut self, enc: &mut Recorder, all: &[EnvDesc], programs: &Programs3D) -> Option<Surroundings> {
        let used: Vec<&EnvDesc> = all.iter().take(2).filter(|e| e.weight > 0.0).collect();
        let mut kept = std::mem::take(&mut self.environments);
        kept.keep(&used);
        let paints = used.iter().enumerate().fold(false, |any, (i, e)| self.ready(&mut kept, enc, i, e, programs) || any);
        if !paints {
            kept.done.extend(kept.canvas.take());
        }
        let maps: Vec<(&EnvDesc, &EnvMap)> = used
            .iter()
            .enumerate()
            .filter_map(|(i, e)| {
                let map = match &e.source {
                    EnvSource::Image(id) => match kept.panoramas.get(id)? {
                        Panorama::Ready(m) => m,
                        Panorama::Source(_) => return None,
                    },
                    _ => &kept.painted[i].as_ref()?.map,
                };
                Some((*e, map))
            })
            .collect();
        let lit = match maps[..] {
            [] => None,
            [(e, m)] => Some(Surroundings { view: m.view.clone(), light: m.light.clone(), intensity: e.intensity * e.weight, rotation: e.rotation }),
            [a, b, ..] => {
                let size = (a.1.texture.width().max(b.1.texture.width()), a.1.texture.height().max(b.1.texture.height()));
                if let Some(old) = kept.mixed.take_if(|m| (m.texture.width(), m.texture.height()) != size) {
                    old.destroy();
                }
                let mixed = kept.mixed.get_or_insert_with(|| EnvMap::new(&self.device, size));
                self.mix(enc, mixed, a, b);
                Some(Surroundings { view: mixed.view.clone(), light: mixed.light.clone(), intensity: 1.0, rotation: Mat3::IDENTITY })
            }
        };
        self.environments = kept;
        lit
    }

    /// Brings environment `i`'s map up to date; whether that took the canvas.
    fn ready(&self, kept: &mut Environments, enc: &mut Recorder, i: usize, e: &EnvDesc, programs: &Programs3D) -> bool {
        let (studio, of) = match &e.source {
            EnvSource::Image(id) => {
                let Some(Panorama::Source(source)) = kept.panoramas.get(id) else { return false };
                let source = source.clone();
                let w = source.width().clamp(SKY.0, 4096);
                let map = EnvMap::new(&self.device, (w, w / 2));
                self.blur(enc, &source, &map, 1.0);
                kept.done.push(source);
                kept.panoramas.insert(*id, Panorama::Ready(map));
                return false;
            }
            EnvSource::Studio(studio) => (Some(studio), Some(PaintedOf::Studio(studio.clone()))),
            EnvSource::Shader(shader) => (None, sky_of(shader, programs)),
        };
        if of.is_some() && kept.painted[i].as_ref().is_some_and(|p| p.of == of) {
            return false;
        }
        let size = if studio.is_some() { STUDIO } else { SKY };
        // A change from one to the other paints both sizes: what is recorded reads the first until the next frame.
        kept.done.extend(kept.canvas.take_if(|c| c.width() != size.0));
        if let Some(old) = kept.painted[i].take_if(|p| p.map.texture.width() != size.0) {
            old.map.destroy();
        }
        let canvas = kept.canvas.get_or_insert_with(|| mapped(&self.device, "r3d-environment-canvas", size, size.0.ilog2() + 1));
        let top = level_view(canvas, 0);
        let painted = match (&e.source, studio) {
            (EnvSource::Shader(shader), _) => self.paint_sky(enc, &top, shader, programs),
            (_, Some(studio)) => {
                self.paint_studio(enc, &top, studio);
                true
            }
            _ => false,
        };
        if !painted {
            if let Some(old) = kept.painted[i].take() {
                old.map.destroy();
            }
            return true;
        }
        let map = &kept.painted[i].get_or_insert_with(|| Painted { map: EnvMap::new(&self.device, size), of: None }).map;
        self.blur(enc, canvas, map, if studio.is_some() { 1.0 } else { 0.5 });
        kept.painted[i].as_mut().unwrap().of = of;
        true
    }

    /// False while the sky's shader can't be drawn.
    fn paint_sky(&self, enc: &mut Recorder, target: &wgpu::TextureView, shader: &ShaderUse, programs: &Programs3D) -> bool {
        let Some(program) = programs.get(&shader.program) else { return false };
        let engine: [f32; 8] = [shader.time, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let lights = Uses::default();
        let (buf, at, uses) = self.full_uniforms(program, shader, &lights, bytemuck::cast_slice(&engine));
        let Some(group) = self.user_group(program, &uses, &buf, 32, &self.no_order) else { return false };
        let Some(pipeline) = self.user_pipe(program, Stage::Sky) else { return false };
        let mut pass = enc.over("r3d-sky", target, false);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &at);
        pass.draw(0..3, 0..1);
        true
    }

    fn paint_studio(&self, enc: &mut Recorder, target: &wgpu::TextureView, studio: &StudioDesc) {
        // StudioU, then a PanelU each.
        let mut data = vec![v4(studio.floor, studio.panels.len() as f32), v4(studio.backdrop, 0.0)];
        for p in &studio.panels {
            let (right, up) = panel_axes(p.position);
            let half = [p.width.max(0.0) * 0.5, p.height.max(0.0) * 0.5];
            data.extend([v4(p.position, p.softness), v4(right, half[0]), v4(up, half[1]), v4(p.color, 0.0)]);
        }
        // A storage array has an element at least.
        data.resize(data.len().max(6), [0.0; 4]);
        let u = self.scratch.push(bytemuck::cast_slice(&data));
        let (layout, pipeline) = &self.shared.environment.get(&self.device).studio;
        crate::passes::cover(&self.device, enc, "r3d-studio", target, false, layout, pipeline, &[(4, u.binding())]);
    }

    /// `map` from `source`: its picture blurred for each level's roughness, and its nine colours. `source`'s mips are
    /// filled, so a few samples cover it all and a small bright light doesn't speckle.
    /// `effort` scales how many samples.
    fn blur(&self, enc: &mut Recorder, source: &wgpu::Texture, map: &EnvMap, effort: f32) {
        use wgpu::BindingResource::{Sampler, TextureView};
        Self::fill_mips(&self.shared, source, enc);
        let made = self.shared.environment.get(&self.device);
        let all = source.create_view(&Default::default());
        for l in 0..LEVELS {
            // A sharper level is larger and its lobe narrower: fewer samples do.
            let samples = [1.0, 32.0, 64.0, 128.0, 256.0, 512.0][l as usize] * effort;
            let u = self.scratch.push(bytemuck::cast_slice(&[level_roughness(l), samples, (source.width() * source.height()) as f32, 0.0]));
            let (label, pipeline) = if l == 0 { ("r3d-environment-copy", &made.copy) } else { ("r3d-environment-blur", &made.blur.1) };
            let bindings = [(0, u.binding()), (1, TextureView(&all)), (3, Sampler(&self.shared.sky_sampler))];
            crate::passes::cover(&self.device, enc, label, &level_view(&map.texture, l), false, &made.blur.0, pipeline, &bindings);
        }
        self.reduce(enc, source, &map.light);
    }

    fn mix(&self, enc: &mut Recorder, into: &EnvMap, a: (&EnvDesc, &EnvMap), b: (&EnvDesc, &EnvMap)) {
        use wgpu::BindingResource::{Sampler, TextureView};
        let made = self.shared.environment.get(&self.device);
        let (layout, mix) = &made.mix;
        let pipeline = mix.get_or_init(|| made.make_mix(&self.device));
        let turn = |e: &EnvDesc| turned(e.rotation, e.intensity * e.weight);
        let ([a0, a1, a2], [b0, b1, b2]) = (turn(a.0), turn(b.0));
        let uniforms = |l: u32| self.scratch.push(bytemuck::cast_slice(&[[l as f32, 0.0, 0.0, 0.0], a0, a1, a2, b0, b1, b2]));
        for l in 0..LEVELS {
            let u = uniforms(l);
            let bindings = [(0, u.binding()), (1, TextureView(&a.1.view)), (2, TextureView(&b.1.view)), (3, Sampler(&self.shared.sky_sampler))];
            crate::passes::cover(&self.device, enc, "r3d-environment-mix", &level_view(&into.texture, l), false, layout, pipeline, &bindings);
        }
        let (layout, pipeline) = &made.add;
        let u = uniforms(0);
        let entry = |binding, resource| wgpu::BindGroupEntry { binding, resource };
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-environment-add"),
            layout,
            entries: &[entry(0, u.binding()), entry(5, into.light.as_entire_binding()), entry(6, a.1.light.as_entire_binding()), entry(7, b.1.light.as_entire_binding())],
        });
        let mut pass = enc.compute("r3d-environment-add");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(1, 1, 1);
    }

    /// Reduces a panorama, whose mips are filled, to nine colours.
    fn reduce(&self, enc: &mut Recorder, panorama: &wgpu::Texture, into: &wgpu::Buffer) {
        let level = (0..panorama.mip_level_count()).find(|l| panorama.height() >> l <= 64).unwrap_or(0);
        let (layout, pipeline) = &self.shared.environment.get(&self.device).light;
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-environment-light"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&level_view(panorama, level)) },
                wgpu::BindGroupEntry { binding: 5, resource: into.as_entire_binding() },
            ],
        });
        let mut pass = enc.compute("r3d-environment-light");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(1, 1, 1);
    }
}

/// World to panorama directions, columns, with `w` beside the first.
pub(super) fn turned(rotation: Mat3, w: f32) -> [[f32; 4]; 3] {
    let t = rotation.transpose();
    [v4(t.x_axis, w), v4(t.y_axis, 0.0), v4(t.z_axis, 0.0)]
}

/// Which way a panel's width and height run, as the origin sees it: upright, or along the depth when it is overhead.
fn panel_axes(position: Vec3) -> (Vec3, Vec3) {
    let to = position.try_normalize().unwrap_or(Vec3::Z);
    let up = if to.y.abs() > 0.999 { Vec3::Z } else { Vec3::Y };
    let right = to.cross(up).normalize();
    (right, right.cross(to))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panel_faces_the_origin_upright() {
        for p in [Vec3::new(3.0, 2.0, 1.0), Vec3::NEG_X, Vec3::new(0.0, 5.0, 0.0), Vec3::ZERO] {
            let (right, up) = panel_axes(p);
            assert!((right.length() - 1.0).abs() < 1e-5 && (up.length() - 1.0).abs() < 1e-5);
            assert!(right.dot(up).abs() < 1e-5 && right.dot(p).abs() < 1e-4 && up.dot(p).abs() < 1e-4);
        }
        assert!(panel_axes(Vec3::new(3.0, 1.0, 0.0)).1.y > 0.9);
    }
}
