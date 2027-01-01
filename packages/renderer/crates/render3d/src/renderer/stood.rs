//! What the GPU writes of the world rays go through, each frame (`shaders/stood.wgsl`): where the scripts and heights of things have
//! put their vertices, where they are cut away, and what only the GPU knows of their meshes.

use super::rays::World;
use super::scene_passes::How;
use super::*;

/// `STOOD_WIDE` in shaders/stood.wgsl, and as wide the squares of cells lie (`vs_cells`).
const WIDE: u32 = 4096;
const CELLS_WIDE: u32 = 2048;
/// `ROW` in shaders/stood.wgsl.
const ROW: u32 = 64 * 1024;
/// How finely what is cut away is looked at: so many cells along a triangle's side, and at least.
const FINEST: u32 = 256;
const COARSEST: u32 = 8;
/// Copies of what an author's shader draws may differ. More than these are taken to be alike.
const MOST_APART: u32 = 64;

pub(super) const STOOD_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba32Float;
pub(super) const CELLS_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R8Unorm;
/// A square of cells (`vs_cells`).
pub(super) const SQUARES: [Option<wgpu::VertexBufferLayout<'static>>; 1] =
    [Some(wgpu::VertexBufferLayout { array_stride: 16, step_mode: wgpu::VertexStepMode::Instance, attributes: &[wgpu::VertexAttribute { format: wgpu::VertexFormat::Uint32x4, offset: 0, shader_location: 0 }] })];

/// The tree over things: where its nodes are, and the list of them by rows.
#[derive(Clone, Default)]
pub(super) struct Top {
    pub(super) nodes: u32,
    pub(super) list: u32,
    pub(super) rows: Vec<u32>,
}

/// What is moved, of one item.
#[derive(Clone)]
pub(super) struct Moved {
    /// The first of its copies' texels; how many vertices and triangles each has.
    pub(super) texel: u32,
    pub(super) vertices: u32,
    pub(super) triangles: u32,
    /// The mesh, and how many of its nodes are in each row.
    pub(super) mesh: (u64, (u32, u32)),
    pub(super) rows: Vec<u32>,
    /// Where its copies' places are listed.
    pub(super) slots: u32,
}

/// What is cut away, of one item: its squares, from where, and where their bits go.
#[derive(Clone)]
pub(super) struct Cut {
    pub(super) triangles: u32,
    /// The copies that are looked at, by place.
    pub(super) copies: Vec<u32>,
    pub(super) side: u32,
    pub(super) row: u32,
    pub(super) bits: u32,
}

impl Cut {
    /// Of `copies`, each by itself where an author's shader (`own`) says what is there.
    pub(super) fn new(own: bool, triangles: u32, copies: std::ops::Range<u32>) -> Cut {
        let apart = if own && copies.len() as u32 <= MOST_APART { copies.len() } else { 1 };
        Cut { triangles, copies: copies.take(apart).collect(), side: FINEST, row: 0, bits: 0 }
    }

    fn squares(&self) -> u32 {
        self.triangles * self.copies.len() as u32
    }

    fn rows(&self) -> u32 {
        self.squares().div_ceil(CELLS_WIDE / self.side) * self.side
    }

    /// How many vec4s the bits of all it looks at take, and those of one copy.
    pub(super) fn room(&self) -> u32 {
        self.room_each() * self.copies.len() as u32
    }

    pub(super) fn room_each(&self) -> u32 {
        (self.triangles * (self.side * self.side / 32)).div_ceil(4)
    }
}

/// How fine each is, so that all fit in one picture, and where in it they lie. False where they never do.
pub(super) fn laid_out(cuts: &mut [&mut Cut], tallest: u32) -> bool {
    let tall = |cuts: &[&mut Cut]| cuts.iter().map(|c| c.rows() as u64).sum::<u64>();
    while tall(cuts) > CELLS_WIDE as u64 {
        // The one that takes the most, the first of those.
        let Some(most) = cuts.iter_mut().filter(|c| c.side > COARSEST).rev().max_by_key(|c| c.rows()) else { break };
        most.side /= 2;
    }
    let mut row = 0;
    for c in cuts.iter_mut() {
        c.row = row;
        row = row.saturating_add(c.rows());
    }
    row <= tallest
}

/// One item's.
pub(super) struct Work {
    pub(super) uniform: u32,
    pub(super) moved: Option<Moved>,
    pub(super) cut: Option<Cut>,
    /// Whole buffers, and where they go.
    pub(super) copied: Vec<(wgpu::Buffer, u32)>,
}

#[derive(Default)]
pub(super) struct Worked {
    pub(super) works: Vec<Work>,
    pub(super) tops: Vec<Top>,
    /// Texels taken by what is moved.
    pub(super) texels: u32,
    stood: Option<(wgpu::Texture, wgpu::TextureView)>,
    cells: Option<(wgpu::Texture, wgpu::TextureView)>,
}

impl Worked {
    pub(super) fn destroy(&mut self) {
        [&mut self.stood, &mut self.cells].into_iter().filter_map(Option::take).for_each(|t| t.0.destroy());
        self.works.clear();
    }

    pub(super) fn stood_rows(&self) -> u32 {
        self.texels.div_ceil(WIDE).next_power_of_two()
    }

    fn cells_rows(&self) -> u32 {
        self.works.iter().filter_map(|w| w.cut.as_ref()).map(|c| c.row + c.rows()).max().unwrap_or(0).next_power_of_two()
    }

    /// Room for both pictures; none is kept that isn't asked for.
    pub(super) fn make_room(&mut self, device: &wgpu::Device) {
        let (stood, cells) = (if self.texels > 0 { self.stood_rows() } else { 0 }, if self.works.iter().any(|w| w.cut.is_some()) { self.cells_rows() } else { 0 });
        for (kept, label, format, wide, rows) in [(&mut self.stood, "r3d-stood", STOOD_FORMAT, WIDE, stood), (&mut self.cells, "r3d-cells", CELLS_FORMAT, CELLS_WIDE, cells)] {
            if kept.as_ref().map_or(0, |k| k.0.height()) == rows {
                continue;
            }
            kept.take().iter().for_each(|k| k.0.destroy());
            if rows > 0 {
                let texture = device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: wide, height: rows, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                });
                let view = texture.create_view(&Default::default());
                *kept = Some((texture, view));
            }
        }
    }
}

pub(super) struct StoodPasses {
    layout: wgpu::BindGroupLayout,
    module: Arc<Module>,
}

pub(super) const STOOD_WGSL: &str = concat!(include_str!("../shaders/stood.wgsl"), include_str!("../shaders/mesh/trace.wgsl"));

impl StoodPasses {
    fn new(device: &wgpu::Device) -> StoodPasses {
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::COMPUTE, ty, count: None };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-stood"),
            entries: &[
                entry(0, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }),
                entry(1, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }),
                entry(2, wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }),
            ],
        });
        StoodPasses { module: Module::of("r3d-stood", || STOOD_WGSL.into()), layout }
    }

    pub(super) fn make(&self, device: &wgpu::Device, entry: &'static str) -> Making {
        Working::of(device, &[Some(&self.layout)], &self.module, entry, &[])
    }
}

impl Shared3D {
    pub(super) fn stood(&self) -> &StoodPasses {
        self.stood.get_or_init(|| StoodPasses::new(&self.device))
    }
}

impl Renderer3D {
    /// Writes the GPU's own part of `world`, before any ray is sent.
    pub(super) fn stand_world(&self, world: &World, enc: &mut Recorder, f: &Frame, around: &bounced::Sky) {
        let (worked, Some(buffer)) = (&world.worked, world.buffer()) else { return };
        if worked.works.is_empty() {
            return;
        }
        let items: HashMap<u32, &Item> = f.draws.items().map(|it| (it.uniform, it)).collect();
        for (from, to) in worked.works.iter().flat_map(|w| &w.copied) {
            enc.encoder.copy_buffer_to_buffer(from, 0, buffer, *to as u64 * 16, from.size());
        }
        let passes = self.shared.stood();
        let bound = |words: [[u32; 4]; 3], picture: &wgpu::TextureView| {
            let u = self.scratch.push(bytemuck::cast_slice(&words));
            let entries = [u.binding(), buffer.as_entire_binding(), wgpu::BindingResource::TextureView(picture)];
            let entries: Vec<_> = entries.into_iter().zip(0..).map(|(resource, binding)| wgpu::BindGroupEntry { binding, resource }).collect();
            self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-stood"), layout: &passes.layout, entries: &entries })
        };
        let run = |pass: &mut wgpu::ComputePass, entry: &'static str, group: &wgpu::BindGroup, count: u32| {
            let Some(pipeline) = self.ray_pass(entry, 0, 0) else { return };
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.dispatch_workgroups(count.min(ROW).div_ceil(64), count.div_ceil(ROW), 1);
        };

        if let Some((_, stood)) = &worked.stood {
            let mut pass = enc.over("r3d-stand", stood, false);
            pass.set_bind_group(0, &f.standins, &[]);
            for (w, m) in worked.works.iter().filter_map(|w| Some((w, w.moved.as_ref()?))) {
                let it = items[&w.uniform];
                let key = f.key(it, How { into: Into::Stand, flip: false }, false);
                let user = it.shader(Into::Stand);
                let pipeline = match user {
                    Some(u) => f.users[u].as_ref().and_then(|d| self.user_pipe(&d.program, Stage::Draw(key))),
                    None => self.pipe(Program::Draw(key)),
                };
                let Some(pipeline) = pipeline else { continue };
                pass.set_pipeline(&pipeline);
                self.bind_look(&mut pass, f, it, user, key);
                self.bind_draw(&mut pass, it, it.uniform);
                self.bind_vertices(&mut pass, f, it);
                pass.draw(0..m.vertices, it.first_instance..it.first_instance + it.instances);
            }
            drop(pass);
            let mut pass = enc.compute("r3d-stood");
            for (w, m) in worked.works.iter().filter_map(|w| Some((w, w.moved.as_ref()?))) {
                let copies = items[&w.uniform].instances;
                let (nodes, triangles, list) = world.lies(&m.mesh);
                let words = |before, count| [[copies, m.triangles, m.texel, m.vertices], [nodes, triangles, 0, 0], [list, before, count, m.slots]];
                run(&mut pass, "stand_triangles", &bound(words(0, 0), stood), copies * m.triangles);
                let mut before = 0;
                for count in &m.rows {
                    run(&mut pass, "stand_nodes", &bound(words(before, *count), stood), copies * count);
                    before += count;
                }
            }
            for top in &worked.tops {
                let mut before = 0;
                for count in &top.rows {
                    run(&mut pass, "stand_things", &bound([[0; 4], [top.nodes, 0, 0, 0], [top.list, before, *count, 0]], stood), *count);
                    before += count;
                }
            }
        }

        if let Some((texture, cells)) = &worked.cells {
            let mut squares: Vec<[u32; 4]> = Vec::new();
            let mut runs = Vec::new();
            for (w, c) in worked.works.iter().filter_map(|w| Some((w, w.cut.as_ref()?))) {
                let (from, across) = (squares.len() as u32, CELLS_WIDE / c.side);
                squares.extend(c.copies.iter().flat_map(|copy| (0..c.triangles).map(move |t| (*copy, t))).zip(0..).map(|((copy, t), i)| {
                    let (x, y) = (i % across * c.side, i / across * c.side + c.row);
                    [x | y << 16, t, copy, c.side | texture.height() << 16]
                }));
                runs.push((w, c, from..squares.len() as u32));
            }
            let vertices = init_buffer(&self.device, &self.queue, "r3d-squares", bytemuck::cast_slice(&squares), wgpu::BufferUsages::VERTEX);
            let sh = &self.shared;
            let group = self.frame_group_of(&self.frame_buf, &sh.no_shadow, &sh.no_layers, &sh.far, around.view, &sh.no_layers, Some([buffer, buffer]));
            let mut pass = enc.over("r3d-cells", cells, false);
            pass.set_bind_group(0, &group, &[]);
            pass.set_vertex_buffer(0, vertices.slice(..));
            for (w, _, run) in &runs {
                if self.bind_hit(&mut pass, f, items[&w.uniform], Into::Cells) {
                    pass.draw(0..6, run.clone());
                }
            }
            drop(pass);
            let mut pass = enc.compute("r3d-cells-packed");
            for (_, c, _) in &runs {
                for k in 0..c.copies.len() as u32 {
                    let words = [[c.triangles, c.side, c.row, CELLS_WIDE / c.side], [c.bits + k * c.room_each(), k * c.triangles, 0, 0], [0; 4]];
                    run(&mut pass, "pack_cells", &bound(words, cells), c.triangles * (c.side * c.side / 32));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_passes_are_sound() {
        crate::programs::validated(STOOD_WGSL);
    }

    #[test]
    fn what_is_cut_away_is_looked_at_as_finely_as_there_is_room_for() {
        let cut = |triangles| Cut { triangles, copies: vec![0], side: FINEST, row: 0, bits: 0 };
        let (mut leaf, mut tree) = (cut(2), cut(20_000));
        assert!(laid_out(&mut [&mut leaf, &mut tree], 8192));
        // The small one stays fine.
        assert_eq!((leaf.side, tree.side), (FINEST, 8));
        assert!(leaf.row + leaf.rows() <= tree.row && tree.row + tree.rows() <= CELLS_WIDE);
        assert!(!laid_out(&mut [&mut cut(2_000_000)], 8192));
    }
}
