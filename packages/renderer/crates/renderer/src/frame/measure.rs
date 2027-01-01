//! The first pass: world transforms from the top down, device bounds from the bottom up, and the laid-out text they need.

use super::*;

/// A text node's laid-out paragraph, kept until its state changes.
pub(super) struct TextCache {
    rev: u64,
    pub(super) para: Paragraph,
    pub(super) layout: ParagraphLayout,
    /// Paragraph space → block-local (`block_shift`).
    pub(super) shift: (f32, f32),
    /// Text on a path: each glyph's placement (path space = node space).
    pub(super) placed: Option<Vec<PlacedGlyph>>,
    /// The paragraph text as UTF-16, to find trailing whitespace.
    pub(super) utf16: Vec<u16>,
    pub(super) decorations: Vec<u8>,
    pub(super) run_paints: Vec<u32>,
}

#[derive(Clone, Copy, Default)]
pub(super) struct MeasRec {
    parent: Xf,
    /// Scene revision of the measure (0 = never / flushed).
    pub(super) rev: u64,
    /// The subtree holds effects (never reused: their inputs aren't all
    /// tracked per node).
    pub(super) fx: bool,
    /// Its parent transform differs from the previous measure (or there was
    /// none): it moved, so it is not worth recording.
    pub(super) moved: bool,
}

/// Local bounds of a leaf's own shape (no stroke, no shadows).
pub(super) fn leaf_local_bounds(s: &Scene, i: usize) -> Rect {
    match s.kind[i] {
        Kind::Rect | Kind::Ellipse => [0.0, 0.0, s.size[i][0], s.size[i][1]],
        Kind::Path => s.paths.get(s.path[i]).map(|p| p.bounds).unwrap_or(empty_rect()),
        Kind::Compound => {
            let mut local = empty_rect();
            for mb in s.members[i].iter().filter(|mb| mb.adds_area()) {
                let r = match mb.kind {
                    3 => s.paths.get(mb.path).map(|p| p.bounds).unwrap_or(empty_rect()),
                    _ => [0.0, 0.0, mb.size[0], mb.size[1]],
                };
                local = union(local, map_rect(&lift(&mb.transform), r));
            }
            local
        }
        _ => empty_rect(),
    }
}

impl FrameBuilder {
    /// Lays out a text node (cached by its state revision).
    pub(super) fn text_layout(&mut self, s: &Scene, id: u32) -> Option<&TextCache> {
        let node = s.text.get(id as usize)?.as_ref()?;
        let path = (node.path != NONE).then(|| s.paths.get(node.path)).flatten();
        // A path that changed (new version) must re-place the glyphs.
        let rev = node.rev ^ path.map(|p| (p.version as u64) << 40).unwrap_or(0);
        let stale = self.texts.get(&id).is_none_or(|c| c.rev != rev);
        if stale {
            let state = &node.state;
            let (para, layout, shift, placed) = match path {
                Some(pd) => {
                    // Text on a path: one unwrapped, left-aligned line
                    // (newlines as spaces), placed along the path per `align`.
                    let mut para = self.engine.paragraph(state, state.runs.first().map(|r| r.style.size).unwrap_or(16.0), f32::INFINITY);
                    for r in &mut para.runs {
                        r.text = r.text.replace('\n', " ");
                    }
                    para.align = Align::Left;
                    para.max_width = 0.0;
                    para.box_width = 0.0;
                    let layout = self.engine.layout(&para);
                    let mut contours: Vec<Vec<[f32; 2]>> = Vec::new();
                    kurbo::flatten(pd.path.iter(), 0.1, |el| match el {
                        kurbo::PathEl::MoveTo(p) => contours.push(vec![[p.x as f32, p.y as f32]]),
                        kurbo::PathEl::LineTo(p) => {
                            if let Some(c) = contours.last_mut() {
                                c.push([p.x as f32, p.y as f32]);
                            }
                        }
                        kurbo::PathEl::ClosePath => {
                            if let Some(c) = contours.last_mut() && let Some(&first) = c.first() {
                                c.push(first);
                            }
                        }
                        _ => {}
                    });
                    let placed = place_on_path(&layout, &Polyline::new(&contours), state.align);
                    (para, layout, (0.0, 0.0), Some(placed))
                }
                None => {
                    let para = self.engine.resolved_paragraph(state);
                    let layout = self.engine.layout(&para);
                    let shift = block_shift(&layout, state.height, state.vertical_align);
                    (para, layout, shift, None)
                }
            };
            let utf16 = para.text().encode_utf16().collect();
            self.texts.insert(id, TextCache { rev, para, layout, shift, placed, utf16, decorations: node.decorations.clone(), run_paints: node.run_paints.clone() });
        }
        self.texts.get(&id)
    }

    /// Block-local bounds of a text node's line boxes, padded for glyph
    /// overhang (italics, accents above the line box).
    pub(super) fn text_bounds(&mut self, s: &Scene, id: u32) -> Rect {
        let Some(t) = self.text_layout(s, id) else { return empty_rect() };
        let (sx, sy) = t.shift;
        let size = t.para.runs.iter().map(|r| r.style.size).fold(0.0f32, f32::max);
        if let Some(placed) = &t.placed {
            let mut b = empty_rect();
            for g in placed {
                b = union(b, [g.x, g.y, g.x, g.y]);
            }
            return if is_empty(&b) && placed.is_empty() { empty_rect() } else { outset(b, size * 1.2) };
        }
        let reach = s.text.get(id as usize).and_then(|n| n.as_ref()).map(|n| ms_text::letters_reach(&n.letters)).unwrap_or(0.0);
        outset([sx, sy, sx + t.layout.layout_width, sy + t.layout.height], size * (0.3 + reach))
    }

    /// World transform and device bounds of node `id` and its subtree. A
    /// subtree unchanged since its last measure under the same parent
    /// transform keeps what that measure stored.
    pub(super) fn measure(&mut self, s: &Scene, id: u32, parent: &Xf) -> Rect {
        let i = id as usize;
        let r = self.meas[i];
        if self.reuse && r.rev != 0 && s.sub_rev[i] <= r.rev && s.flush_rev <= r.rev && r.parent == *parent {
            self.meas[i].moved = false;
            return self.bounds[i];
        }
        let b = self.measure_node(s, id, parent);
        let fx = !s.effects[i].is_empty()
            || (s.kind[i] == Kind::Group && s.children[i].iter().any(|&c| (c as usize) < s.len() && self.meas[c as usize].fx));
        let moved = r.rev == 0 || r.parent != *parent;
        self.meas[i] = MeasRec { parent: *parent, rev: s.revision, fx, moved };
        b
    }

    fn measure_node(&mut self, s: &Scene, id: u32, parent: &Xf) -> Rect {
        let i = id as usize;
        let m = mul(parent, &s.transform[i]);
        self.world[i] = m;
        self.scales[i] = [max_scale(&m), min_scale(&m)];
        let b = match s.kind[i] {
            Kind::Free => empty_rect(),
            Kind::Group => {
                let mut b = empty_rect();
                for k in 0..s.children[i].len() {
                    let c = s.children[i][k];
                    if (c as usize) < s.len() {
                        b = union(b, self.measure(s, c, &m));
                    }
                }
                let clip = s.clip[i];
                if clip.enabled {
                    b = intersect(b, map_rect(&m, clip.rect));
                }
                match s.filter[i] {
                    Filter::None => {}
                    Filter::Blur { sigma } => b = outset(b, 3.0 * sigma * max_scale(&m)),
                    Filter::DropShadow { dx, dy, sigma, .. } => {
                        let sc = max_scale(&m);
                        let sh = outset(b, 3.0 * sigma * sc);
                        let off = map_rect(&m, [dx, dy, dx, dy]);
                        let org = map_rect(&m, [0.0, 0.0, 0.0, 0.0]);
                        let (ox, oy) = (off[0] - org[0], off[1] - org[1]);
                        b = union(b, [sh[0] + ox, sh[1] + oy, sh[2] + ox, sh[3] + oy]);
                    }
                }
                b
            }
            Kind::Rect | Kind::Ellipse => {
                let [w, h] = s.size[i];
                let mut local = [0.0, 0.0, w, h];
                let st = &s.stroke[i];
                if st.paint != NONE {
                    local = outset(local, st.width * 0.5);
                }
                for sh in &s.shadows[i] {
                    let r = outset([sh.dx, sh.dy, w + sh.dx, h + sh.dy], sh.spread + 3.0 * sh.sigma);
                    local = union(local, r);
                }
                self.leaf_device(i, &m, local)
            }
            Kind::Text => {
                let mut local = self.text_bounds(s, id);
                let st = &s.stroke[i];
                if st.paint != NONE {
                    local = outset(local, st.width * 0.5 * st.miter.max(1.0).min(4.0));
                }
                let body = local;
                for sh in &s.shadows[i] {
                    let r = body;
                    local = union(local, outset([r[0] + sh.dx, r[1] + sh.dy, r[2] + sh.dx, r[3] + sh.dy], sh.spread.max(0.0) + 3.0 * sh.sigma));
                }
                if is_empty(&local) { empty_rect() } else { self.leaf_device(i, &m, local) }
            }
            Kind::Compound => {
                let mut local = empty_rect();
                for mb in &s.members[i] {
                    if !mb.adds_area() {
                        continue;
                    }
                    let r = match mb.kind {
                        3 => s.paths.get(mb.path).map(|p| p.bounds).unwrap_or(empty_rect()),
                        _ => [0.0, 0.0, mb.size[0], mb.size[1]],
                    };
                    local = union(local, map_rect(&lift(&mb.transform), r));
                }
                let st = &s.stroke[i];
                if st.paint != NONE {
                    local = outset(local, st.width * 0.5 * st.miter.max(1.0).min(4.0));
                }
                for sh in &s.shadows[i] {
                    let r = local;
                    local = union(local, outset([r[0] + sh.dx, r[1] + sh.dy, r[2] + sh.dx, r[3] + sh.dy], sh.spread.max(0.0) + 3.0 * sh.sigma));
                }
                if is_empty(&local) { empty_rect() } else { self.leaf_device(i, &m, local) }
            }
            Kind::Ribbon => match &s.ribbon[i] {
                Some(r) if !r.spines.is_empty() => self.leaf_device(i, &m, r.bounds),
                _ => empty_rect(),
            },
            Kind::Path => match s.paths.get(s.path[i]) {
                Some(p) => {
                    let st = &s.stroke[i];
                    let reach =
                        if st.paint != NONE { st.width * 0.5 * st.miter.max(1.0).min(4.0) } else { 0.0 };
                    let mut local = outset(p.bounds, reach);
                    for sh in &s.shadows[i] {
                        let r = p.bounds;
                        local = union(local, outset([r[0] + sh.dx, r[1] + sh.dy, r[2] + sh.dx, r[3] + sh.dy], sh.spread.max(0.0) + 3.0 * sh.sigma));
                    }
                    self.leaf_device(i, &m, local)
                }
                None => empty_rect(),
            },
        };
        let b = if s.effects[i].is_empty() {
            b
        } else {
            let eb = s.effect_box[i];
            let boxed = if eb[2] > 0.0 && eb[3] > 0.0 { map_rect(&m, [eb[0], eb[1], eb[0] + eb[2], eb[1] + eb[3]]) } else { b };
            self.effect_boxes[i] = boxed;
            let reach: f32 = s.effects[i].iter().map(|e| e.reach.max(0.0)).sum();
            if is_empty(&b) { b } else { s.effects[i].iter().fold(outset(b, reach * max_scale(&m)), |b, e| carried(e, b, self.unit)) }
        };
        self.bounds[i] = b;
        b
    }

    /// Device bounds of leaf `i`'s local bounds, recording its scale range.
    fn leaf_device(&mut self, i: usize, m: &Xf, local: Rect) -> Rect {
        if !is_affine(m) {
            self.scales[i] = scale_range(m, local);
        }
        outset(map_rect(m, local), 1.0)
    }
}
