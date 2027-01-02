//! Lists of copies that stay on the GPU while nothing about them changes: a mesh drawn many times whose places an author gives.

use super::*;
use crate::scene::ListDesc;
use std::sync::Arc;

pub(super) type Box3 = (Vec3, Vec3);

/// A list as the frame that brought it said, and as it last stood.
pub(super) struct KeptList {
    desc: ListDesc,
    /// Which copy of those written each is, where they were put by their place: then what a view sees of them are few runs.
    order: Option<Vec<u32>>,
    stands: Option<Standing>,
    /// What the shader reads of it as it stands, once something drew it so.
    buf: Option<wgpu::Buffer>,
}

/// Where every copy of a draw is.
#[derive(Clone)]
pub(super) struct Standing {
    world: Mat4,
    own: Option<Box3>,
    boxed: bool,
    pub(super) copies: Arc<Vec<Mat4>>,
    pub(super) boxes: Option<Arc<Vec<Box3>>>,
    pub(super) within: Option<Box3>,
    /// The box around one of them isn't made of finite numbers.
    pub(super) astray: bool,
}

impl Standing {
    /// `locals` in `world`, each inside `own`; `boxed`: with the box around each.
    pub(super) fn new(world: Mat4, locals: &[Mat4], own: Option<Box3>, boxed: bool) -> Standing {
        Self::of(world, if locals.is_empty() { vec![world] } else { locals.iter().map(|l| world * *l).collect() }, own, boxed)
    }

    fn of(world: Mat4, copies: Vec<Mat4>, own: Option<Box3>, boxed: bool) -> Standing {
        let mut boxes = (boxed && own.is_some()).then(|| Vec::with_capacity(copies.len()));
        let mut within: Option<Box3> = None;
        let mut astray = false;
        if let Some(own) = own {
            for m in &copies {
                let (lo, hi) = super::boxed(own, m);
                boxes.iter_mut().for_each(|b| b.push((lo, hi)));
                if lo.is_finite() && hi.is_finite() {
                    within = Some(within.map_or((lo, hi), |(a, b)| (a.min(lo), b.max(hi))));
                } else {
                    astray = true;
                }
            }
        }
        Standing { world, own, boxed, copies: Arc::new(copies), boxes: boxes.map(Arc::new), within, astray }
    }
}

/// What the shader reads of a copy, the `k`th of its draw.
pub(super) fn instance(k: usize, m: &Mat4, color: Vec3) -> InstanceU {
    InstanceU { model: mat(*m), color: v4(color, k as f32) }
}

/// Fewer copies than this are drawn in as many runs however they lie.
const FEW: usize = 64;

/// Whether the copies `m` is on look the same whichever is drawn first. An author's shader is told which it is.
fn in_any_order(m: &MaterialDesc) -> bool {
    !m.transparent && m.blend == Blend::Normal && m.depth_test && m.depth_write && m.surface.is_none()
}

impl KeptList {
    pub(super) fn destroy(&self) {
        self.buf.iter().for_each(wgpu::Buffer::destroy);
    }

    pub(super) fn colored(&self) -> bool {
        !self.desc.colors.is_empty()
    }

    /// Puts its copies by their place, or back as they were written.
    fn arrange(&mut self, by_place: bool) {
        let from = match self.order.take() {
            None => self.desc.places.by_place(),
            Some(order) => {
                let mut back = vec![0; order.len()];
                order.iter().enumerate().for_each(|(k, was)| back[*was as usize] = k as u32);
                back
            }
        };
        self.desc.arrange(&from);
        self.order = by_place.then_some(from);
        self.stands = None;
    }
}

impl Renderer3D {
    /// Takes in the lists `scene` brings, and lets go of those it no longer draws.
    pub(super) fn take_lists(&mut self, scene: &mut Scene) {
        self.spare_lists.drain(..).for_each(|b| b.destroy());
        let mut brought = Vec::new();
        for (id, desc) in scene.lists.drain(..) {
            brought.push(id);
            if let Some(old) = self.lists.insert(id, KeptList { desc, order: None, stands: None, buf: None }) {
                old.destroy();
            }
        }
        let live = &scene.list_refs;
        let mut gone = Vec::new();
        self.lists.retain(|id, l| {
            let kept = live.contains(id);
            if !kept {
                gone.push(l.desc.places.len());
                self.spare_lists.extend(l.buf.take());
            }
            kept
        });
        let as_written: HashSet<u32> = scene.draws.iter().filter(|d| !d.materials.iter().all(|m| in_any_order(m))).filter_map(|d| d.list).collect();
        for (id, l) in &mut self.lists {
            let by_place = l.desc.places.len() >= FEW && !as_written.contains(id);
            // One that takes another's place is likely one that moves: it is put in order once it stays.
            if by_place != l.order.is_some() && !(by_place && brought.contains(id) && gone.contains(&l.desc.places.len())) {
                l.arrange(by_place);
                self.spare_lists.extend(l.buf.take());
            }
        }
    }

    /// Which copy of a draw, of those written, its `k`th is.
    pub(super) fn written(&self, list: Option<u32>, k: usize) -> usize {
        list.and_then(|id| self.lists.get(&id)?.order.as_ref()).map_or(k, |order| order[k] as usize)
    }

    /// Where the copies of list `id` stand in `world`: as they did, where that is the same.
    pub(super) fn standing_list(&mut self, id: u32, world: Mat4, own: Option<Box3>, boxed: bool) -> Option<Standing> {
        let l = self.lists.get_mut(&id)?;
        if let Some(s) = l.stands.as_ref().filter(|s| s.world == world && s.own == own && s.boxed == boxed) {
            return Some(s.clone());
        }
        // The boxes are for telling which views see it: the shader has no use for them.
        if l.stands.as_ref().is_none_or(|s| s.world != world) {
            self.spare_lists.extend(l.buf.take());
        }
        let s = Standing::of(world, l.desc.places.within(world), own, boxed);
        l.stands = Some(s.clone());
        Some(s)
    }

    /// The colour of each copy of `d`, where they have one: its own, or its list's.
    pub(super) fn colors_of<'a>(&'a self, d: &'a Draw) -> &'a [Vec3] {
        d.list.and_then(|id| self.lists.get(&id)).map_or(&d.instance_colors, |l| &l.desc.colors)
    }

    /// Has what the shader reads of list `id` on the GPU, as it stands.
    pub(super) fn upload_list(&mut self, id: u32) {
        let Some(l) = self.lists.get_mut(&id) else { return };
        let (None, Some(s)) = (&l.buf, &l.stands) else { return };
        let all: Vec<InstanceU> = s.copies.iter().enumerate().map(|(k, m)| instance(l.order.as_ref().map_or(k, |o| o[k] as usize), m, l.desc.colors.get(k).copied().unwrap_or(Vec3::ONE))).collect();
        let data: &[u8] = bytemuck::cast_slice(&all);
        // One that moves is another list each frame, as long as the one before.
        l.buf = Some(match self.spare_lists.iter().position(|b| b.size() == padded_size(data)) {
            Some(i) => {
                let b = self.spare_lists.swap_remove(i);
                fill_buffer(&self.queue, &b, data);
                b
            }
            None => init_buffer(&self.device, &self.queue, "r3d-list", data, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
        });
    }

    /// The buffer the copies of a draw are in: a list's own, or the frame's.
    pub(super) fn copies_buf(&self, list: Option<u32>) -> &wgpu::Buffer {
        list.and_then(|id| self.lists.get(&id)?.buf.as_ref()).unwrap_or(&self.inst_buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_near_each_other_come_together_and_go_back() {
        let n = 400u32;
        let at = |k: u32| Vec3::new((k * 7 % 20) as f32, 0.0, (k * 7 / 20 % 20) as f32);
        let flat = Places::Flat { at: (0..n).flat_map(|k| at(k).to_array()).collect(), turns: Vec::new(), scales: (0..n).map(|k| k as f32 + 1.0).collect() };
        for places in [Places::Each((0..n).map(|k| Mat4::from_translation(at(k))).collect()), flat] {
            let written = places.within(Mat4::IDENTITY);
            let mut l = KeptList { desc: ListDesc { places, colors: vec![Vec3::X; 3] }, order: None, stands: None, buf: None };
            l.arrange(true);
            let order = l.order.clone().unwrap();
            let copies = l.desc.places.within(Mat4::IDENTITY);
            assert!(order.iter().zip(&copies).all(|(was, m)| written[*was as usize] == *m));
            assert!(order.iter().zip(&l.desc.colors).all(|(was, c)| *c == if *was < 3 { Vec3::X } else { Vec3::ONE }));
            let apart = |all: &[Mat4]| all.chunks(10).map(|c| c.iter().fold(0f32, |far, m| far.max(m.w_axis.distance(c[0].w_axis)))).sum::<f32>();
            assert!(apart(&copies) < 0.6 * apart(&written), "{} {}", apart(&copies), apart(&written));
            l.arrange(false);
            assert!(l.order.is_none() && l.desc.places.within(Mat4::IDENTITY) == written);
        }
    }
}
