//! Motion blur: how far each pixel moved since the frame before, by the camera and by what moves itself, and the picture
//! smeared along it (`shaders/motion.wgsl`). Nothing here runs for a scene without one.

use super::*;
use crate::passes::{Over, cover, cover_all};

/// The longest smear, as a share of the picture's height.
const LONGEST: f32 = 0.5;
/// Tiles down the picture.
const TILES: f32 = 27.0;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct MotionU {
    back: [[f32; 4]; 4],
    size: [f32; 4],
    blur: [f32; 4],
    lens: [f32; 4],
}

/// A frame's motion blur.
pub(super) struct Motion {
    uniform: MotionU,
    /// The items that move otherwise than the camera has them, by place among the frame's, and their uniforms.
    items: Vec<(usize, u32)>,
    /// Those that move themselves, by the uniform they are drawn with.
    own: Vec<(u32, Movement)>,
}

/// `Slide` in shaders/reflected.wgsl: rows of how far a place on it went, and how much of that is smeared across, up, and where.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct SlideU {
    went: [[f32; 4]; 3],
    blur: [f32; 4],
}

pub(super) struct Moved {
    size: (u32, u32, u32),
    pub(super) smears: wgpu::TextureView,
    tiles: wgpu::TextureView,
    near: wgpu::TextureView,
    next: wgpu::TextureView,
    edges: wgpu::TextureView,
    /// How much of the smeared picture is of what moves.
    pub(super) moving: wgpu::TextureView,
}

impl Moved {
    pub(super) fn textures(&self) -> [&wgpu::Texture; 6] {
        [&self.smears, &self.tiles, &self.near, &self.next, &self.edges, &self.moving].map(|v| v.texture())
    }

    pub(super) fn destroy(&self) {
        self.textures().into_iter().for_each(wgpu::Texture::destroy);
    }
}

/// How much of the way a blur goes across the picture, and up it.
fn ways(b: &MotionBlur) -> [f32; 2] {
    [b.amount * b.x, b.amount * b.y]
}

impl Motion {
    /// What `scene` is smeared by, seen by `eye`, which was `before`; its moving items' uniforms go to `draws`. `None` where there is nothing to see of it.
    /// `all`: how far each moved, however little that smears it.
    pub(super) fn of(scene: &Scene, draws: &mut Draws, placed: &[draws::Placed], eye: &Eye, before: &Eye, (w, h): (u32, u32), all: bool) -> Option<Motion> {
        let motion = scene.motion.as_ref()?;
        let [px, py] = [eye.proj.x_axis.x, eye.proj.y_axis.y];
        let [ox, oy] = eye.offset();
        // From a pixel's place, times its distance unless orthographic, and its distance, to the camera's space.
        let off = Vec4::new(ox / px, oy / py, 0.0, 0.0);
        let (third, last) = if eye.ortho { (-Vec4::Z, off + Vec4::W) } else { (off - Vec4::Z, Vec4::W) };
        let seen = Mat4::from_cols(Vec4::X / px, Vec4::Y / py, third, last);
        let was = before.proj * before.view;
        let still = before.view == eye.view && before.proj == eye.proj;
        let ways = |b: &MotionBlur| if all { [1.0; 2] } else { ways(b) };
        let turns = |b: &MotionBlur| if still { [0.0; 2] } else { ways(b) };
        let [x, y] = turns(&motion.blur);
        let moves = |i: usize| -> Option<&Movement> {
            let m = scene.draws.get(placed[i].draw)?.motion;
            let m = motion.moves.get((m as usize).checked_sub(1)?)?;
            (m.back != Mat4::IDENTITY || turns(&m.blur) != [x, y] || m.blur.phase != motion.blur.phase).then_some(m)
        };
        let longest = if all { f32::MAX } else { h as f32 * LONGEST };
        let mut items = Vec::new();
        let mut uniforms = Vec::new();
        let mut own = Vec::new();
        let mut seen_moving = [x, y] != [0.0; 2];
        for (k, it) in draws.items().enumerate() {
            let Some(m) = it.placed.and_then(moves) else { continue };
            let rows = (was * m.back).transpose();
            let [x, y] = if m.back == Mat4::IDENTITY { turns(&m.blur) } else { ways(&m.blur) };
            seen_moving |= [x, y] != [0.0; 2];
            if m.back != Mat4::IDENTITY {
                own.push((it.uniform, *m));
            }
            items.push((k, (draws.uniforms.len() + uniforms.len()) as u32));
            // What its vertices don't read: `fs_motion`.
            uniforms.push(DrawU {
                sheen: rows.x_axis.to_array(),
                brushed: rows.y_axis.to_array(),
                film: rows.w_axis.to_array(),
                within: [x, y, m.blur.phase, if it.pipe.depth_write { 0.0 } else { 1.0 }],
                emissive: [longest, 0.0, 0.0, 0.0],
                ..draws.uniforms[it.uniform as usize]
            });
        }
        if !seen_moving {
            return None;
        }
        draws.uniforms.extend(uniforms);
        let (w, h) = (w as f32, h as f32);
        let uniform = MotionU {
            back: mat(was * eye.world * seen),
            size: [w, h, longest, (h / TILES).ceil()],
            blur: [x, y, motion.blur.phase, 0.0],
            lens: [FAR, if eye.ortho { 1.0 } else { 0.0 }, 0.0, 0.0],
        };
        Some(Motion { uniform, items, own })
    }

    /// Whether what moves itself is smeared.
    pub(super) fn slides(&self) -> bool {
        self.own.iter().any(|(_, m)| ways(&m.blur) != [0.0; 2])
    }

    /// `Slides` in shaders/reflected.wgsl.
    pub(super) fn slid(&self) -> Vec<u8> {
        let count = self.own.iter().map(|(of, _)| of + 1).max().unwrap_or(0);
        let mut all = vec![SlideU::zeroed(); count as usize];
        for (of, m) in &self.own {
            let went = (Mat4::IDENTITY - m.back).transpose();
            let [x, y] = ways(&m.blur);
            all[*of as usize] = SlideU { went: [went.x_axis, went.y_axis, went.z_axis].map(|row| row.to_array()), blur: [x, y, m.blur.phase, 0.0] };
        }
        [bytemuck::bytes_of(&self.uniform), bytemuck::cast_slice(&all)].concat()
    }

    /// Whether the `k`th of the frame's items is drawn for how it moves.
    pub(super) fn draws(&self, k: usize) -> bool {
        self.items.iter().any(|(i, _)| *i == k)
    }
}

impl Renderer3D {
    pub(super) fn moved_bytes(&self) -> impl Iterator<Item = &wgpu::Texture> {
        self.moved.iter().flat_map(Moved::textures)
    }

    pub(super) fn ensure_moved(&mut self, motion: &Motion) {
        let [w, h, _, tile] = motion.uniform.size.map(|v| v as u32);
        if self.moved.as_ref().is_some_and(|m| m.size == (w, h, tile)) {
            return;
        }
        self.moved.take().iter().for_each(Moved::destroy);
        let make = |label, w, h| {
            self.device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: HDR_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let (across, down) = (w.div_ceil(tile), h.div_ceil(tile));
        self.moved = Some(Moved { size: (w, h, tile), smears: make("r3d-smears", w, h), tiles: make("r3d-smear-tiles", across, down), near: make("r3d-smears-near", across, down), next: make("r3d-smears-next", across, down), edges: make("r3d-smear-edges", w, h), moving: make("r3d-smears-moving", w, h) });
    }

    /// How far each pixel moved, into `target`. `distance`: how far off each is.
    pub(super) fn draw_moves(&self, enc: &mut Recorder, f: &Frame, motion: &Motion, distance: &wgpu::TextureView, target: &wgpu::TextureView) {
        let (sh, passes) = (&self.shared, &self.shared.passes);
        let over = Over::Motion("fs_moved");
        let Some(pipeline) = self.pipe(Program::Over(over)) else { return };
        let u = self.scratch.push(bytemuck::bytes_of(&motion.uniform));
        use wgpu::BindingResource::{Sampler, TextureView};
        let white = |binding| (binding, TextureView(&sh.white));
        cover(&self.device, enc, "fs_moved", target, false, &passes.layout(over), &pipeline, &[(0, u.binding()), white(1), (2, Sampler(&passes.linear)), (3, TextureView(distance)), white(4), white(5), white(6)]);
        if motion.items.is_empty() {
            return;
        }
        let group = self.frame_group_for(&self.frame_buf, &sh.no_shadow, &sh.no_layers, distance, &sh.white, &sh.no_layers);
        let mut pass = enc.over("r3d-motion", target, true);
        pass.set_bind_group(0, &group, &[]);
        let mut asked = motion.items.iter().peekable();
        for (k, it) in f.draws.items().enumerate() {
            if let Some((_, uniform)) = asked.next_if(|(i, _)| *i == k) {
                self.draw_told_by(&mut pass, f, it, Told::Motion, *uniform);
            }
        }
    }

    /// Smears `src` into `target`. `distance`: how far off each pixel is.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_motion(&self, enc: &mut Recorder, f: &Frame, motion: &Motion, distance: &wgpu::TextureView, src: &wgpu::TextureView, target: &wgpu::TextureView) {
        let Some(to) = &self.moved else { return };
        let u = self.scratch.push(bytemuck::bytes_of(&motion.uniform));
        self.draw_moves(enc, f, motion, distance, &to.smears);
        self.smear(enc, &u, src, target, Over::Motion);
    }

    /// Smears what is reflected, `src`, into `target`, once `Moved.smears` says how far each pixel's went (`fs_slid`).
    pub(super) fn smear_reflected(&self, enc: &mut Recorder, motion: &Motion, src: &wgpu::TextureView, target: &wgpu::TextureView) {
        let u = self.scratch.push(bytemuck::bytes_of(&motion.uniform));
        self.smear(enc, &u, src, target, Over::Slid);
    }

    fn smear(&self, enc: &mut Recorder, u: &crate::scratch::Slice, src: &wgpu::TextureView, target: &wgpu::TextureView, by: impl Fn(&'static str) -> Over) {
        let Some(to) = &self.moved else { return };
        let white = &self.shared.white;
        let none = [white; 3];
        self.over_smears(enc, u, Over::Motion("fs_tiles"), &[&to.tiles], white, &to.smears, none);
        self.over_smears(enc, u, Over::Motion("fs_near"), &[&to.near], white, &to.tiles, none);
        self.over_smears(enc, u, Over::Motion("fs_next"), &[&to.next], white, &to.tiles, [&to.near, white, white]);
        self.over_smears(enc, u, by("fs_edges"), &[&to.edges], src, &to.smears, none);
        self.over_smears(enc, u, by("fs_smear"), &[target, &to.moving], src, &to.smears, [&to.near, &to.next, &to.edges]);
    }

    #[allow(clippy::too_many_arguments)]
    fn over_smears(&self, enc: &mut Recorder, u: &crate::scratch::Slice, pass: Over, targets: &[&wgpu::TextureView], src: &wgpu::TextureView, data: &wgpu::TextureView, [over, next, edges]: [&wgpu::TextureView; 3]) {
        let (Over::Motion(entry) | Over::Slid(entry)) = pass else { return };
        let Some(pipeline) = self.pipe(Program::Over(pass)) else { return };
        use wgpu::BindingResource::{Sampler, TextureView};
        let passes = &self.shared.passes;
        cover_all(&self.device, enc, entry, targets, false, &passes.layout(pass), &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(&passes.linear)), (3, TextureView(data)), (4, TextureView(over)), (5, TextureView(next)), (6, TextureView(edges))], None, None);
    }
}
