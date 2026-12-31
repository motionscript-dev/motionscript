//! Pictures kept between frames: the run of ops a target begins with, drawn once and copied back while it stays as
//! it was, so a drawing of hundreds of strokes costs what changes on top of it (DESIGN.md §4.4.2).
//!
//! A picture is found by content, never by node: every op of a heavy target is hashed with all it draws from
//! (paints, images, programs, clips, layers, outlines), each hash folding in the ones before it. Two frames whose
//! hashes agree up to op k hold the same pixels up to op k. A picture has its target's own format, so continuing on
//! a copy of it rounds exactly as drawing everything would.

use std::hash::Hasher;

use crate::frame::{hardware_blend, DevFilter, Frame, Op, Prim, K_PATH, K_RIBBON};
use crate::fxhash::{FxHashMap, FxHasher};
use crate::protocol::OP_DEF_PAINT;
use crate::scene::{NONE, USER_FILL};

/// Heavy draws below which a target is simply drawn: about what a copy and its bookkeeping are worth.
const MIN_HEAVY: u32 = 12;
/// An outline is heavy from this many bands, about 8 segments each (`GeomCache::get_or_build`), over this many device
/// px: a drawn line, not a letter.
const HEAVY_BANDS: u32 = 4;
const HEAVY_AREA: f32 = 4096.0;
const MAX_BYTES: u64 = 256 << 20;
/// Frames an unused picture is held. Long while its kind of content is still drawn: a pen at rest leaves the picture
/// under its stroke unused until it moves on.
const IDLE: u64 = 240;
const IDLE_LIGHT: u64 = 30;

/// Where in a target's ops drawing starts or stops: an op, and a prim into its run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Cut {
    pub op: usize,
    pub prim: u32,
}

pub struct Picture {
    /// The hash of the ops it holds; 0 while it holds none.
    key: u64,
    pub tex: wgpu::Texture,
    pub view: wgpu::TextureView,
    format: wgpu::TextureFormat,
    /// Device px it covers.
    pub rect: [i32; 4],
    canvas: [u32; 2],
    /// Shared by a picture and those continued from it: one to draw on and the one before it.
    line: u64,
    last_used: u64,
}

impl Picture {
    fn bytes(&self) -> u64 {
        bytes(self.format, self.rect)
    }
}

fn bytes(format: wgpu::TextureFormat, r: [i32; 4]) -> u64 {
    (r[2] - r[0]) as u64 * (r[3] - r[1]) as u64 * format.block_copy_size(None).unwrap_or(8) as u64
}

/// How one target is drawn: from a picture, after bringing it up to date.
#[derive(Clone, Copy, Debug)]
pub struct TargetPlan {
    /// A picture that holds the ops before its cut.
    pub base: Option<(usize, Cut)>,
    /// A picture to draw this frame, up to its cut: `base` continued, or from nothing.
    pub build: Option<(usize, Cut)>,
}

impl TargetPlan {
    /// The picture the target starts from, and where drawing goes on.
    pub fn start(&self) -> (usize, Cut) {
        self.build.or(self.base).expect("a plan has a picture")
    }
}

/// One frame's use of the kept pictures.
pub struct Plan {
    pub targets: Vec<Option<TargetPlan>>,
    /// Layers something still draws; the rest are only inside pictures.
    pub live: Vec<bool>,
    seen: Vec<Vec<u64>>,
    built: Vec<(usize, u64)>,
}

/// The canvas a frame is drawn for.
pub struct Canvas {
    pub size: [u32; 2],
    pub format: wgpu::TextureFormat,
    pub clear: [f32; 4],
}

/// What a frame's ops name by id, as a hash of the content behind it.
pub struct Sources<'a> {
    pub defs: &'a FxHashMap<(u32, u32), u64>,
    pub image: &'a dyn Fn(u32) -> u64,
    pub program: &'a dyn Fn(u32) -> u64,
    /// `GeomCache::epoch`: prims name outlines by where they lie.
    pub epoch: u64,
}

#[derive(Default)]
pub struct Keep {
    pub pictures: Vec<Picture>,
    /// The hashes of the last frame's heavy targets.
    seen: Vec<Vec<u64>>,
    frame: u64,
    lines: u64,
}

impl Keep {
    pub fn bytes(&self) -> u64 {
        self.pictures.iter().map(Picture::bytes).sum()
    }

    pub fn clear(&mut self) {
        for p in self.pictures.drain(..) {
            p.tex.destroy();
        }
        self.seen.clear();
    }

    /// Decides what this frame draws and what it copies. `None`: draw everything.
    pub fn plan(&mut self, device: &wgpu::Device, frame: &Frame, sources: &Sources, canvas: &Canvas, layer_format: wgpu::TextureFormat) -> Option<Plan> {
        self.frame += 1;
        self.drop_where(|p| p.canvas != canvas.size);
        if frame.prims.iter().filter(|p| heavy(p)).take(MIN_HEAVY as usize).count() < MIN_HEAVY as usize {
            self.seen.clear();
            return None;
        }
        let mut digest = Digest::new(frame, sources, canvas);
        digest.target(0);
        let units = digest.units;
        let mut p = Planner {
            keep: self,
            device,
            frame,
            canvas,
            layer_format,
            units: &units,
            claimed: Vec::new(),
            plan: Plan { targets: vec![None; frame.targets.len()], live: vec![false; frame.layers.len()], seen: Vec::new(), built: Vec::new() },
        };
        p.mark(0, [0, 0, canvas.size[0] as i32, canvas.size[1] as i32]);
        let mut plan = p.plan;
        plan.seen = units.into_iter().flatten().map(|u| u.marks).collect();
        Some(plan)
    }

    /// The frame `plan` was for is on its way to the GPU, pictures included.
    pub fn submitted(&mut self, plan: Option<Plan>) {
        let idle = if plan.is_some() { IDLE } else { IDLE_LIGHT };
        if let Some(plan) = plan {
            for (i, key) in plan.built {
                self.pictures[i].key = key;
            }
            self.seen = plan.seen;
        }
        let now = self.frame;
        self.drop_where(|p| now - p.last_used > idle);
    }

    fn drop_where(&mut self, gone: impl Fn(&Picture) -> bool) {
        self.pictures.retain(|p| {
            let gone = gone(p);
            if gone {
                p.tex.destroy();
            }
            !gone
        });
    }
}

struct Planner<'a> {
    keep: &'a mut Keep,
    device: &'a wgpu::Device,
    frame: &'a Frame,
    canvas: &'a Canvas,
    layer_format: wgpu::TextureFormat,
    units: &'a [Option<Units>],
    /// Pictures this frame draws from or into.
    claimed: Vec<usize>,
    plan: Plan,
}

impl Planner<'_> {
    /// Plans target `t`, which covers `rect`, and marks the layers left to draw in it, theirs included.
    fn mark(&mut self, t: usize, rect: [i32; 4]) {
        let units = self.units;
        let plan = units[t].as_ref().and_then(|u| self.pick(t, u, rect));
        self.plan.targets[t] = plan;
        let from = plan.map_or(0, |p| p.base.map_or(0, |b| b.1.op));
        let frame = self.frame;
        let ops = &frame.targets[t];
        // A blend that reads what is under it is given that drawn again (`Exec::backdrops`), pictures or not.
        let mut under: Vec<[i32; 4]> = Vec::new();
        for (k, op) in ops.ops.iter().enumerate().rev() {
            let Op::Composite(l) = *op else { continue };
            let b = ops.bounds[k];
            let replayed = |c: &[i32; 4]| !(b[0] >= c[2] as f32 || b[2] <= c[0] as f32 || b[1] >= c[3] as f32 || b[3] <= c[1] as f32);
            if k < from && !under.iter().any(replayed) {
                continue;
            }
            let layer = &frame.layers[l as usize];
            if layer.backdrop || hardware_blend(layer.blend).is_none() {
                under.push(layer.rect);
            }
            for l in [Some(l), layer.mask.map(|m| m.0)].into_iter().flatten() {
                if !std::mem::replace(&mut self.plan.live[l as usize], true) {
                    let layer = &frame.layers[l as usize];
                    self.mark(layer.target as usize, layer.rect);
                }
            }
        }
    }

    fn pick(&mut self, t: usize, u: &Units, rect: [i32; 4]) -> Option<TargetPlan> {
        let format = if t == 0 { self.canvas.format } else { self.layer_format };
        let base = (0..self.keep.pictures.len())
            .filter(|&i| {
                let p = &self.keep.pictures[i];
                p.key != 0 && p.format == format && contains(p.rect, rect)
            })
            .filter_map(|i| u.marks.iter().position(|&m| m == self.keep.pictures[i].key).map(|at| (i, at)))
            .max_by_key(|&(_, at)| at);
        if let Some((i, _)) = base {
            self.keep.pictures[i].last_used = self.keep.frame;
            self.claimed.push(i);
        }
        // What the last frame drew too, less the light ops on top: those (a caption, a cursor) come and go.
        let same = self.keep.seen.iter().map(|s| s.iter().zip(&u.marks).take_while(|(a, b)| a == b).count()).max().unwrap_or(0).saturating_sub(1);
        let to = (1..=same).rev().find(|&k| u.heavy[k] > u.heavy[k - 1]).unwrap_or(0);
        let held = base.map_or(0, |(_, at)| at);
        let more = u.heavy[to].saturating_sub(u.heavy[held]);
        let worth = to > held && if base.is_some() { more > 0 } else { more >= MIN_HEAVY };
        let build = if worth { self.claim(format, rect, base.map(|b| b.0)) } else { None };
        if let Some(i) = build {
            self.plan.built.push((i, u.marks[to]));
        }
        let plan = TargetPlan { base: base.map(|(i, at)| (i, u.cuts[at])), build: build.map(|i| (i, u.cuts[to])) };
        (plan.base.is_some() || plan.build.is_some()).then_some(plan)
    }

    /// A picture to draw into: the spare of `base`'s line, one nothing used lately, or a new one.
    fn claim(&mut self, format: wgpu::TextureFormat, rect: [i32; 4], base: Option<usize>) -> Option<usize> {
        let [w, h] = self.canvas.size.map(|v| v as i32);
        let covers = base.map_or([rect[0].min(0), rect[1].min(0), rect[2].max(w), rect[3].max(h)], |b| self.keep.pictures[b].rect);
        let now = self.keep.frame;
        let line = match base {
            Some(b) => self.keep.pictures[b].line,
            None => {
                self.keep.lines += 1;
                self.keep.lines
            }
        };
        let free = |p: &Picture| p.format == format && p.rect == covers;
        let pictures = &self.keep.pictures;
        let found = (0..pictures.len())
            .filter(|i| !self.claimed.contains(i) && free(&pictures[*i]) && (pictures[*i].line == line || pictures[*i].last_used + 1 < now))
            .min_by_key(|&i| (pictures[i].line != line, pictures[i].last_used));
        let i = match found {
            Some(i) => i,
            None => self.create(format, covers)?,
        };
        let p = &mut self.keep.pictures[i];
        (p.key, p.line, p.last_used) = (0, line, now);
        self.claimed.push(i);
        Some(i)
    }

    fn create(&mut self, format: wgpu::TextureFormat, rect: [i32; 4]) -> Option<usize> {
        let (w, h) = ((rect[2] - rect[0]) as u32, (rect[3] - rect[1]) as u32);
        let max = self.device.limits().max_texture_dimension_2d;
        // Indices are already handed out this frame, so nothing is dropped to make room: idle pictures go by themselves.
        if w == 0 || h == 0 || w > max || h > max || self.keep.bytes() + bytes(format, rect) > MAX_BYTES {
            return None;
        }
        let tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("kept"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let view = tex.create_view(&Default::default());
        self.keep.pictures.push(Picture { key: 0, tex, view, format, rect, canvas: self.canvas.size, line: 0, last_used: self.keep.frame });
        Some(self.keep.pictures.len() - 1)
    }
}

fn contains(a: [i32; 4], b: [i32; 4]) -> bool {
    a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]
}

fn heavy(p: &Prim) -> bool {
    match p.info[0] & 0xff {
        K_RIBBON => true,
        K_PATH => {
            let scale = (p.m[0] * p.m[3] - p.m[1] * p.m[2]).abs();
            p.ext[1] >= HEAVY_BANDS && (p.quad[2] - p.quad[0]) * (p.quad[3] - p.quad[1]) * scale >= HEAVY_AREA
        }
        _ => false,
    }
}

/// A target's ops, one entry per prim and composite. Entry k covers the first k.
struct Units {
    marks: Vec<u64>,
    heavy: Vec<u32>,
    cuts: Vec<Cut>,
}

/// Hashes a frame's targets, layers before what they are drawn in.
struct Digest<'a> {
    frame: &'a Frame,
    sources: &'a Sources<'a>,
    canvas_seed: u64,
    clips: Vec<u64>,
    /// Per target, its whole hash and heavy draws.
    done: Vec<Option<(u64, u32)>>,
    /// Of the heavy ones.
    units: Vec<Option<Units>>,
}

impl<'a> Digest<'a> {
    fn new(frame: &'a Frame, sources: &'a Sources<'a>, canvas: &Canvas) -> Self {
        let n = frame.targets.len();
        let mut h = FxHasher::default();
        h.write(bytemuck::bytes_of(&canvas.size));
        h.write(bytemuck::bytes_of(&canvas.clear));
        let mut d = Digest {
            frame,
            sources,
            canvas_seed: mix(h.finish()),
            clips: Vec::with_capacity(frame.clips.len()),
            done: vec![None; n],
            units: (0..n).map(|_| None).collect(),
        };
        // A clip's parent comes before it.
        for c in &frame.clips {
            let mut h = FxHasher::default();
            h.write_u64(d.prim(&frame.prims[c.prim as usize]));
            h.write_u64(d.clip(c.parent));
            h.write(bytemuck::bytes_of(&c.rect));
            d.clips.push(mix(h.finish()));
        }
        d
    }

    fn def(&self, paint: u32) -> u64 {
        if paint == NONE { 0 } else { self.sources.defs.get(&(OP_DEF_PAINT, paint)).copied().unwrap_or(0) }
    }

    fn clip(&self, clip: u32) -> u64 {
        if clip == 0 { 0 } else { self.clips[clip as usize - 1] }
    }

    fn prim(&self, p: &Prim) -> u64 {
        let mut q = *p;
        let ribbon = p.info[0] & 0xff == K_RIBBON;
        (q.info[1], q.info[3]) = (0, 0);
        let mut h = FxHasher::default();
        h.write_u64(self.def(p.info[1]));
        h.write_u64(self.clip(p.info[3]));
        if ribbon {
            q.ext[3] = 0;
            h.write_u64(self.def(p.ext[3]));
        }
        h.write(bytemuck::bytes_of(&q));
        mix(h.finish())
    }

    /// What a run paints with beyond its prims.
    fn image(&self, image: u32) -> u64 {
        if image == NONE || image & USER_FILL == 0 {
            return (self.sources.image)(image);
        }
        let paint = image & !USER_FILL;
        let mut h = FxHasher::default();
        h.write_u64(self.def(paint));
        if let Some(Some(up)) = self.frame.user_paints.get(paint as usize) {
            h.write_u64((self.sources.program)(up.program));
            h.write_u64((self.sources.image)(up.texture));
            up.more.iter().for_each(|&i| h.write_u64((self.sources.image)(i)));
            h.write(bytemuck::cast_slice(&up.params));
        }
        mix(h.finish())
    }

    fn layer(&mut self, l: u32) -> (u64, u32) {
        let layer = self.frame.layers[l as usize];
        let (content, mut heavy) = self.target(layer.target as usize);
        let mut h = FxHasher::default();
        h.write_u64(content);
        h.write(bytemuck::bytes_of(&layer.rect));
        h.write_u32(layer.opacity.to_bits());
        h.write_u8(layer.blend);
        h.write_u8(layer.backdrop as u8);
        h.write_u64(self.clip(layer.clip));
        h.write(bytemuck::bytes_of(&layer.effect_box));
        h.write(bytemuck::bytes_of(&layer.node_frame));
        let (kind, filter) = match layer.filter {
            DevFilter::None => (0, [0.0; 7]),
            DevFilter::Blur { sigma } => (1, [sigma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            DevFilter::DropShadow { dx, dy, sigma, color: [r, g, b, a] } => (2, [dx, dy, sigma, r, g, b, a]),
            DevFilter::Shadow { dx, dy, sigma, color: [r, g, b, a] } => (3, [dx, dy, sigma, r, g, b, a]),
        };
        h.write_u8(kind);
        h.write(bytemuck::bytes_of(&filter));
        let (first, count) = layer.effects;
        for e in &self.frame.effects[first as usize..(first + count) as usize] {
            h.write_u32(e.index);
            h.write_u64(e.index.checked_sub(crate::gpu::USER_EFFECT).map_or(0, |id| (self.sources.program)(id)));
            h.write_u32(e.flags);
            h.write_u64((self.sources.image)(e.aux));
            h.write(bytemuck::bytes_of(&e.blur));
            h.write_usize(e.params.len());
            h.write(bytemuck::cast_slice(&e.params));
            h.write(bytemuck::bytes_of(&[e.scale, e.time]));
            h.write_u64(self.frame.fields.get(e.field as usize).map_or(0, |f| f.id));
            h.write(bytemuck::bytes_of(&e.field_origin));
        }
        if let Some((m, mode)) = layer.mask {
            let (mask, more) = self.layer(m);
            h.write_u64(mask);
            h.write_u8(mode);
            heavy += more;
        }
        (mix(h.finish()), heavy)
    }

    fn target(&mut self, t: usize) -> (u64, u32) {
        if let Some(done) = self.done[t] {
            return done;
        }
        let frame = self.frame;
        let ops = &frame.targets[t].ops;
        let mut mark = mix(self.sources.epoch ^ if t == 0 { self.canvas_seed } else { 1 });
        let mut total = 0;
        let mut u = Units { marks: vec![mark], heavy: vec![0], cuts: vec![Cut::default()] };
        let mut add = |hash: u64, heavy: u32, cut: Cut| {
            mark = mix(mark.rotate_left(17) ^ hash);
            total += heavy;
            u.marks.push(mark);
            u.heavy.push(total);
            u.cuts.push(cut);
        };
        for (k, op) in ops.iter().enumerate() {
            let next = Cut { op: k + 1, prim: 0 };
            match *op {
                Op::Prims { start, count, image, blend } => {
                    let image = self.image(image) ^ mix(blend as u64);
                    for i in 0..count {
                        let p = &frame.prims[(start + i) as usize];
                        add(self.prim(p) ^ image, heavy(p) as u32, if i + 1 < count { Cut { op: k, prim: i + 1 } } else { next });
                    }
                }
                Op::Composite(l) => {
                    let (hash, heavy) = self.layer(l);
                    add(hash, heavy, next);
                }
            }
        }
        let done = (mark, total);
        self.done[t] = Some(done);
        if total >= MIN_HEAVY {
            self.units[t] = Some(u);
        }
        done
    }
}

/// SplitMix64's finaliser: `FxHasher` alone leaves its low bits weak, and a clash here would show the wrong picture.
fn mix(mut h: u64) -> u64 {
    h = (h ^ (h >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    h = (h ^ (h >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    (h ^ (h >> 31)).max(1)
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use std::collections::BTreeMap;

    use crate::native::{release_device, NativeRenderer};
    use crate::protocol::*;

    const W: u32 = 320;
    const H: u32 = 200;
    /// Enough heavy outlines to be worth a picture.
    const LINES: u32 = 20;
    const PATH: u32 = 3;
    const GROUP: u32 = 0;
    const MULTIPLY: u32 = 1;
    const INVERT_ALPHA: u32 = 3;
    const IMAGE_PAINT: u32 = 9;

    /// Definitions by opcode and id.
    type Defs = BTreeMap<(u32, u32), Vec<u32>>;

    /// One frame's scene. A host sends a definition once, so those are apart from the nodes (`Host::send`).
    struct Scene {
        defs: Defs,
        nodes: Vec<u32>,
    }

    /// Sends scenes to a renderer as a host does: of the definitions, the new and the changed.
    struct Host {
        r: NativeRenderer,
        sent: Defs,
    }

    impl Host {
        fn send(&mut self, scene: &Scene) {
            let mut words = Vec::new();
            for (id, def) in &scene.defs {
                if self.sent.get(id) != Some(def) {
                    words.extend(def);
                    self.sent.insert(*id, def.clone());
                }
            }
            words.extend(&scene.nodes);
            self.r.apply(&words).unwrap();
        }
    }

    /// Builds a scene, each node after the ones before it.
    struct Words {
        defs: Defs,
        w: Vec<u32>,
        kids: Vec<u32>,
        next: u32,
    }

    impl Words {
        fn new() -> Words {
            let mut w = vec![OP_VIEWPORT, W, H];
            w.extend([1.0f32, 0.96, 0.94, 0.9, 1.0].map(f32::to_bits));
            w.extend([OP_CREATE, 0, GROUP]);
            let mut s = Words { defs: Defs::new(), w, kids: Vec::new(), next: 1 };
            for (id, color) in [(0, [0.1, 0.1, 0.2, 1.0]), (1, [0.8, 0.1, 0.3, 0.5]), (2, [0.1, 0.5, 0.3, 0.25])] {
                s.paint(id, color);
            }
            let mut image = vec![OP_DEF_PAINT, IMAGE_PAINT, 4];
            image.extend([1.0 / W as f32, 0.0, 0.0, 1.0 / H as f32, 0.0, 0.0, 5.0, 0.0].map(f32::to_bits));
            image.push(0);
            s.defs.insert((OP_DEF_PAINT, IMAGE_PAINT), image);
            s
        }

        fn paint(&mut self, id: u32, color: [f32; 4]) {
            let mut def = vec![OP_DEF_PAINT, id, 0, 0, 0, 0, 0];
            def.extend(color.map(f32::to_bits));
            def.push(0);
            self.defs.insert((OP_DEF_PAINT, id), def);
        }

        fn node(&mut self, kind: u32) -> u32 {
            let id = self.next;
            self.next += 1;
            self.w.extend([OP_CREATE, id, kind]);
            id
        }

        /// Line `i`, a wavy band `points` long.
        fn line(&mut self, i: u32, points: u32, paint: u32) -> u32 {
            let (id, path) = (self.node(PATH), i * 1000 + points);
            let y = 12.0 + (i % LINES) as f32 * 8.7;
            let at = |k: u32, side: f32| [10.0 + k as f32 * 2.4, y + 22.0 * (k as f32 / 5.0 + i as f32).sin() + side];
            let ring: Vec<[f32; 2]> = (0..points).map(|k| at(k, -3.3)).chain((0..points).rev().map(|k| at(k, 3.3))).collect();
            let mut verbs = vec![1u8; ring.len() + 1];
            (verbs[0], verbs[ring.len()]) = (0, 4);
            let mut def = vec![OP_DEF_PATH, path, verbs.len() as u32, ring.len() as u32];
            for four in verbs.chunks(4) {
                def.push(four.iter().enumerate().fold(0, |w, (k, &v)| w | (v as u32) << (8 * k)));
            }
            def.extend(ring.iter().flatten().map(|v| v.to_bits()));
            self.defs.insert((OP_DEF_PATH, path), def);
            self.w.extend([OP_PATH, id, path, 0, OP_FILL, id, paint]);
            id
        }

        fn group(&mut self, op: u32, value: u32, kids: &[u32]) -> u32 {
            let id = self.node(GROUP);
            self.w.extend([op, id, value]);
            self.children(id, kids);
            id
        }

        fn children(&mut self, id: u32, kids: &[u32]) {
            self.w.extend([OP_CHILDREN, id, kids.len() as u32]);
            self.w.extend(kids);
        }

        fn lines(&mut self, n: u32) -> Vec<u32> {
            (0..n).map(|i| self.line(i, 110, i % 3)).collect()
        }

        fn add(mut self, ids: &[u32]) -> Words {
            self.kids.extend(ids);
            self
        }

        fn finish(mut self) -> Scene {
            let kids = std::mem::take(&mut self.kids);
            self.children(0, &kids);
            self.w.extend([OP_ROOT, 0]);
            Scene { defs: self.defs, nodes: self.w }
        }
    }

    /// Releases the device however the test ends: a failed one that left it to thread-local teardown would abort.
    struct Device;
    impl Drop for Device {
        fn drop(&mut self) {
            release_device();
        }
    }

    fn host(keep: bool) -> Option<Host> {
        let mut r = pollster::block_on(NativeRenderer::new(W, H)).map_err(|e| eprintln!("skipped, no adapter: {e}")).ok()?;
        r.set_options(false, false);
        r.set_keep(keep);
        r.upload_rgba(5, 2, 2, &[90, 20, 10, 255].repeat(4), false).unwrap();
        Some(Host { r, sent: Defs::new() })
    }

    /// What `render_into` draws, which is what a surface shows (`read_pixels` keeps nothing).
    fn shown(r: &mut NativeRenderer) -> Vec<u8> {
        let (w, h) = r.size();
        let size = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
        let texture = r.device().create_texture(&wgpu::TextureDescriptor {
            label: None,
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let row = (w * 4).div_ceil(256) * 256;
        let buffer = r.device().create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: (row * h) as u64,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let (from, to) = (texture.clone(), buffer.clone());
        r.render_into(
            &texture.create_view(&Default::default()),
            Some(Box::new(move |enc| {
                let layout = wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: Some(h) };
                enc.copy_texture_to_buffer(from.as_image_copy(), wgpu::TexelCopyBufferInfo { buffer: &to, layout }, size);
            })),
        );
        buffer.slice(..).map_async(wgpu::MapMode::Read, |m| m.unwrap());
        r.wait_gpu().unwrap();
        r.check().unwrap();
        let mapped = buffer.slice(..).get_mapped_range().unwrap();
        mapped.chunks(row as usize).flat_map(|line| &line[..w as usize * 4]).copied().collect()
    }

    // Of `Core::stats`.
    const DRAWS: usize = 7;
    const KEPT_MIB: usize = 27;
    fn kept_mib(r: &NativeRenderer) -> f64 {
        r.stats()[KEPT_MIB]
    }

    /// Draws `frames` on a renderer that keeps pictures and one that doesn't; the draws the first made of each.
    fn compare(name: &str, frames: Vec<Scene>) -> Option<Vec<f64>> {
        let (mut kept, mut plain) = (host(true)?, host(false)?);
        let (mut draws, mut most_kept) = (Vec::new(), 0f64);
        for (i, scene) in frames.iter().enumerate() {
            kept.send(scene);
            plain.send(scene);
            let (a, b) = (shown(&mut kept.r), shown(&mut plain.r));
            let off = |by: u8| a.iter().zip(&b).filter(|(a, b)| a.abs_diff(**b) > by).count();
            // A layer's texels can round the other way, by two steps in a few of them (DESIGN.md §4.4.2).
            assert!(off(2) == 0 && off(1) <= 8, "{name}, frame {i}: {} values off by more than 1, {} by more than 2", off(1), off(2));
            assert!(a.chunks_exact(4).any(|p| p[0] < 100), "{name}, frame {i}: nothing drawn");
            assert_eq!(kept_mib(&plain.r), 0.0);
            draws.push(kept.r.stats()[DRAWS]);
            most_kept = kept_mib(&kept.r).max(most_kept);
        }
        assert!(most_kept > 0.0, "{name}: nothing was kept");
        Some(draws)
    }

    #[test]
    fn draws_what_it_would_without_pictures() {
        let _device = Device;
        let grown = |n: u32| {
            let mut s = Words::new();
            let mut kids = s.lines(LINES);
            kids.push(s.line(LINES + 3, n, 1));
            s.add(&kids).finish()
        };
        let still = || {
            let mut s = Words::new();
            let kids = s.lines(LINES);
            s.add(&kids).finish()
        };
        // Drawn on, at rest, drawn on, landed with the next begun, then taken back.
        let landed = |n: u32| {
            let mut s = Words::new();
            let mut kids = s.lines(LINES);
            kids.push(s.line(LINES + 3, 90, 1));
            kids.push(s.line(LINES + 7, n, 2));
            s.add(&kids).finish()
        };
        let frames = vec![still(), still(), grown(20), grown(40), grown(40), grown(90), landed(10), landed(30), still(), still()];
        let Some(draws) = compare("strokes", frames) else { return };
        // A run of outlines is one draw; from a picture, a copy and what is over it.
        assert_eq!(draws, [1.0, 2.0, 2.0, 2.0, 2.0, 2.0, 3.0, 2.0, 1.0, 1.0]);

        let blended = |n: u32| {
            let mut s = Words::new();
            let kids = s.lines(LINES);
            let over = s.line(LINES + 3, n, 1);
            let over = s.group(OP_BLEND, MULTIPLY, &[over]);
            s.add(&kids).add(&[over]).finish()
        };
        compare("a stroke that multiplies", vec![blended(30), blended(30), blended(60), blended(61), blended(61)]);

        let inside = |n: u32| {
            let mut s = Words::new();
            let mut kids = s.lines(LINES);
            kids.push(s.line(LINES + 3, n, 1));
            let all = s.group(OP_BLEND, MULTIPLY, &kids);
            s.add(&[all]).finish()
        };
        compare("strokes in a group that multiplies", vec![inside(30), inside(31), inside(60), inside(61), inside(61), inside(62)]);

        let cut = |n: u32| {
            let mut s = Words::new();
            let kids = s.lines(LINES);
            let ink = s.group(OP_OPACITY, 1.0f32.to_bits(), &kids);
            let eraser = s.line(LINES + 5, n, 0);
            let all = s.group(OP_MASK, INVERT_ALPHA, &[eraser, ink]);
            s.add(&[all]).finish()
        };
        compare("an eraser", vec![cut(30), cut(31), cut(60), cut(61), cut(61), cut(62)]);
    }

    #[test]
    fn a_picture_goes_with_what_it_was_drawn_from() {
        let _device = Device;
        let still = |color: [f32; 4], paint: u32| {
            let mut s = Words::new();
            s.paint(1, color);
            let mut kids = s.lines(LINES);
            kids.push(s.line(LINES + 1, 110, paint));
            s.add(&kids).finish()
        };
        let red = [0.8, 0.1, 0.3, 0.5];
        // The same ids, another colour.
        if compare("a paint changed", vec![still(red, 0), still(red, 0), still([0.0, 0.2, 0.9, 0.8], 0), still(red, 0)]).is_none() {
            return;
        }

        let Some(mut host) = host(true) else { return };
        host.send(&still(red, IMAGE_PAINT));
        let mut r = host.r;
        for _ in 0..3 {
            shown(&mut r);
        }
        let before = shown(&mut r);
        r.upload_rgba(5, 2, 2, &[10, 200, 40, 255].repeat(4), false).unwrap();
        let after = shown(&mut r);
        assert!(before != after);
        assert_eq!(after, r.read_pixels().unwrap());
    }

    #[test]
    fn pictures_are_let_go() {
        let _device = Device;
        let Some(mut host) = host(true) else { return };
        let mut s = Words::new();
        let kids = s.lines(LINES);
        let full = s.add(&kids).finish();
        let mib = |w: u32, h: u32| (w * h * 4) as f64 / (1024.0 * 1024.0);

        host.send(&full);
        shown(&mut host.r);
        assert_eq!(kept_mib(&host.r), 0.0, "nothing is known to stay after one frame");
        shown(&mut host.r);
        assert_eq!(kept_mib(&host.r), mib(W, H));
        host.r.read_pixels().unwrap();
        assert_eq!(kept_mib(&host.r), mib(W, H), "a readback has no part in it");

        host.r.resize(W / 2, H / 2);
        shown(&mut host.r);
        assert!(kept_mib(&host.r) <= mib(W / 2, H / 2), "none of another size");
        shown(&mut host.r);
        assert_eq!(kept_mib(&host.r), mib(W / 2, H / 2));

        host.r.apply(&[OP_CHILDREN, 0, 0]).unwrap();
        for _ in 0..=super::IDLE_LIGHT + 1 {
            shown(&mut host.r);
        }
        assert_eq!(kept_mib(&host.r), 0.0, "none for what is not drawn");

        host.send(&full);
        shown(&mut host.r);
        shown(&mut host.r);
        assert!(kept_mib(&host.r) > 0.0);
        host.r.set_keep(false);
        assert_eq!(kept_mib(&host.r), 0.0);
    }
}
