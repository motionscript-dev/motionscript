//! What hides the soft boxes, in pictures of their own: rays from each point of the wide view, a part of them each, and then their
//! average along the surface, twice. The scene reads them where a shadow is wide (mesh/panels.wgsl).

use super::*;

/// The wide view's layers with them, and the first of the two the scene reads. The two after those are for on the way.
pub(super) const LAYERS: u32 = 7;
pub(super) const LAYER: u32 = 3;

/// Its passes.
pub(super) struct PanelPasses {
    find: wgpu::RenderPipeline,
    cast: wgpu::RenderPipeline,
    even: wgpu::RenderPipeline,
    wider: wgpu::RenderPipeline,
}

impl Shared3D {
    fn panels(&self) -> &PanelPasses {
        self.panels.get_or_init(|| {
            let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-panels"), bind_group_layouts: &[Some(&self.frame_layout)], immediate_size: 0 });
            let make = |entry| {
                let module = self.mesh_module(&[], &["vs_panels", entry]);
                let into = Some(wgpu::ColorTargetState { format: HDR_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL });
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some(entry),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module: &module, entry_point: Some("vs_panels"), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState { module: &module, entry_point: Some(entry), compilation_options: Default::default(), targets: &[into.clone(), into] }),
                    multiview_mask: None,
                    cache: None,
                })
            };
            PanelPasses { find: make("fs_panels_find"), cast: make("fs_panels"), even: make("fs_panels_even"), wider: make("fs_panels_wider") }
        })
    }
}

impl Renderer3D {
    /// The soft boxes' pictures, from the wide view's shapes.
    pub(super) fn draw_panels(&self, encoder: &mut Recorder, shadow: &wgpu::TextureView, sky: &wgpu::TextureView, view: &WideView) {
        let passes = self.shared.panels();
        let wide = self.wide.as_ref().unwrap();
        let [x, y, w, h] = view.inner();
        let shape = wide.some(0, 1);
        let [first, second] = [LAYER, LAYER + 2].map(|i| wide.some(i, 2));
        let none = &self.shared.no_layers;
        // What there is to find is told for four by four texels, in a corner of the layers.
        let corner = [x / 4, y / 4, w / 4 + 2, h / 4 + 2];
        for (label, pipeline, from, into, [x, y, w, h]) in [
            ("r3d-panels-find", &passes.find, none, LAYER + 2, corner),
            ("r3d-panels", &passes.cast, &second, LAYER, view.inner()),
            ("r3d-panels-even", &passes.even, &first, LAYER + 2, view.inner()),
            ("r3d-panels-even", &passes.wider, &second, LAYER, view.inner()),
        ] {
            let group = self.frame_group_for(&self.frame_buf, shadow, from, &self.shared.far, sky, &shape);
            let into = [into, into + 1].map(|i| {
                let ops = wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store };
                Some(wgpu::RenderPassColorAttachment { view: &wide.layers[i as usize], depth_slice: None, resolve_target: None, ops })
            });
            let mut pass = encoder.render(label, &into, None);
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.set_scissor_rect(x, y, w, h);
            pass.draw(0..3, 0..1);
        }
    }
}
