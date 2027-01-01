//! What a clean subtree drew before, drawn again with its indices moved.

use super::*;

/// What `emit` produced for a clean group: replayed, with its indices moved,
/// while the subtree and its inputs (world transform, cull, alpha) stay the
/// same. Recorded at the frontier between changed and unchanged parts of the
/// tree, so a frame where a few nodes move reuses everything else.
pub(super) struct SubCache {
    /// Scene revision when recorded; valid while the subtree's revision and
    /// the flush revision are not newer.
    pub(super) rev: u64,
    pub(super) world: Xf,
    pub(super) cull: Rect,
    pub(super) alpha: f32,
    /// Frame state at entry when recorded: counts of prims, entry-target ops,
    /// targets, layers, clips, effects; the entry target and clip.
    base: [u32; 6],
    entry_target: u32,
    entry_clip: u32,
    /// `Frame::on_opaque` at entry: blends are chosen by it.
    pub(super) on_opaque: bool,
    prims: Vec<Prim>,
    ops: Vec<Op>,
    bounds: Vec<Rect>,
    targets: Vec<TargetOps>,
    layers: Vec<Layer>,
    clips: Vec<ClipInfo>,
    culled: u32,
    exit_rect: Rect,
    /// Where it was placed in the last main build: (build, prim start, clip
    /// shift, entry clip). Same as now → its prims are unchanged on the GPU.
    placed: (u64, u32, u32, u32),
}

impl FrameBuilder {
    /// Emits group `id` and keeps what it produced for later builds.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn record_sub(&mut self, s: &Scene, geom: &mut GeomCache, out: &mut Frame, id: u32, ctx: &mut Ctx, m: Xf, opacity: f32) {
        let et = out.cur;
        let base = [
            out.prims.len() as u32,
            out.targets[et].ops.len() as u32,
            out.targets.len() as u32,
            out.layers.len() as u32,
            out.clips.len() as u32,
            out.effects.len() as u32,
        ];
        let (entry_clip, culled0, seal0) = (out.cur_clip, out.culled, out.seal);
        let (cull, alpha) = (ctx.cull, ctx.alpha);
        out.seal = (et, base[1] as usize);
        self.recording = true;
        self.emit_group(s, geom, out, id, ctx, m, opacity);
        self.recording = false;
        out.seal = seal0;
        // Only what the relocation in `replay_sub` understands is kept.
        let ok = out.effects.len() as u32 == base[5]
            && out.cur == et
            && out.cur_clip == entry_clip
            && out.prims[base[0] as usize..].iter().all(|p| p.info[3] == 0 || p.info[3] == entry_clip || p.info[3] > base[4]);
        if ok {
            let t = &out.targets[et];
            let c = SubCache {
                rev: s.revision,
                world: m,
                cull,
                alpha,
                base,
                entry_target: et as u32,
                entry_clip,
                on_opaque: out.on_opaque(),
                prims: out.prims[base[0] as usize..].to_vec(),
                ops: t.ops[base[1] as usize..].to_vec(),
                bounds: t.bounds[base[1] as usize..].to_vec(),
                targets: out.targets[base[2] as usize..].iter().map(|t| TargetOps { ops: t.ops.clone(), bounds: t.bounds.clone() }).collect(),
                layers: out.layers[base[3] as usize..].to_vec(),
                clips: out.clips[base[4] as usize..].to_vec(),
                culled: out.culled - culled0,
                exit_rect: out.cur_rect,
                placed: (self.main_builds, base[0], 0, entry_clip),
            };
            self.subs[id as usize] = Some(Box::new(c));
        }
        Self::merge_first_run(out, et, base[1] as usize);
    }

    /// Appends a recorded subtree's output, its indices moved to where it
    /// lands in this frame.
    pub(super) fn replay_sub(&mut self, out: &mut Frame, c: &mut SubCache) {
        let et = out.cur;
        let p0 = out.prims.len() as u32;
        let o0 = out.targets[et].ops.len() as u32;
        let (dp, dt, dl, dc, de) = (
            p0.wrapping_sub(c.base[0]),
            (out.targets.len() as u32).wrapping_sub(c.base[2]),
            (out.layers.len() as u32).wrapping_sub(c.base[3]),
            (out.clips.len() as u32).wrapping_sub(c.base[4]),
            (out.effects.len() as u32).wrapping_sub(c.base[5]),
        );
        let (old_clip, new_clip, clip_base) = (c.entry_clip, out.cur_clip, c.base[4]);
        let map_clip = move |k: u32| {
            if k == 0 {
                0
            } else if k > clip_base {
                k.wrapping_add(dc)
            } else {
                debug_assert_eq!(k, old_clip);
                new_clip
            }
        };
        let start = out.prims.len();
        out.prims.extend_from_slice(&c.prims);
        if dc != 0 || old_clip != new_clip {
            for p in &mut out.prims[start..] {
                p.info[3] = map_clip(p.info[3]);
            }
        }
        // Unchanged since the last build's placement: its prims are already
        // on the GPU at these indices.
        let placed = (self.main_builds, p0, dc, new_clip);
        if c.placed == (self.main_builds - 1, p0, dc, new_clip) && !c.prims.is_empty() {
            let end = p0 + c.prims.len() as u32;
            match out.clean.last_mut() {
                Some(r) if r[1] == p0 => r[1] = end,
                _ => out.clean.push([p0, end]),
            }
        }
        c.placed = placed;
        let (old_et, base_ops) = (c.entry_target, c.base[1]);
        let reloc_op = |op: &Op| match *op {
            Op::Prims { start, count, image, blend } => Op::Prims { start: start.wrapping_add(dp), count, image, blend },
            Op::Composite(l) => Op::Composite(l.wrapping_add(dl)),
        };
        {
            let t = &mut out.targets[et];
            t.ops.extend(c.ops.iter().map(reloc_op));
            t.bounds.extend_from_slice(&c.bounds);
        }
        for t in &c.targets {
            out.targets.push(TargetOps { ops: t.ops.iter().map(reloc_op).collect(), bounds: t.bounds.clone() });
        }
        for l in &c.layers {
            let mut l = *l;
            l.target = l.target.wrapping_add(dt);
            if l.parent == old_et {
                l.parent = et as u32;
                l.prefix = l.prefix.wrapping_sub(base_ops).wrapping_add(o0);
            } else {
                l.parent = l.parent.wrapping_add(dt);
            }
            l.mask = l.mask.map(|(m, mode)| (m.wrapping_add(dl), mode));
            l.clip = map_clip(l.clip);
            if l.effects.1 != 0 {
                l.effects.0 = l.effects.0.wrapping_add(de);
            }
            out.layers.push(l);
        }
        for k in &c.clips {
            out.clips.push(ClipInfo { prim: k.prim.wrapping_add(dp), parent: map_clip(k.parent), rect: k.rect });
        }
        out.culled += c.culled;
        out.reused += c.prims.len() as u32;
        out.cur_rect = c.exit_rect;
        Self::merge_first_run(out, et, o0 as usize);
    }

    /// Joins the first prim run a subtree appended at op `k` of target `t`
    /// to the run before it, as `push_prim` would have without the seal.
    fn merge_first_run(out: &mut Frame, t: usize, k: usize) {
        let ops = &mut out.targets[t];
        if k == 0 || k >= ops.ops.len() {
            return;
        }
        if let (Op::Prims { start: s0, count: c0, image: i0, blend: b0 }, Op::Prims { start: s1, count: c1, image: i1, blend: b1 }) = (ops.ops[k - 1], ops.ops[k])
            && s0 + c0 == s1
            && (i0, b0) == (i1, b1)
        {
            ops.ops[k - 1] = Op::Prims { start: s0, count: c0 + c1, image: i0, blend: b0 };
            ops.bounds[k - 1] = union(ops.bounds[k - 1], ops.bounds[k]);
            ops.ops.remove(k);
            ops.bounds.remove(k);
        }
    }
}
