//! A material's layer stack: the storage block `mesh/stack.wgsl`'s `paint_stack` reads, and the atlas its pictures are
//! drawn into. The atlas holds every picture of a stack in one texture, in the toon ramp's slot, which a lit
//! material has no other use for: the fragment stage may bind 16 textures in all.

use super::*;

/// One tile's picture, in texels, with a gutter of its own wrap around it so filtering never reads the next tile.
const TILE: u32 = 1024;
const GUTTER: u32 = 32;
const PITCH: u32 = TILE + 2 * GUTTER;
/// Tiles side by side, unless they reach too far down.
const COLUMNS: u32 = 4;
/// At the last level the gutter is one texel; `mesh/stack.wgsl` never samples past it (`STACK_LOD`).
const ATLAS_LEVELS: u32 = 6;
/// Atlas ids, above any the host hands out.
const ATLAS_IDS: u32 = 0xF000_0000;
/// Vec4s of one layer in the stack buffer, after the stack's own two, and with all of its material (`RICH`); of a mask alone, which are
/// after all layers.
const LAYER_VEC4S: usize = 8;
const MASK_VEC4S: usize = 6;
const RICH_VEC4S: usize = 26;
const OWN_VEC4S: usize = 2;

/// How wide a layer on edges and in creases is where nobody says, of the thing's middle side, and at most.
const WIDTH: f32 = 0.02;
const MOST: [f32; 2] = [0.05, 0.5];
/// How far beyond its width a layer looks for folds, or they would come and go at its border.
const REACH: f32 = 1.25;

/// Which of edges and creases a layer with this mask lies on.
pub(super) fn channel(k: &LayerMask) -> Option<usize> {
    match k.place {
        LayerWhere::Edges => Some(0),
        LayerWhere::Creases => Some(1),
        _ => None,
    }
}

/// A thing's middle side, in metres, as it is before it moves.
fn middle(bounds: Option<(Vec3, Vec3)>, unit: Vec3) -> f32 {
    let mut sides = bounds.map_or(Vec3::ONE, |(lo, hi)| ((hi - lo) * unit).abs()).to_array();
    sides.sort_by(f32::total_cmp);
    sides[1]
}

/// How wide a layer is, in metres.
fn width(k: &LayerMask, middle: f32) -> f32 {
    channel(k).map_or(0.0, |c| (k.width + k.sized * WIDTH * middle).min(MOST[c] * middle))
}

/// How much of the width it asks for there is: a thing too small for its layer has as much smaller chips.
fn share(k: &LayerMask, middle: f32) -> f32 {
    if channel(k).is_some() { width(k, middle) / (k.width + k.sized * WIDTH * middle).max(1e-9) } else { 1.0 }
}

/// What is wrong with how large a layer is, on a thing of these bounds.
pub(super) fn unfit(l: &StackLayer, bounds: Option<(Vec3, Vec3)>, unit: Vec3) -> Option<String> {
    let middle = middle(bounds, unit);
    l.masks().find_map(|k| unfit_mask(k, l.height, middle))
}

fn unfit_mask(l: &LayerMask, height: f32, middle: f32) -> Option<String> {
    let c = channel(l)?;
    let place = ["edges", "creases"][c];
    if l.width > 0.5 * middle && middle > 0.0 {
        let most = MOST[c] * middle;
        return Some(format!("a layer on `{place}` has `width` {}, in metres, and its mesh is {} wide: it is drawn as {}", short(l.width), short(middle), short(most)));
    }
    let width = width(l, middle);
    (height.abs() > width && width > 0.0)
        .then(|| format!("a layer on `{place}` has `height` {}, in metres, and is {} wide: more than it is wide is no chip, and a tenth of that is much", short(height), short(width)))
}

fn short(v: f32) -> String {
    let digits = (2 - v.abs().max(1e-6).log10().floor() as i32).clamp(0, 8) as usize;
    let s = format!("{v:.digits$}");
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').into() } else { s }
}

/// How far around edges and creases these layers look.
fn reach<'a>(layers: impl Iterator<Item = &'a StackLayer>, middle: f32) -> [f32; 2] {
    layers.flat_map(StackLayer::masks).fold([0.0; 2], |mut most, k| {
        if let Some(c) = channel(k) {
            most[c] = f32::max(most[c], REACH * width(k, middle));
        }
        most
    })
}

/// Gathers the masks of each material, once of one that many draws share.
pub(super) fn gather_masks(draws: &mut [Draw], programs: &Programs3D) {
    let mut done: HashMap<*const MaterialDesc, [Arc<MaterialDesc>; 2]> = HashMap::default();
    for m in draws.iter_mut().flat_map(|d| &mut d.materials).filter(|m| !m.layers.is_empty()) {
        let [_, now] = done.entry(Arc::as_ptr(m)).or_insert_with(|| {
            let mut now = MaterialDesc::clone(m);
            now.gather_masks(programs, true);
            // The one it was is held on to: its address is the key.
            [m.clone(), Arc::new(now)]
        });
        *m = now.clone();
    }
}

/// The folds that `materials` on a mesh of these bounds ask for.
pub(super) fn asked(materials: &[Arc<MaterialDesc>], bounds: Option<(Vec3, Vec3)>, unit: Vec3) -> Option<crate::folds::Asked> {
    let reach = reach(materials.iter().filter(|m| m.folds(m.wireframe)).flat_map(|m| &m.layers), middle(bounds, unit));
    (reach != [0.0; 2]).then(|| crate::folds::Asked::new(reach, unit))
}

/// How far around edges and creases `m`'s layers look, in units that are even.
pub(super) fn reaches(m: &MaterialDesc, bounds: Option<(Vec3, Vec3)>, unit: Vec3) -> [f32; 2] {
    reach(m.layers.iter(), middle(bounds, unit)).map(|r| r / crate::folds::even(unit).max(1e-12))
}

/// Per picture: its texture and the sampler key of its wraps.
type AtlasKey = Vec<(u32, u8)>;

struct Atlas {
    id: u32,
    texture: wgpu::Texture,
    w: u32,
    h: u32,
    tiles: u32,
    used: u64,
}

pub(super) struct Stacks {
    atlases: HashMap<AtlasKey, Atlas>,
    next: u32,
    /// Tiles in a row or a column at most.
    most: u32,
    /// This frame's blocks, uploaded with the draw uniforms.
    pub(super) staged: Vec<[f32; 4]>,
    pub(super) buf: wgpu::Buffer,
    pub(super) cap: u64,
}

impl Stacks {
    pub(super) fn new(device: &wgpu::Device) -> Stacks {
        let cap = 64 * 16;
        Stacks { atlases: HashMap::default(), next: 0, most: device.limits().max_texture_dimension_2d / PITCH, staged: Vec::new(), buf: storage(device, cap), cap }
    }

    /// Grows the buffer to this frame's blocks; true when it is a new one (the draw group binds it).
    pub(super) fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) -> bool {
        let bytes = (self.staged.len() as u64 * 16).max(16);
        let grown = bytes > self.cap;
        if grown {
            self.cap = bytes.next_power_of_two();
            std::mem::replace(&mut self.buf, storage(device, self.cap)).destroy();
        }
        if !self.staged.is_empty() {
            queue.write_buffer(&self.buf, 0, bytemuck::cast_slice(&self.staged));
        }
        grown
    }

    /// Frees the atlases no frame has drawn with for a while, and those that read `texture`.
    pub(super) fn retire(&mut self, frame: u64, texture: Option<u32>, textures: &mut HashMap<u32, wgpu::TextureView>) -> Vec<u32> {
        let mut gone = Vec::new();
        self.atlases.retain(|key, a| {
            let keep = frame.saturating_sub(a.used) < 120 && texture.is_none_or(|t| key.iter().all(|k| k.0 != t));
            if !keep {
                a.texture.destroy();
                textures.remove(&a.id);
                gone.push(a.id);
            }
            keep
        });
        gone
    }

    pub(super) fn destroy(&self) {
        self.buf.destroy();
        self.atlases.values().for_each(|a| a.texture.destroy());
    }
}

fn storage(device: &wgpu::Device, size: u64) -> wgpu::Buffer {
    buffer(device, "r3d-stacks", size, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST)
}

/// The draw group: the draw uniforms at a dynamic offset, the frame's stack blocks, and a mesh's folds.
pub(super) fn draw_group(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, draws: &wgpu::Buffer, stacks: &wgpu::Buffer, folds: &wgpu::Buffer, felt: &wgpu::Buffer) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("r3d-draw"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                    buffer: draws,
                    offset: 0,
                    size: wgpu::BufferSize::new(std::mem::size_of::<DrawU>() as u64),
                }),
            },
            wgpu::BindGroupEntry { binding: 1, resource: stacks.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 2, resource: folds.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: felt.as_entire_binding() },
        ],
    })
}

fn tile(p: &MapDesc) -> (u32, u8) {
    (p.texture, p.wrap_s | (p.wrap_t << 2))
}

/// The pictures of `m`'s stack the host has provided, each once, in stack order.
fn atlas_key(m: &MaterialDesc, textures: &HashMap<u32, wgpu::TextureView>) -> AtlasKey {
    let mut key = AtlasKey::new();
    m.layers
        .iter()
        .flat_map(StackLayer::masks)
        .filter(|k| k.pattern == LayerPattern::Picture)
        .filter_map(|k| k.picture.map(|p| p.0))
        .filter(|p| textures.contains_key(&p.texture))
        .for_each(|p| {
            if !key.contains(&tile(&p)) {
                key.push(tile(&p));
            }
        });
    key
}

impl Renderer3D {
    /// Draws the atlas of `m`'s pictures, unless this renderer has it.
    pub(super) fn stack_atlas(&mut self, encoder: &mut Recorder, m: &MaterialDesc) {
        let key = atlas_key(m, &self.textures);
        if key.is_empty() {
            return;
        }
        let rows = self.stacks.most;
        let n = (key.len() as u32).min(rows * rows);
        if key.len() as u32 > n {
            self.issues.push(format!("a material's layers are masked with {} pictures, at most {n}: the topmost of those layers are not drawn", key.len()));
        }
        if let Some(a) = self.stacks.atlases.get_mut(&key) {
            a.used = self.frame_no;
            return;
        }
        let columns = n.div_ceil(rows).max(COLUMNS);
        let (w, h) = (n.min(columns) * PITCH, n.div_ceil(columns) * PITCH);
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-stack-atlas"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: ATLAS_LEVELS,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::R8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let level = |l: u32| {
            texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: l, mip_level_count: Some(1), ..Default::default() })
        };
        let (tile_pipe, mip_pipe) = self.shared.atlas_pipelines();
        let group = |view: &wgpu::TextureView, sampler: &wgpu::Sampler| {
            self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("r3d-stack-atlas"),
                layout: &self.shared.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
                ],
            })
        };
        let groups: Vec<wgpu::BindGroup> = key.iter().take(n as usize).map(|(t, wrap)| group(&self.textures[t], &self.shared.sampler(*wrap))).collect();
        let base = level(0);
        {
            let mut p = encoder.over("r3d-stack-atlas", &base, false);
            p.set_pipeline(tile_pipe);
            for (i, g) in groups.iter().enumerate() {
                let (col, row) = (i as u32 % columns, i as u32 / columns);
                p.set_viewport((col * PITCH) as f32, (row * PITCH) as f32, PITCH as f32, PITCH as f32, 0.0, 1.0);
                p.set_bind_group(0, g, &[]);
                p.draw(0..3, 0..1);
            }
        }
        let mut above = base;
        for l in 1..ATLAS_LEVELS {
            let view = level(l);
            let g = group(&above, &self.shared.sampler);
            let mut p = encoder.over("r3d-stack-atlas", &view, false);
            p.set_pipeline(mip_pipe);
            p.set_bind_group(0, &g, &[]);
            p.draw(0..3, 0..1);
            drop(p);
            above = view;
        }
        let id = ATLAS_IDS + self.stacks.next;
        self.stacks.next = self.stacks.next.wrapping_add(1) & 0x0FFF_FFFF;
        self.textures.insert(id, texture.create_view(&Default::default()));
        self.stacks.atlases.insert(key, Atlas { id, texture, w, h, tiles: n, used: self.frame_no });
    }

}

/// Stages `m`'s stack for a lit draw whose mesh spans `bounds`, with its atlas in the ramp's slot of `keys`:
/// (first vec4, layers), or (0, 0) without one. `unit`: how long the mesh's units are; `folds`: where it folds is known.
#[allow(clippy::too_many_arguments)]
pub(super) fn stack_block(stacks: &mut Stacks, covers: &covers::Covers, textures: &HashMap<u32, wgpu::TextureView>, m: &MaterialDesc, bounds: Option<(Vec3, Vec3)>, unit: Vec3, folds: bool, keys: &mut MapKey) -> (u32, u32) {
        if m.layers.is_empty() {
            return (0, 0);
        }
        let key = atlas_key(m, textures);
        let atlas = stacks.atlases.get(&key).filter(|_| !key.is_empty());
        if let Some(a) = atlas {
            keys[S_RAMP] = (a.id, 0);
        }
        let rich = m.rich(false);
        let covers = covers.find(m, textures).filter(|_| rich);
        if let Some(c) = &covers {
            keys[S_COVER_COLOR] = c.color;
            keys[S_COVER_DATA] = c.data;
        }
        let staged = &mut stacks.staged;
        let at = staged.len() as u32;
        let (lo, hi) = bounds.map_or((Vec3::splat(-0.5), Vec3::splat(0.5)), |(lo, hi)| (lo * unit, hi * unit));
        let middle = middle(bounds, unit);
        let one = crate::folds::even(unit).max(1e-12);
        let bends = m.layers.iter().all(|l| l.masks().any(|k| channel(k).is_some()));
        let [edges, creases] = if folds { reaches(m, bounds, unit) } else { [0.0; 2] };
        staged.push([lo.y, hi.y, bends as u32 as f32, 1.0 / one]);
        staged.push([edges, creases, m.strength, 0.0]);
        // A layer's rows for one of its masks, and whether that can be drawn.
        let rows = |k: &LayerMask, height: f32| {
            let mut there = true;
            let mut picture = [[0.0f32; 4]; 3];
            if k.pattern == LayerPattern::Picture {
                let place = k.picture.as_ref().and_then(|(p, _)| key.iter().position(|t| *t == tile(p))).map(|i| i as u32);
                match (&k.picture, atlas, place) {
                    (Some((p, t)), Some(a), Some(i)) if i < a.tiles => {
                        picture[0] = [t[0], t[1], t[2], p.flip_y as u32 as f32];
                        picture[1] = [t[3], t[4], t[5], (p.wrap_s | (p.wrap_t << 2)) as f32];
                        let (col, row) = (i % (a.w / PITCH), i / (a.w / PITCH));
                        let (aw, ah) = (a.w as f32, a.h as f32);
                        picture[2] = [(col * PITCH + GUTTER) as f32 / aw, (row * PITCH + GUTTER) as f32 / ah, TILE as f32 / aw, TILE as f32 / ah];
                    }
                    // A picture not loaded yet changes nothing.
                    _ => there = false,
                }
            }
            let place = match k.place {
                LayerWhere::All => 0.0,
                LayerWhere::Rim => 1.0,
                LayerWhere::Facing => 2.0,
                LayerWhere::Bottom => 3.0,
                LayerWhere::Top => 4.0,
                LayerWhere::Edges => 5.0,
                LayerWhere::Creases => 6.0,
            };
            let width = width(k, middle);
            if channel(k).is_some() && (width <= 0.0 || !folds) {
                there = false;
            }
            let scale = if k.scale < 0.0 { 1.0 / width.max(1e-6) } else if k.pattern == LayerPattern::Picture { k.scale } else { k.scale / share(k, middle).max(1e-6) };
            let kinds = match k.pattern {
                LayerPattern::Even => [place, 0.0, scale, k.seed],
                LayerPattern::Noise => [place, 1.0, scale, k.seed],
                LayerPattern::Picture => [place, 2.0, scale, k.seed],
                LayerPattern::Written => [place, 3.0, k.written.0 as f32, k.written.1 as f32],
            };
            if k.pattern == LayerPattern::Written && k.written.0 == 0 {
                there = false;
            }
            ([kinds, picture[0], picture[1], picture[2], [one / width.max(1e-9), k.softness, height, 0.0]], there)
        };
        let mut also: Vec<[f32; 4]> = Vec::new();
        let first_also = m.layers.len() * if rich { RICH_VEC4S } else { LAYER_VEC4S };
        for (i, l) in m.layers.iter().enumerate() {
            let of = &l.material;
            let states = |bit: u32| (l.states & bit != 0) as u32 as f32;
            let mut strength = if l.whole { l.strength * of.opacity } else { l.strength };
            if l.whole && of.maps.color.is_some_and(|p| !textures.contains_key(&p.texture)) {
                strength = 0.0;
            }
            let height = l.masks().fold(l.height, |h, k| h * share(k, middle));
            let (mut own, there) = rows(&l.mask, height);
            if !there {
                strength = 0.0;
            }
            // Where its other masks are, counted from the stack's start: as if a layer began a row before each.
            own[4][3] = (OWN_VEC4S + first_also + also.len()) as f32 - 1.0;
            for k in &l.also {
                let (more, there) = rows(k, height);
                if !there {
                    strength = 0.0;
                }
                also.push([0.0, 0.0, 1.0, k.spread]);
                also.extend(more);
            }
            staged.push(v4(of.color, l.whole as u32 as f32));
            staged.push([states(STATES_ROUGHNESS), states(STATES_METALNESS), strength, l.mask.spread]);
            staged.extend(own);
            // Metal that waits for its picture isn't there yet.
            let metalness = if of.maps.metalness.is_some_and(|p| !textures.contains_key(&p.texture)) { 0.0 } else { of.metalness };
            staged.push([of.roughness, metalness, l.also.len() as f32, 0.0]);
            if rich {
                covers::cover_block(staged, l, covers.as_ref().map(|c| c.layers[i]).unwrap_or_default(), (lo, hi));
            }
        }
        debug_assert_eq!(staged.len() - at as usize, OWN_VEC4S + first_also);
        debug_assert_eq!(also.len(), MASK_VEC4S * m.layers.iter().map(|l| l.also.len()).sum::<usize>());
        staged.extend(also);
        (at, m.layers.len() as u32)
}

impl Shared3D {
    /// The atlas's two pipelines: a picture into its tile, and a level from the one above.
    fn atlas_pipelines(&self) -> (&wgpu::RenderPipeline, &wgpu::RenderPipeline) {
        let (tile, mip) = self.atlas.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("r3d-stack-atlas"),
                source: wgpu::ShaderSource::Wgsl(bare!(include_str!("../shaders/stack.wgsl")).into()),
            });
            let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("r3d-stack-atlas"),
                bind_group_layouts: &[Some(&self.mip_layout)],
                immediate_size: 0,
            });
            let pipeline = |vs: &str, fs: &str| {
                crate::kept::draws(&self.device, (), wgpu::RenderPipelineDescriptor {
                    label: Some("r3d-stack-atlas"),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module: &module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &module,
                        entry_point: Some(fs),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format: wgpu::TextureFormat::R8Unorm, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            };
            (pipeline("vs_tile", "fs_tile"), pipeline("vs_mip", "fs_mip"))
        });
        (tile, mip)
    }
}
