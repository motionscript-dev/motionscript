//! An outline's lines by kind, or of some objects only: found between texels at twice the picture's size, then drawn.

use super::traced::target;
use super::*;
use crate::passes::{Over, cover};

pub(super) struct LineTarget {
    size: (u32, u32),
    seen: wgpu::TextureView,
    near: wgpu::TextureView,
    /// How near what has no lines is, where not all has.
    before: Option<wgpu::TextureView>,
    marks: wgpu::TextureView,
}

impl LineTarget {
    pub(super) fn textures(&self) -> impl Iterator<Item = &wgpu::Texture> {
        [&self.seen, &self.near, &self.marks].into_iter().chain(&self.before).map(|v| v.texture())
    }
}

impl Renderer3D {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_lines(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, f: &Frame, o: &OutlineDesc, single: bool) {
        let kinds = [(o.crease, 2.0), (o.edge, 0.0)].into_iter().filter(|((color, weight), _)| *weight > 0.0 && color.w > 0.0);
        if kinds.clone().next().is_none() || o.only.as_ref().is_some_and(|only| only.is_empty()) {
            return;
        }
        let k = if !single && width.max(height) * 2 <= self.device.limits().max_texture_dimension_2d { 2 } else { 1 };
        self.ensure_lines((width * k, height * k), o.only.is_some());
        let Some(to) = &self.lines else { return };
        let of = |it: &draws::Item| o.only.as_ref().is_none_or(|only| only.binary_search(&it.made.0).is_ok());
        let mut draw = |near: &wgpu::TextureView, own: bool| {
            let mut pass = enc.render(
                "r3d-lined",
                &[Some(wgpu::RenderPassColorAttachment { view: &to.seen, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: if own { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard } } })],
                Some(wgpu::RenderPassDepthStencilAttachment { view: near, depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }), stencil_ops: None }),
            );
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.items().filter(|it| it.solid && of(it) == own) {
                self.draw_told_whole(&mut pass, f, it, Told::Seen);
            }
        };
        if let Some(before) = &to.before {
            draw(before, false);
        }
        draw(&to.near, true);
        use wgpu::BindingResource::TextureView;
        let passes = &self.shared.passes;
        let Some(pipeline) = self.pipe(Program::Over(Over::Lines)) else { return };
        cover(&self.device, enc, "r3d-lines", &to.marks, false, &passes.layout(Over::Lines), &pipeline, &[(1, TextureView(&to.seen)), (2, TextureView(&to.near)), (3, TextureView(to.before.as_ref().unwrap_or(&to.near)))]);
        let over = Over::Line(self.format);
        let Some(pipeline) = self.pipe(Program::Over(over)) else { return };
        for ((color, weight), kind) in kinds {
            let u = self.scratch.push(bytemuck::cast_slice(&[[weight * 0.5 * k as f32, k as f32, f32::from(single), kind], color.to_array()]));
            cover(&self.device, enc, "r3d-line", target, true, &passes.layout(over), &pipeline, &[(0, u.binding()), (4, TextureView(&to.marks))]);
        }
    }

    fn ensure_lines(&mut self, size: (u32, u32), some: bool) {
        if self.lines.as_ref().is_some_and(|t| t.size == size && (t.before.is_some() || !some)) {
            return;
        }
        self.lines.take().iter().flat_map(LineTarget::textures).for_each(wgpu::Texture::destroy);
        let make = |format| target(&self.device, size, 1, format, wgpu::TextureUsages::TEXTURE_BINDING);
        self.lines = Some(LineTarget { size, seen: make(Told::Seen.format()), near: make(DEPTH_FORMAT), before: some.then(|| make(DEPTH_FORMAT)), marks: make(wgpu::TextureFormat::R8Unorm) });
    }
}
