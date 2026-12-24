//! The indirect layer: what each opaque point sees of its surroundings, before anything is lit.

use super::*;
use crate::passes::{Slot, cover, fullscreen, layout, module};

/// Its two passes, on one layout.
pub(super) struct IndirectPasses {
    layout: wgpu::BindGroupLayout,
    occlusion: wgpu::RenderPipeline,
    upsample: wgpu::RenderPipeline,
}

#[derive(Clone, Copy)]
pub(super) struct Occlusion {
    pub(super) radius: f32,
    pub(super) intensity: f32,
}

impl Shared3D {
    fn indirect(&self) -> &IndirectPasses {
        self.indirect.get_or_init(|| {
            let l = layout(&self.device, "r3d-indirect", &[Some(Slot::Uniform), Some(Slot::Texels), Some(Slot::Picture), Some(Slot::Sampler)]);
            let m = module(&self.device, "r3d-indirect", include_str!("../shaders/indirect.wgsl"));
            let make = |entry| fullscreen(&self.device, &l, &m, entry, HDR_FORMAT, None);
            IndirectPasses { occlusion: make("fs_occlusion"), upsample: make("fs_upsample"), layout: l }
        })
    }
}

impl Renderer3D {
    /// Fills `layer` from the depth and normal pass.
    pub(super) fn draw_indirect_layer(&self, encoder: &mut Recorder, layer: u32, eye: &Eye, width: u32, height: u32, o: Occlusion) {
        let passes = self.shared.indirect();
        let from = self.prepass.as_ref().unwrap();
        let levels = &self.layers.as_ref().unwrap().levels[layer as usize];
        let [ox, oy] = eye.offset();
        let u = self.scratch.push(bytemuck::cast_slice(&[
            [eye.proj.x_axis.x, eye.proj.y_axis.y, if eye.ortho { 1.0 } else { 0.0 }, FAR],
            [width as f32, height as f32, ox, oy],
            [o.radius, o.intensity, 0.0, 0.0],
        ]));
        use wgpu::BindingResource::{Sampler, TextureView};
        let mut draw = |label, target, pipeline, second| {
            let bindings = [(0, u.binding()), (1, TextureView(&from.distance)), (2, TextureView(second)), (3, Sampler(&self.shared.passes.linear))];
            cover(&self.device, encoder, label, target, false, &passes.layout, pipeline, &bindings);
        };
        draw("r3d-occlusion", &levels[1], &passes.occlusion, &from.normal);
        draw("r3d-indirect", &levels[0], &passes.upsample, &levels[1]);
    }
}
