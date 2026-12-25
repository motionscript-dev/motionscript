//! Indirect light: the opaque scene at half size or less and a little past the picture's edges, and what each point of it sees of its
//! surroundings and is lit by from what stands near, before anything is lit.

use super::*;
use crate::passes::{Slot, cover_area, fullscreen, layout, module};
use crate::scene::IndirectDesc;

/// Its passes, on one layout.
pub(super) struct IndirectPasses {
    layout: wgpu::BindGroupLayout,
    module: wgpu::ShaderModule,
    pub(super) pipelines: [std::cell::OnceCell<wgpu::RenderPipeline>; PASSES.len()],
}

/// Gathering and evening out, of occlusion alone and with a bounce, and evening out once more, the same for both.
const PASSES: [(&str, Option<bool>); 5] = [("fs_gather", Some(false)), ("fs_even", Some(false)), ("fs_gather", Some(true)), ("fs_even", Some(true)), ("fs_wider", None)];

/// Which of them a frame takes. The others aren't made: each is a tenth of a second and more to compile.
pub(super) fn passes(bounce: bool) -> [usize; 3] {
    if bounce { [2, 3, 4] } else { [0, 1, 4] }
}

/// How far, by default, what stands near is looked for: a part of what the picture is high where the camera looks.
const REACH: f32 = 0.2;
/// How thick things are taken to be, of the reach.
const THICKNESS: f32 = 0.25;
/// The largest wide view, in texels of the picture alone: half of 1080p. A larger picture's is no finer.
const LARGEST: f32 = 960.0 * 540.0;
/// How far the wide view goes on past the picture's edges, of its height.
const MARGIN: f32 = 0.08;

/// What a frame's indirect light takes.
#[derive(Clone, Copy)]
pub(super) struct Indirect {
    reach: f32,
    thickness: f32,
    strength: f32,
    pub(super) bounce: f32,
}

/// The wide view.
#[derive(Clone, Copy)]
pub(super) struct WideView {
    /// How many of the picture's pixels a texel is wide.
    texel: f32,
    /// Its texels, and how many of them lie past the picture to each side.
    pub(super) size: (u32, u32),
    margin: u32,
}

impl Indirect {
    /// `looks`: how far off the camera looks.
    pub(super) fn new(asked: &IndirectDesc, eye: &Eye, looks: f32) -> Option<Indirect> {
        let (reach, own) = Self::reach(asked, eye, looks)?;
        Some(Indirect {
            reach,
            // A long look makes nothing thicker.
            thickness: reach.min(own) * THICKNESS,
            strength: asked.strength,
            bounce: asked.bounce.max(0.0),
        })
    }

    /// How far off things are looked for, and how far the renderer would by itself; nothing where there is no indirect light.
    pub(super) fn reach(asked: &IndirectDesc, eye: &Eye, looks: f32) -> Option<(f32, f32)> {
        let own = 2.0 / eye.proj.y_axis.y.abs() * if eye.ortho { 1.0 } else { looks } * REACH;
        let reach = asked.reach + asked.own_reach * own;
        (asked.strength > 0.0 && reach > 0.0).then_some((reach, own))
    }
}

impl WideView {
    pub(super) fn new(w: u32, h: u32) -> WideView {
        let (w, h) = (w as f32, h as f32);
        let texel = (w * h / LARGEST).sqrt().max(2.0);
        let margin = (h / texel * MARGIN).ceil() as u32;
        WideView { texel, size: ((w / texel).ceil() as u32 + 2 * margin, (h / texel).ceil() as u32 + 2 * margin), margin }
    }

    /// The part of it that is looked from, and not only at: no further past the picture than evening out and its own edge reach.
    pub(super) fn inner(&self) -> [u32; 4] {
        let past = self.margin.saturating_sub(5);
        [past, past, self.size.0 - 2 * past, self.size.1 - 2 * past]
    }

    /// How the picture's projection becomes the wide view's: (scale, offset).
    fn onto(&self, w: u32, h: u32) -> (Vec2, Vec2) {
        let size = Vec2::new(self.size.0 as f32, self.size.1 as f32);
        let scale = Vec2::new(w as f32, h as f32) / (self.texel * size);
        let offset = scale + 2.0 * self.margin as f32 / size - 1.0;
        (scale, Vec2::new(offset.x, -offset.y))
    }

    /// `frame` as it says where the wide view is, and the one the wide view is drawn with.
    pub(super) fn frames(&self, frame: &mut FrameU, eye: &Eye, w: u32, h: u32) -> FrameU {
        let (scale, offset) = self.onto(w, h);
        let to = Mat4::from_translation(offset.extend(0.0)) * Mat4::from_scale(scale.extend(1.0));
        let wide = Eye { world: eye.world, view: eye.view, proj: to * eye.proj, ortho: eye.ortho, blur: None };
        frame.wide_rays = wide.rays(self.size);
        let margin = self.margin as f32;
        let drawn = FrameU {
            proj: mat(wide.proj),
            places: [-1.0, -1.0, -1.0, frame.places[3]],
            reflections: [0.0; 4],
            wide: [-1.0 - margin, self.texel, scale.x, scale.y],
            ..*frame
        };
        frame.wide = [margin, 1.0 / self.texel, 1.0, 1.0];
        drawn
    }
}

impl Eye {
    /// From a texel's place in a picture of that size to view space at a distance of one: scale, offset.
    fn rays(&self, (w, h): (u32, u32)) -> [f32; 4] {
        let [ox, oy] = self.offset();
        let (x, y) = (self.proj.x_axis.x, self.proj.y_axis.y);
        [2.0 / w as f32 / x, -2.0 / h as f32 / y, (ox - 1.0) / x, (oy + 1.0) / y]
    }
}

impl Shared3D {
    pub(super) fn indirect(&self) -> &IndirectPasses {
        self.indirect.get_or_init(|| IndirectPasses {
            layout: layout(&self.device, "r3d-indirect", &[Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Texels)]),
            module: module(&self.device, "r3d-indirect", include_str!("../shaders/indirect.wgsl")),
            pipelines: Default::default(),
        })
    }

    pub(super) fn make_indirect(&self, i: usize) -> wgpu::RenderPipeline {
        let IndirectPasses { layout, module, .. } = self.indirect();
        let (entry, bounce) = PASSES[i];
        let bounce = bounce.map(|on| ("BOUNCE", on as u32 as f64));
        fullscreen(&self.device, layout, module, entry, HDR_FORMAT, None, bounce.as_slice())
    }
}

impl Renderer3D {
    /// What reaches each point of the wide view, from its shapes and the light they send.
    pub(super) fn draw_indirect(&self, encoder: &mut Recorder, frame: &FrameU, o: &Indirect, view: &WideView) {
        let made = self.shared.indirect();
        let wide = self.wide.as_ref().unwrap();
        // A sampled frame's samples each look other ways.
        let [x, y] = if self.sample.active { self.sample.light.map(|l| l * 0.5 + 0.5) } else { [0.0; 2] };
        let u = self.scratch.push(bytemuck::cast_slice(&[
            frame.wide_rays,
            [view.size.0 as f32, view.size.1 as f32, frame.camera[3], view.margin as f32],
            [o.reach, o.thickness, o.strength, o.bounce],
            [x, y, (x + y).fract(), 0.0],
        ]));
        let area = Some(view.inner());
        use wgpu::BindingResource::{Sampler, TextureView};
        let (shape, light, found) = (&wide.layers[0], &wide.layers[1], &wide.layers[2]);
        let [gather, even, wider] = passes(o.bounce > 0.0).map(|i| made.pipelines[i].get_or_init(|| self.shared.make_indirect(i)));
        for (label, pipeline, from, into) in [("r3d-gather", gather, light, found), ("r3d-even", even, found, light), ("r3d-even", wider, light, found)] {
            let bindings = [(0, u.binding()), (1, TextureView(shape)), (2, TextureView(from)), (3, Sampler(&self.shared.passes.linear)), (4, TextureView(&wide.far_sides))];
            cover_area(&self.device, encoder, label, into, false, &made.layout, pipeline, &bindings, area);
        }
    }
}
