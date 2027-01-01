//! The built-in effects' pipelines. Each is made when something is first drawn with it; a page has it compiled beside its
//! own work before that (`web/src/effects/_programs.ts`), and shows no frame that lacks it.

use std::cell::OnceCell;

use crate::effects::{module, EFFECTS};

/// An effect's pass, and its prefilter pass if it has one.
pub type EffectProgram = (wgpu::RenderPipeline, Option<wgpu::RenderPipeline>);

pub struct EffectPrograms {
    layout: wgpu::PipelineLayout,
    format: wgpu::TextureFormat,
    made: Vec<OnceCell<EffectProgram>>,
}

impl EffectPrograms {
    pub fn new(device: &wgpu::Device, inputs: &wgpu::BindGroupLayout, format: wgpu::TextureFormat) -> Self {
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("effect"),
            bind_group_layouts: &[Some(inputs)],
            immediate_size: 0,
        });
        Self { layout, format, made: EFFECTS.iter().map(|_| OnceCell::new()).collect() }
    }

    pub fn has(&self, index: u32) -> bool {
        (index as usize) < self.made.len()
    }

    pub fn get(&self, device: &wgpu::Device, index: u32) -> &EffectProgram {
        self.made[index as usize].get_or_init(|| self.make(device, index))
    }

    pub fn make(&self, device: &wgpu::Device, index: u32) -> EffectProgram {
        let (name, body) = EFFECTS[index as usize];
        let (source, prefilter) = module(body);
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some(name),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        });
        let pass = |entry: &str| {
            ms_render3d::kept::draws(device, (), wgpu::RenderPipelineDescriptor {
                label: Some(name),
                layout: Some(&self.layout),
                vertex: wgpu::VertexState { module: &module, entry_point: Some("vs_effect"), compilation_options: Default::default(), buffers: &[] },
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &module,
                    entry_point: Some(entry),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState { format: self.format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        (pass("fs_effect"), prefilter.then(|| pass("fs_prefilter")))
    }
}
