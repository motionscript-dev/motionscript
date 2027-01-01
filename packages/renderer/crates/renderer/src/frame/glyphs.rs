//! Text as glyph outlines.

use super::*;

impl FrameBuilder {
    /// Every glyph of a text node as an outline quad: filled, or stroked with
    /// `stroke`. Each glyph's outline is cached at its size and weight and
    /// placed by a translation; the paint is evaluated in block-local space
    /// (`radii.xy` = the glyph's offset), so a gradient spans the whole block.
    /// `paint` NONE draws solid black (shadow silhouettes).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn push_glyphs(
        &mut self,
        s: &Scene,
        geom: &mut GeomCache,
        out: &mut Frame,
        id: u32,
        m: &Xf,
        alpha: f32,
        paint: u32,
        stroke: Option<Stroke>,
        aa: f32,
    ) {
        if self.text_layout(s, id).is_none() {
            return;
        }
        let zoom = zoom_bucket(self.scales[id as usize][0]);
        let frame_no = self.frame_no;
        let t = self.texts.remove(&id).unwrap();
        let (sx, sy) = t.shift;
        let weight_of = |run: &ms_text::GlyphRun| {
            run.wght.unwrap_or_else(|| t.para.runs.get(run.run as usize).map(|r| r.style.weight).unwrap_or(400.0))
        };
        // (glyph run, glyph id, glyph → node transform, paint offset, letter pose)
        let mut items: Vec<(usize, u32, Xf, [f32; 2], Option<(ms_text::LetterPose, f32)>)> = Vec::new();
        match &t.placed {
            Some(placed) => {
                // A text on a path draws its letters where the path puts them.
                for g in placed {
                    items.push((g.run as usize, g.id, lift(&g.matrix()), [g.x, g.y], None));
                }
            }
            None => {
                let letters: &[ms_text::LetterPose] = s.text.get(id as usize).and_then(|n| n.as_ref()).map(|n| n.letters.as_slice()).unwrap_or(&[]);
                let posed = ms_text::pose_glyphs(&t.para, &t.layout, letters);
                let mut k = 0;
                for (ri, run) in t.layout.runs.iter().enumerate() {
                    for g in &run.glyphs {
                        let (ox, oy) = (sx + g.x, sy + g.y);
                        let mut gt = [1.0, 0.0, 0.0, 1.0, ox, oy, 0.0, 0.0, 1.0];
                        let mut pose = None;
                        if let Some(Some(p)) = posed.get(k) {
                            // The pose is in paragraph space: shifted into block space, ahead of the glyph's placement.
                            gt = mul(&ms_text::shifted(p.matrix, [sx, sy]), &gt);
                            pose = Some((letters[p.pose as usize], p.size));
                        }
                        items.push((ri, g.id, gt, [ox, oy], pose));
                        k += 1;
                    }
                }
            }
        }
        // Blurred letters, drawn into a blur layer per radius once the rest is down.
        let mut blurred: Vec<(f32, Outline, Xf, f32, u32, [f32; 2])> = Vec::new();
        let device_scale = self.scales[id as usize][0];
        // Each run paints with its own paint when it has one (a Text's styled
        // segments: a fill node carries their fills, a stroke node their strokes).
        let run_paint = |src: usize| match t.run_paints.get(src) {
            Some(&p) if p != NONE => p,
            _ => paint,
        };
        for (ri, glyph, gt, offset, pose) in items {
            let alpha = alpha * pose.map(|(p, _)| p.opacity.clamp(0.0, 1.0)).unwrap_or(1.0);
            if alpha <= 0.0 {
                continue;
            }
            let run = &t.layout.runs[ri];
            let paint = run_paint(run.run as usize);
            let weight = weight_of(run);
            let source = GeomSource::Glyph { font: run.font.0, glyph, size: run.size.to_bits(), weight: weight.to_bits() };
            let style = match &stroke {
                Some(st) => stroke_style(st),
                None => GeomStyle::Fill { even_odd: false },
            };
            let engine = &mut self.engine;
            let built = geom.get_or_build(GeomKey { source, style, zoom }, false, frame_no, |tol, add| {
                let gp = engine.fonts.glyph_path(run.font, glyph, run.size, weight)?;
                if gp.is_empty() {
                    return None;
                }
                let path = build_path(&gp.verbs, &gp.points);
                match &stroke {
                    Some(st) => push_stroke(&path, &kurbo_stroke(st, None), tol, add),
                    None => push_segments(&path, tol, false, add),
                }
                Some(Segments { sub: 0, even_odd: false })
            });
            let Some(o) = built else { continue };
            // Glyphs sit exactly where layout puts them: no pixel snapping,
            // so slowly moving or scaling text glides instead of stepping.
            let gm = mul(m, &gt);
            // A blur's radius in ems; the blur pass takes a sigma of half the radius, as a node's blur does.
            let sigma = pose.map(|(p, size)| p.blur.max(0.0) * size * 0.5 * device_scale).unwrap_or(0.0);
            if sigma >= 0.25 {
                blurred.push(((sigma * 4.0).round() / 4.0, o, gm, alpha, paint, offset));
                continue;
            }
            Self::push_outline(out, &gm, alpha, paint, o, aa);
            let p = out.prims.last_mut().unwrap();
            p.radii[0] = offset[0];
            p.radii[1] = offset[1];
            if paint == NONE {
                p.color = [0.0, 0.0, 0.0, 1.0];
            }
        }
        // Underline / line-through: one rect per glyph run (trailing
        // whitespace excluded, placed by the font's metrics).
        if t.placed.is_none() {
            for run in &t.layout.runs {
                let kind = t.decorations.get(run.run as usize).copied().unwrap_or(0);
                if kind == 0 || run.glyphs.is_empty() {
                    continue;
                }
                let paint = run_paint(run.run as usize);
                let mut count = run.glyphs.len();
                while count > 0 {
                    let c = run.glyphs[count - 1].cluster as usize;
                    let ch = t.utf16.get(c).copied().unwrap_or(0);
                    if char::from_u32(ch as u32).is_some_and(|c| c.is_whitespace()) {
                        count -= 1;
                    } else {
                        break;
                    }
                }
                if count == 0 {
                    continue;
                }
                let style = &t.para.runs[run.run as usize].style;
                let first = run.glyphs[0];
                let last = run.glyphs[count - 1];
                let left = sx + first.x;
                let right = sx + last.x + (last.advance - style.letter_spacing).max(0.0);
                let baseline = sy + first.y;
                let fm = self.engine.fonts.metrics(run.font, weight_of(run));
                let k = run.size / fm.upem.max(1.0);
                let positive = |v: f32| (v > 0.0).then_some(v);
                let (top, bottom) = if kind == 1 {
                    let th = positive(fm.underline_thickness * k).unwrap_or(run.size / 14.0);
                    let top = baseline + positive(fm.underline_position * k).unwrap_or(th);
                    (top, top + th)
                } else {
                    let th = positive(fm.strikeout_thickness * k).unwrap_or(run.size / 14.0);
                    let centre = baseline + if fm.strikeout_position < 0.0 { fm.strikeout_position * k } else { -run.size * 0.26 };
                    (centre - th / 2.0, centre + th / 2.0)
                };
                let mut p = Self::base_prim(m, alpha);
                p.rect = [left, top, right, bottom];
                p.quad = outset(p.rect, aa + stroke.map(|s| s.width).unwrap_or(0.0));
                match &stroke {
                    Some(st) => {
                        p.t[3] = st.width;
                        p.info = [K_STROKE_RRECT, paint, 0, 0];
                    }
                    None => p.info = [K_FILL_RRECT, paint, 0, 0],
                }
                if paint == NONE {
                    p.color = [0.0, 0.0, 0.0, 1.0];
                }
                Self::push_prim(out, p);
            }
        }
        blurred.sort_by(|a, b| a.0.total_cmp(&b.0));
        let saved_rect = out.cur_rect;
        for group in blurred.chunk_by(|a, b| a.0 == b.0) {
            let sigma = group[0].0;
            let r = group.iter().fold(empty_rect(), |r, (_, o, gm, ..)| union(r, map_rect(gm, o.bounds)));
            let r = outset(r, 3.0 * sigma + 2.0);
            let rect = [r[0].floor() as i32, r[1].floor() as i32, r[2].ceil() as i32, r[3].ceil() as i32];
            let (li, saved) = out.begin_layer(Layer { rect, opacity: 1.0, blend: BLEND_NORMAL, filter: DevFilter::Blur { sigma }, ..Default::default() });
            out.cur_rect = r;
            for &(_, o, gm, alpha, paint, offset) in group {
                Self::push_outline(out, &gm, alpha, paint, o, aa);
                let p = out.prims.last_mut().unwrap();
                p.radii[0] = offset[0];
                p.radii[1] = offset[1];
                if paint == NONE {
                    p.color = [0.0, 0.0, 0.0, 1.0];
                }
            }
            out.end_layer(li, saved);
        }
        if !blurred.is_empty() {
            out.cur_rect = saved_rect;
        }
        self.texts.insert(id, t);
    }

    /// A cached outline drawn as one analytic-coverage quad over its bounds.
    /// It batches with the SDF primitives (same pipeline).
    pub(super) fn push_outline(out: &mut Frame, m: &Xf, alpha: f32, paint: u32, o: Outline, aa: f32) {
        let mut p = Self::base_prim(m, alpha);
        p.info = [K_PATH, paint, 0, 0];
        path_fields(&mut p, &o);
        p.radii = [0.0, 0.0, o.y0, o.band_h];
        p.quad = outset(o.bounds, aa);
        Self::push_prim(out, p);
    }
}
