//! Lists of copies that stay on the GPU while nothing about them changes: a mesh drawn many times whose places an author gives.

use super::*;
use crate::scene::ListDesc;
use std::sync::Arc;

pub(super) type Box3 = (Vec3, Vec3);

/// A list as the frame that brought it said, and as it last stood.
pub(super) struct KeptList {
    desc: ListDesc,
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
    let nm = Mat3::from_mat4(*m).inverse().transpose();
    InstanceU { model: mat(*m), normal: [v4(nm.x_axis, k as f32), v4(nm.y_axis, 0.0), v4(nm.z_axis, 0.0)], color: v4(color, 1.0) }
}

impl KeptList {
    pub(super) fn destroy(&self) {
        self.buf.iter().for_each(wgpu::Buffer::destroy);
    }

    pub(super) fn colored(&self) -> bool {
        !self.desc.colors.is_empty()
    }
}

impl Renderer3D {
    /// Takes in the lists `scene` brings, and lets go of those it no longer draws.
    pub(super) fn take_lists(&mut self, scene: &mut Scene) {
        self.spare_lists.drain(..).for_each(|b| b.destroy());
        for (id, desc) in scene.lists.drain(..) {
            if let Some(old) = self.lists.insert(id, KeptList { desc, stands: None, buf: None }) {
                old.destroy();
            }
        }
        let live = &scene.list_refs;
        self.lists.retain(|id, l| {
            let kept = live.contains(id);
            if !kept {
                self.spare_lists.extend(l.buf.take());
            }
            kept
        });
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
        let all: Vec<InstanceU> = s.copies.iter().enumerate().map(|(k, m)| instance(k, m, l.desc.colors.get(k).copied().unwrap_or(Vec3::ONE))).collect();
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
