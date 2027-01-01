//! Turns the retained scene into one frame's program: a flat list of GPU
//! instances plus ops (draw runs, clip push/pop, layer begin/end) that the
//! executor in `gpu.rs` replays.
//!
//! Two passes over the tree:
//! 1. `measure` — world transforms top-down and device bounds bottom-up.
//! 2. `emit` — culls against the current clip/viewport rectangle, decides
//!    which groups need an offscreen layer, and appends instances.

use crate::paths::{
    build_path, compound_outline, kurbo_stroke, members_exact, members_hash, push_segments, shape_path, zoom_bucket, GeomCache, GeomKey, GeomSource, GeomStyle,
    Outline, Segments,
};
use crate::field::{outline_key, Field, FieldCache, FieldSource};
use crate::scene::*;
use crate::strokes::push_stroke;
use ms_text::{block_shift, place_on_path, Align, Paragraph, ParagraphLayout, PlacedGlyph, Polyline, TextEngine};

mod space;
mod measure;
mod reuse;
mod layers;
mod glyphs;

use space::{Rect, empty_rect, is_empty, union, intersect, outset, is_affine, mul, lift, map_rect, axis_scales, max_scale, min_scale, scale_near, jacobian_near, scale_range, clamp_radii};
use measure::{TextCache, MeasRec, leaf_local_bounds};
use reuse::SubCache;
use layers::{bounded_reach, carried, isolated, is_backdrop, one_prim, needs_shadow_layer};

pub const K_FILL_RRECT: u32 = 0;
pub const K_FILL_ELLIPSE: u32 = 1;
pub const K_STROKE_RRECT: u32 = 2;
pub const K_STROKE_ELLIPSE: u32 = 3;
pub const K_SHADOW_RRECT: u32 = 4;
pub const K_PATH: u32 = 5;
pub const K_RIBBON: u32 = 6;
/// `Prim::info[0]` flag: the prim's transform is projective (`p` ≠ 0 0 1).
/// Lets affine fragments skip the perspective row entirely.
pub const PROJECTIVE: u32 = 0x100;

pub const BLEND_NORMAL: u8 = 0;
const BLEND_MULTIPLY: u8 = 1;
const BLEND_SCREEN: u8 = 2;
const BLEND_PLUS: u8 = 16;
/// Multiply over what is known to be opaque, where the blender can do it: `Frame::blend_here` says so.
const BLEND_MULTIPLY_OPAQUE: u8 = 18;

/// Blend modes the fixed-function blender can do on premultiplied colour.
pub fn hardware_blend(mode: u8) -> Option<usize> {
    match mode {
        BLEND_NORMAL => Some(0),
        BLEND_PLUS => Some(1),
        BLEND_SCREEN => Some(2),
        BLEND_MULTIPLY_OPAQUE => Some(3),
        _ => None,
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Default, Debug)]
pub struct Prim {
    /// 2x2 part of the local→device transform: a b c d
    pub m: [f32; 4],
    /// e f (translation), opacity, stroke width
    pub t: [f32; 4],
    /// shape rectangle in local units: x0 y0 x1 y1
    pub rect: [f32; 4],
    /// corner radii tl tr br bl
    pub radii: [f32; 4],
    /// quad to rasterise in local units (shape + AA fringe + stroke/shadow reach)
    pub quad: [f32; 4],
    /// solid colour used when `info.y` is NONE (shadows)
    pub color: [f32; 4],
    /// kind, paint id, sigma bits (shadows), clip (index + 1 into
    /// `Frame::clips`, 0 = unclipped)
    pub info: [u32; 4],
    /// paths: band header offset, band count, flags (bit 0 even-odd),
    /// subtracted set's band offset (or NONE)
    pub ext: [u32; 4],
}
// Projective prims (flag `PROJECTIVE` in info.x) carry the transform's
// perspective row g h i in a slot their kind leaves unused, keeping the
// instance at 128 bytes (a 144-byte stride cost ~2% on a card-heavy frame):
// paths and ribbons in `rect.xyz` (the shader never reads their rect), every other
// kind as f32 bits in `ext.xyz`. See `base_prim`, `path_fields`.

#[derive(Clone, Copy, Debug)]
pub enum Op {
    /// Instanced primitives; `image` is the texture their paint samples
    /// (`NONE` for none), `blend` how each meets what is under it
    /// (`hardware_blend`). Runs split where either changes.
    Prims { start: u32, count: u32, image: u32, blend: u8 },
    /// Draw a finished layer (see [`Layer`]) into this target.
    Composite(u32),
}

/// The ops drawn into one render target, with each op's device bounds so a
/// region can be replayed (backdrops for advanced blends).
#[derive(Default)]
pub struct TargetOps {
    pub ops: Vec<Op>,
    pub bounds: Vec<[f32; 4]>,
}

#[derive(Clone, Copy, Debug, Default)]
pub enum DevFilter {
    #[default]
    None,
    Blur { sigma: f32 },
    DropShadow { dx: f32, dy: f32, sigma: f32, color: [f32; 4] },
    /// Only the blurred, tinted, offset silhouette is composited (a shape's
    /// own drop shadow; the shape itself is drawn normally after it).
    Shadow { dx: f32, dy: f32, sigma: f32, color: [f32; 4] },
}

/// One effect step of a layer, in device units (see `scene::EffectSpec`).
#[derive(Clone, Debug)]
pub struct DevEffect {
    pub index: u32,
    pub flags: u32,
    pub aux: u32,
    pub blur: [f32; 3],
    pub params: Vec<f32>,
    /// Device px per logical px the step measures in (`u.scale`).
    pub scale: f32,
    /// Seconds the effect animates with (`u.time`): its node's elapsed time.
    pub time: f32,
    /// The node outline's distance field (index into `Frame::fields`) for
    /// effects that ask for it (flags bit 3), else `NONE`.
    pub field: u32,
    /// Where the field's texel (0,0) lands, device px.
    pub field_origin: [f32; 2],
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Layer {
    /// Integer device rectangle x0 y0 x1 y1.
    pub rect: [i32; 4],
    pub opacity: f32,
    pub blend: u8,
    pub filter: DevFilter,
    /// Index into `Frame::targets` holding the layer's content.
    pub target: u32,
    /// For advanced blends: the target it composites into and how many of that
    /// target's ops precede it (the backdrop to re-render).
    pub parent: u32,
    pub prefix: u32,
    /// A mask layer (same rect) and its mode (see `Scene::mask`).
    pub mask: Option<(u32, u8)>,
    /// Clip (index + 1) applied when the layer is composited; content inside
    /// the layer is not clipped by it.
    pub clip: u32,
    /// The layer's effect chain: a range of `Frame::effects`.
    pub effects: (u32, u32),
    /// The box effects measure against (device px: centre x, y, width,
    /// height).
    pub effect_box: [f32; 4],
    /// Device px to the node's own box (0–1, turning and scaling with it),
    /// as rows `[x, y, 1]·xyz`, each `w` the box's size in logical px.
    pub node_frame: [f32; 8],
    /// A backdrop-effect layer: its content is a replay of what `parent`
    /// holds beneath it (ops before `prefix`), run through its effects and
    /// composited through `clip` (the node's silhouette).
    pub backdrop: bool,
}

/// A clip region: the coverage of `prim`'s shape times its parent's, rendered
/// once per frame into the clip atlas over `rect` (device px).
#[derive(Clone, Copy, Debug)]
pub struct ClipInfo {
    pub prim: u32,
    /// Parent clip (index + 1), 0 for none.
    pub parent: u32,
    pub rect: [i32; 4],
}

#[derive(Default)]
pub struct Frame {
    pub prims: Vec<Prim>,
    /// Target 0 is the canvas; every layer adds one.
    pub targets: Vec<TargetOps>,
    pub layers: Vec<Layer>,
    pub clips: Vec<ClipInfo>,
    pub effects: Vec<DevEffect>,
    /// Distance fields the effects read (`DevEffect::field`).
    pub fields: Vec<std::sync::Arc<Field>>,
    /// Image id per paint, copied from the scene each frame.
    paint_images: Vec<u32>,
    /// User fill paints (by paint id), copied from the scene each frame.
    pub user_paints: Vec<Option<crate::scene::UserPaint>>,
    cur: usize,
    cur_rect: [f32; 4],
    /// Clip (index + 1) that new primitives get.
    cur_clip: u32,
    /// `Op::Prims::blend` of new primitives.
    cur_blend: u8,
    /// The canvas starts opaque, so it stays so.
    opaque: bool,
    pub culled: u32,
    /// No prim run may grow across this point (target, op count): the start
    /// of a subtree whose ops are being recorded for reuse.
    seal: (usize, usize),
    /// This build, and the build whose prims `clean` is relative to (0 = none).
    pub build_id: u64,
    pub prev_build_id: u64,
    /// Prim ranges identical, index for index, to the previous build's: the
    /// executor only uploads the rest (see `Gpu::render_sized`).
    pub clean: Vec<[u32; 2]>,
    /// Prims replayed from recorded subtrees this build.
    pub reused: u32,
}

impl Frame {
    fn push(&mut self, op: Op) {
        let t = &mut self.targets[self.cur];
        t.ops.push(op);
        t.bounds.push(self.cur_rect);
    }

    /// Every image it is drawn from, 3D scenes and surfaces included.
    pub fn images(&self) -> impl Iterator<Item = u32> + '_ {
        let user = self.user_paints.iter().flatten().flat_map(|u| std::iter::once(u.texture).chain(u.more.iter().copied()));
        self.paint_images.iter().copied().chain(user).chain(self.effects.iter().map(|e| e.aux)).filter(|&id| id != NONE)
    }

    pub fn op_count(&self) -> usize {
        self.targets.iter().map(|t| t.ops.len()).sum()
    }

    fn on_opaque(&self) -> bool {
        self.opaque && self.cur == 0
    }

    /// `mode`, as the current target can have it drawn.
    fn blend_here(&self, mode: u8) -> u8 {
        if mode == BLEND_MULTIPLY && self.on_opaque() { BLEND_MULTIPLY_OPAQUE } else { mode }
    }

    /// Opens a layer: subsequent ops go to its own target until `end_layer`.
    fn begin_layer(&mut self, mut layer: Layer) -> (u32, usize) {
        let idx = self.layers.len() as u32;
        layer.clip = self.cur_clip;
        layer.blend = self.blend_here(layer.blend);
        self.cur_clip = 0;
        let target = self.targets.len();
        self.targets.push(TargetOps::default());
        layer.target = target as u32;
        layer.parent = self.cur as u32;
        layer.prefix = self.targets[self.cur].ops.len() as u32;
        self.layers.push(layer);
        let saved = self.cur;
        self.cur = target;
        (idx, saved)
    }

    /// Closes a layer that is not composited by itself (a mask).
    fn end_layer_detached(&mut self, idx: u32, saved: usize) {
        self.cur = saved;
        self.cur_clip = self.layers[idx as usize].clip;
    }

    fn end_layer(&mut self, idx: u32, saved: usize) {
        self.cur = saved;
        self.cur_clip = self.layers[idx as usize].clip;
        let r = self.layers[idx as usize].rect;
        self.cur_rect = [r[0] as f32, r[1] as f32, r[2] as f32, r[3] as f32];
        self.push(Op::Composite(idx));
    }
}

/// Flags a non-path prim whose `base_prim` stashed a perspective row in
/// `ext` (paths are flagged by `path_fields`).
fn mark_projective(p: &mut Prim) {
    if !matches!(p.info[0] & 0xff, K_PATH | K_RIBBON) && p.ext[3] == EXT_ROW {
        p.info[0] |= PROJECTIVE;
    }
}

/// `ext.w` marker of a perspective row stashed by `base_prim`.
const EXT_ROW: u32 = 0x7072_6f6a;

/// A path prim's band fields from outline `o`, moving a stashed perspective
/// row from `ext` to `rect`.
fn path_fields(p: &mut Prim, o: &Outline) {
    let row = p.ext;
    p.ext = [o.band_add, o.band_count, o.even_odd as u32, o.band_sub];
    if row[3] == EXT_ROW {
        p.rect = [f32::from_bits(row[0]), f32::from_bits(row[1]), f32::from_bits(row[2]), 0.0];
        p.info[0] |= PROJECTIVE;
    } else {
        p.rect = o.bounds;
    }
}

#[derive(Default)]
pub struct FrameBuilder {
    world: Vec<Xf>,
    /// The frame being built, device px.
    screen: Rect,
    /// Per node: (largest, smallest) device px per local unit over its
    /// local bounds (see `scale_range`).
    scales: Vec<[f32; 2]>,
    bounds: Vec<Rect>,
    /// Device px per unit of the frame.
    unit: f32,
    effect_boxes: Vec<Rect>,
    frame_no: u64,
    /// Borrowed from the renderer for the duration of `build`.
    engine: TextEngine,
    texts: crate::fxhash::FxHashMap<u32, TextCache>,
    fields: FieldCache,
    /// Reuse of clean subtrees across main builds (off for surfaces).
    reuse: bool,
    /// Per node: what its last measure saw (see `measure`).
    meas: Vec<MeasRec>,
    /// Per group: its emitted output from an earlier build (see `SubCache`).
    subs: Vec<Option<Box<SubCache>>>,
    /// Inside a subtree being recorded (no nested records).
    recording: bool,
    main_builds: u64,
    /// Scene revision of the previous main build.
    last_rev: u64,
    /// `GeomCache::epoch` the recorded subtrees point into.
    geom_epoch: u64,
}

struct Ctx {
    cull: Rect,
    alpha: f32,
}

impl FrameBuilder {
    pub fn build(&mut self, scene: &Scene, geom: &mut GeomCache, engine: &mut TextEngine, out: &mut Frame) {
        let Some(vp) = scene.viewport.as_ref() else {
            // Nothing to draw: clears `out`.
            self.build_inner(scene, geom, out, NONE, 0, 0, 1.0);
            return;
        };
        let (root, w, h, scale) = (scene.root, vp.width, vp.height, vp.scale);
        std::mem::swap(&mut self.engine, engine);
        self.reuse = true;
        self.main_builds += 1;
        out.prev_build_id = out.build_id;
        out.opaque = vp.clear[3] >= 1.0;
        self.build_inner(scene, geom, out, root, w, h, scale);
        self.reuse = false;
        self.last_rev = scene.revision;
        std::mem::swap(&mut self.engine, engine);
    }

    /// Drops everything kept for reuse; the next build walks the whole tree.
    pub fn flush(&mut self) {
        self.meas.iter_mut().for_each(|m| m.rev = 0);
        self.subs.iter_mut().for_each(|c| *c = None);
    }

    /// A detached subtree (a `Tex.surface` source) as its own frame, `w`×`h`
    /// px at scale 1, origin top-left.
    #[allow(clippy::too_many_arguments)]
    pub fn build_subtree(&mut self, scene: &Scene, geom: &mut GeomCache, engine: &mut TextEngine, root: u32, w: u32, h: u32, out: &mut Frame) {
        std::mem::swap(&mut self.engine, engine);
        out.prev_build_id = 0;
        out.opaque = false;
        self.build_inner(scene, geom, out, root, w, h, 1.0);
        std::mem::swap(&mut self.engine, engine);
    }

    #[allow(clippy::too_many_arguments)]
    fn build_inner(&mut self, scene: &Scene, geom: &mut GeomCache, out: &mut Frame, root: u32, vw: u32, vh: u32, scale: f32) {
        self.frame_no += 1;
        out.prims.clear();
        out.targets.clear();
        out.targets.push(TargetOps::default());
        out.cur = 0;
        out.clips.clear();
        out.effects.clear();
        out.fields.clear();
        out.cur_clip = 0;
        out.cur_blend = 0;
        out.paint_images = scene.paints.images();
        out.user_paints = scene.paints.users();
        out.layers.clear();
        out.culled = 0;
        out.seal = (usize::MAX, 0);
        out.build_id = self.frame_no;
        out.clean.clear();
        out.reused = 0;
        self.recording = false;
        geom.begin_frame(self.frame_no, self.reuse);
        // A geometry arena reset (here or in a surface build since) moves
        // every outline: recorded prims point into the old arena.
        if geom.epoch != self.geom_epoch {
            self.geom_epoch = geom.epoch;
            self.flush();
        }
        if root == NONE || root as usize >= scene.len() {
            return;
        }
        let n = scene.len();
        self.world.resize(n, IDENTITY);
        self.scales.resize(n, [1.0, 1.0]);
        self.bounds.resize(n, empty_rect());
        self.effect_boxes.resize(n, empty_rect());
        self.meas.resize(n, MeasRec::default());
        self.subs.resize_with(n, || None);
        let root_m = [scale, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0, 1.0];
        self.unit = scale;
        self.measure(scene, root, &root_m);
        self.screen = [0.0, 0.0, vw as f32, vh as f32];
        let mut ctx = Ctx { cull: self.screen, alpha: 1.0 };
        self.emit(scene, geom, out, root, &mut ctx);
    }

    /// How far off, in device px, what node `i`'s effects show within `cull` can come from.
    fn travel(&self, s: &Scene, i: usize, cull: Rect) -> f32 {
        s.effects[i].iter().fold(0.0, |far, e| {
            let r = carried(e, cull, self.unit);
            far + (0..4).map(|k| (r[k] - cull[k]).abs()).fold(0.0, f32::max)
        })
    }

    fn push_prim(out: &mut Frame, p: Prim) {
        let image = if p.info[1] == NONE { NONE } else { out.paint_images.get(p.info[1] as usize).copied().unwrap_or(NONE) };
        Self::push_run(out, p, image);
    }

    /// `push_prim`, drawn with paint batch `image` (see `PaintTable::images`).
    fn push_run(out: &mut Frame, mut p: Prim, image: u32) {
        mark_projective(&mut p);
        let idx = out.prims.len() as u32;
        p.info[3] = out.cur_clip;
        out.prims.push(p);
        let (rect, blend) = (out.cur_rect, out.cur_blend);
        let sealed = out.seal == (out.cur, out.targets[out.cur].ops.len());
        let t = &mut out.targets[out.cur];
        if let Some(Op::Prims { start, count, image: im, blend: bl }) = t.ops.last_mut()
            && *start + *count == idx
            && *im == image
            && *bl == blend
            && !sealed
        {
            *count += 1;
            let b = t.bounds.last_mut().unwrap();
            *b = union(*b, rect);
            return;
        }
        out.push(Op::Prims { start: idx, count: 1, image, blend });
    }

    fn base_prim(m: &Xf, opacity: f32) -> Prim {
        let mut p = Prim { m: [m[0], m[1], m[2], m[3]], t: [m[4], m[5], opacity, 0.0], ..Default::default() };
        if !is_affine(m) {
            p.ext = [m[6].to_bits(), m[7].to_bits(), m[8].to_bits(), EXT_ROW];
        }
        p
    }

    fn emit(&mut self, s: &Scene, geom: &mut GeomCache, out: &mut Frame, id: u32, ctx: &mut Ctx) {
        let i = id as usize;
        let b = self.bounds[i];
        if is_empty(&intersect(b, ctx.cull)) {
            out.culled += 1;
            return;
        }
        let m = self.world[i];
        let opacity = s.opacity[i];
        if opacity <= 0.0 {
            return;
        }
        match s.kind[i] {
            Kind::Free => {}
            Kind::Group => {
                if s.effects[i].iter().any(is_backdrop) {
                    self.emit_backdrop(s, geom, out, id, &m, ctx.cull);
                }
                if !self.reuse || self.recording || self.meas[i].fx {
                    self.emit_group(s, geom, out, id, ctx, m, opacity);
                    return;
                }
                let clean = s.sub_rev[i] <= self.last_rev && s.flush_rev <= self.last_rev && !self.meas[i].moved;
                if !clean {
                    // Changed or moved now: likely to again, so emit it plainly
                    // (its unchanged parts record themselves further down).
                    self.subs[i] = None;
                    self.emit_group(s, geom, out, id, ctx, m, opacity);
                    return;
                }
                if let Some(c) = self.subs[i].take() {
                    if c.rev >= s.sub_rev[i] && c.rev >= s.flush_rev && c.world == m && c.cull == ctx.cull && c.alpha == ctx.alpha && c.on_opaque == out.on_opaque() {
                        let mut c = c;
                        self.replay_sub(out, &mut c);
                        self.subs[i] = Some(c);
                        return;
                    }
                }
                self.record_sub(s, geom, out, id, ctx, m, opacity);
            }
            Kind::Rect | Kind::Ellipse | Kind::Path | Kind::Compound | Kind::Text | Kind::Ribbon => {
                let blend = s.blend[i];
                let alpha = ctx.alpha * opacity;
                if s.effects[i].iter().any(is_backdrop) {
                    self.emit_backdrop(s, geom, out, id, &m, ctx.cull);
                }
                let foreground = s.effects[i].iter().any(|e| !is_backdrop(e));
                out.cur_rect = intersect(b, ctx.cull);
                // A ribbon laps over itself, so it fades as a unit.
                let lapped = s.kind[i] == Kind::Ribbon && (alpha < 1.0 || isolated(s, i));
                if blend == BLEND_NORMAL && !foreground && !lapped {
                    self.emit_shadow_layers(s, geom, out, id, &m, alpha, ctx.cull);
                    out.cur_rect = intersect(b, ctx.cull);
                    self.emit_leaf(s, geom, out, id, &m, alpha);
                } else if let Some(hw) = hardware_blend(out.blend_here(blend)).filter(|_| !foreground && one_prim(s, i, &out.paint_images)) {
                    // Nothing in it overlaps, so blending it as it is drawn is blending it whole.
                    out.cur_blend = hw as u8;
                    self.emit_leaf(s, geom, out, id, &m, alpha);
                    out.cur_blend = 0;
                } else {
                    // A blend mode applies to the shape as a unit (shadow, fill and
                    // stroke together), so it is isolated in a layer that the
                    // compositor blends against the backdrop.
                    let reach: f32 = s.effects[i].iter().filter(|e| !is_backdrop(e)).map(|e| e.reach.max(0.0)).sum::<f32>() * max_scale(&m) + self.travel(s, i, ctx.cull);
                    let r = intersect(b, outset(ctx.cull, bounded_reach(ctx.cull, reach)));
                    let (layer, saved) = out.begin_layer(Layer {
                        rect: [r[0].floor() as i32, r[1].floor() as i32, r[2].ceil() as i32, r[3].ceil() as i32],
                        opacity: if lapped { alpha } else { 1.0 },
                        blend,
                        filter: DevFilter::None,
                        target: 0,
                        parent: 0,
                        prefix: 0,
                        mask: None,
                        clip: 0,
                        ..Default::default()
                    });
                    self.attach_effects(s, out, layer, i, &m, |_, e| !is_backdrop(e));
                    self.emit_shadow_layers(s, geom, out, id, &m, alpha, r);
                    out.cur_rect = r;
                    self.emit_leaf(s, geom, out, id, &m, if lapped { 1.0 } else { alpha });
                    out.end_layer(layer, saved);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_leaf(
        &mut self,
        s: &Scene,
        geom: &mut GeomCache,
        out: &mut Frame,
        id: u32,
        m: &Xf,
        alpha: f32,
    ) {
        let i = id as usize;
        let [sc_max, sc_min] = self.scales[i];
        let aa = 2.0 / sc_min;
        let fill = s.fill[i];
        let st = s.stroke[i];
        let zoom = zoom_bucket(sc_max);
        match s.kind[i] {
            Kind::Rect | Kind::Ellipse => {
                let ellipse = s.kind[i] == Kind::Ellipse;
                let [w, h] = s.size[i];
                if w <= 0.0 || h <= 0.0 {
                    return;
                }
                let radii = if ellipse { [0.0; 4] } else { clamp_radii(s.radii[i], w, h) };
                for sh in s.shadows[i].iter().filter(|_| !needs_shadow_layer(s, i)) {
                    let rect = [sh.dx - sh.spread, sh.dy - sh.spread, w + sh.dx + sh.spread, h + sh.dy + sh.spread];
                    let base = if ellipse { [w.min(h) * 0.5; 4] } else { radii };
                    let r = base.map(|r| if r > 0.0 { (r + sh.spread).max(0.0) } else { 0.0 });
                    let mut p = Self::base_prim(m, alpha);
                    p.info = [K_SHADOW_RRECT, NONE, sh.sigma.to_bits(), 0];
                    p.rect = rect;
                    p.radii = clamp_radii(r, rect[2] - rect[0], rect[3] - rect[1]);
                    p.quad = outset(rect, 3.0 * sh.sigma + aa);
                    p.color = sh.color;
                    Self::push_prim(out, p);
                }
                if fill != NONE {
                    let mut p = Self::base_prim(m, alpha);
                    p.info = [if ellipse { K_FILL_ELLIPSE } else { K_FILL_RRECT }, fill, 0, 0];
                    p.rect = [0.0, 0.0, w, h];
                    p.radii = radii;
                    p.quad = outset(p.rect, aa);
                    Self::push_prim(out, p);
                }
                if st.paint != NONE && st.width > 0.0 {
                    let dash = s.dashes.get(st.dash as usize).and_then(|d| d.as_ref());
                    if let Some(d) = dash {
                        // Dashes can't be an SDF: stroke the shape's outline.
                        let dims = [w.to_bits(), h.to_bits(), radii[0].to_bits(), radii[1].to_bits(), radii[2].to_bits(), radii[3].to_bits()];
                        let key = GeomKey { source: GeomSource::Shape { ellipse, dims }, style: stroke_style(&st), zoom };
                        let exact = !ellipse && radii.iter().all(|&r| r <= 0.0) && stroke_exact(&st);
                        let built = geom.get_or_build(key, exact, self.frame_no, |tol, add| {
                            push_stroke(&shape_path(ellipse, w, h, radii), &kurbo_stroke(&st, Some(d)), tol, add);
                            Some(Segments { sub: 0, even_odd: false })
                        });
                        if let Some(o) = built {
                            Self::push_outline(out, m, alpha, st.paint, o, aa);
                        }
                    } else {
                        let mut p = Self::base_prim(m, alpha);
                        p.t[3] = st.width;
                        p.info = [if ellipse { K_STROKE_ELLIPSE } else { K_STROKE_RRECT }, st.paint, 0, 0];
                        p.rect = [0.0, 0.0, w, h];
                        p.radii = radii;
                        p.quad = outset(p.rect, st.width * 0.5 + aa);
                        Self::push_prim(out, p);
                    }
                }
            }
            Kind::Text => {
                if fill != NONE {
                    self.push_glyphs(s, geom, out, id, m, alpha, fill, None, aa);
                }
                if st.paint != NONE && st.width > 0.0 {
                    self.push_glyphs(s, geom, out, id, m, alpha, st.paint, Some(st), aa);
                }
            }
            Kind::Compound => {
                let hash = members_hash(&s.members[i], &s.paths);
                let source = GeomSource::Compound { node: id, hash };
                let members = &s.members[i];
                let exact = members_exact(members, &s.paths);
                if fill != NONE {
                    let key = GeomKey { source, style: GeomStyle::Fill { even_odd: false }, zoom };
                    let built = geom.get_or_build(key, exact, self.frame_no, |tol, add| {
                        let outline = compound_outline(members, &s.paths, tol);
                        push_segments(&outline, tol, false, add);
                        Some(Segments { sub: 0, even_odd: false })
                    });
                    if let Some(o) = built {
                        Self::push_outline(out, m, alpha, fill, o, aa);
                    }
                }
                if st.paint != NONE && st.width > 0.0 {
                    let dash = s.dashes.get(st.dash as usize).and_then(|d| d.as_ref());
                    let key = GeomKey { source, style: stroke_style(&st), zoom };
                    let built = geom.get_or_build(key, exact && stroke_exact(&st), self.frame_no, |tol, add| {
                        let union = compound_outline(members, &s.paths, tol);
                        push_stroke(&union, &kurbo_stroke(&st, dash), tol, add);
                        Some(Segments { sub: 0, even_odd: false })
                    });
                    if let Some(o) = built {
                        Self::push_outline(out, m, alpha, st.paint, o, aa);
                    }
                }
            }
            Kind::Path => {
                let pid = s.path[i];
                let Some(pd) = s.paths.get(pid) else { return };
                let source = GeomSource::Path { id: pid, version: pd.version };
                if fill != NONE {
                    let even_odd = s.fill_rule[i] == 1;
                    let key = GeomKey { source, style: GeomStyle::Fill { even_odd }, zoom };
                    let built = geom.get_or_build(key, !pd.has_curves, self.frame_no, |tol, add| {
                        push_segments(&pd.path, tol, false, add);
                        Some(Segments { sub: 0, even_odd })
                    });
                    if let Some(o) = built {
                        Self::push_outline(out, m, alpha, fill, o, aa);
                    }
                }
                if st.paint != NONE && st.width > 0.0 {
                    let dash = s.dashes.get(st.dash as usize).and_then(|d| d.as_ref());
                    let key = GeomKey { source, style: stroke_style(&st), zoom };
                    let built = geom.get_or_build(key, !pd.has_curves && stroke_exact(&st), self.frame_no, |tol, add| {
                        push_stroke(&pd.path, &kurbo_stroke(&st, dash), tol, add);
                        Some(Segments { sub: 0, even_odd: false })
                    });
                    if let Some(o) = built {
                        Self::push_outline(out, m, alpha, st.paint, o, aa);
                    }
                }
            }
            Kind::Ribbon => {
                let Some(r) = &s.ribbon[i] else { return };
                let Some(image) = out.paint_images.get(r.brush as usize).copied().filter(|&b| b != NONE) else { return };
                let Some(brush) = s.paints.paints.get(r.brush as usize) else { return };
                for (k, spine) in r.spines.iter().enumerate() {
                    let at = geom.ribbon(r.hashes[k], self.frame_no, || crate::ribbon::records(spine, r.cap, r.reach, r.prints));
                    let mut p = Self::base_prim(m, alpha);
                    let row = p.ext;
                    p.info = [K_RIBBON, fill, r.prints as u32, 0];
                    if row[3] == EXT_ROW {
                        p.info[0] |= PROJECTIVE;
                        p.rect = [f32::from_bits(row[0]), f32::from_bits(row[1]), f32::from_bits(row[2]), 0.0];
                    }
                    p.rect[3] = spine.length;
                    p.radii = [r.reach, aa, brush.geom[3], brush.geom[2]];
                    let end = spine.points.len() - 1;
                    p.quad = [spine.points[0][6], spine.points[end][6], r.cap as f32, spine.closed as u32 as f32];
                    p.ext = [at, r.counts[k], 0, r.brush];
                    Self::push_run(out, p, image);
                }
            }
            _ => {}
        }
    }
}

/// A curve-free outline stroked without a round join or cap is lines only too.
/// Its joins still depend on the tolerance, which `GeomCache` sets finest.
fn stroke_exact(st: &Stroke) -> bool {
    st.join != 1 && st.cap != 1
}

/// Whether a path or compound leaf's fill outline is lines only.
fn leaf_exact(s: &Scene, i: usize) -> bool {
    match s.kind[i] {
        Kind::Compound => members_exact(&s.members[i], &s.paths),
        _ => s.paths.get(s.path[i]).is_some_and(|p| !p.has_curves),
    }
}

fn stroke_style(st: &Stroke) -> GeomStyle {
    GeomStyle::Stroke {
        width: st.width.to_bits(),
        join: st.join,
        cap: st.cap,
        miter: st.miter.to_bits(),
        dash: st.dash,
    }
}
