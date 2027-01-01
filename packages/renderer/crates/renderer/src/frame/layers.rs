//! Groups that are drawn apart: layers with effects, backdrops and shadows.

use super::*;

/// WebGPU's guaranteed `maxTextureDimension2D`, less the packer's gutters: no
/// layer may outgrow it, or its pass's viewport is invalid and the whole frame's
/// command buffer with it.
pub(super) const MAX_LAYER: f32 = 8192.0 - 8.0;

/// How far a layer may reach past `cull` (for a blur or effect to sample
/// beyond what is seen) and still fit `MAX_LAYER`. Perspective near the
/// eye magnifies a blur without bound; past this it is a flat smear anyway.
pub(super) fn bounded_reach(cull: Rect, reach: f32) -> f32 {
    let side = (cull[2] - cull[0]).max(cull[3] - cull[1]);
    reach.min(((MAX_LAYER - side) * 0.5).max(0.0))
}

/// Everywhere `e` shows what is in the device rect `r`, where it draws its input elsewhere; `unit` is device px per unit of the frame.
pub(super) fn carried(e: &EffectSpec, r: Rect, unit: f32) -> Rect {
    e.way().fold(r, |all, m| union(all, outset(map_rect(&[m[0], m[3], m[1], m[4], m[2] * unit, m[5] * unit, m[6] / unit, m[7] / unit, m[8]], r), 1.0)))
}

/// Device px to node box uv, for `Layer::node_frame`: the inverse of `m` onto
/// the node's own box `eb` (local x, y, w, h), or the device box `dev` itself
/// where `m` is projective or flat and has no single inverse.
pub(super) fn node_frame(m: &[f32], eb: [f32; 4], dev: Rect, sc: f32) -> [f32; 8] {
    let (a, b, c, d, e, f) = (m[0], m[1], m[2], m[3], m[4], m[5]);
    let det = a * d - b * c;
    let s = sc.max(1e-6);
    if is_affine(m) && eb[2] > 0.0 && eb[3] > 0.0 && det.abs() > 1e-12 {
        let (sx, sy) = axis_scales(m, 0.0, 0.0);
        let (w, h) = (eb[2] * det, eb[3] * det);
        return [
            d / w,
            -c / w,
            ((c * f - d * e) / det - eb[0]) / eb[2],
            eb[2] * sx / s,
            -b / h,
            a / h,
            ((b * e - a * f) / det - eb[1]) / eb[3],
            eb[3] * sy / s,
        ];
    }
    let (w, h) = (dev[2] - dev[0], dev[3] - dev[1]);
    if !(w > 0.0 && h > 0.0) {
        return [0.0; 8];
    }
    [1.0 / w, 0.0, -dev[0] / w, w / s, 0.0, 1.0 / h, -dev[1] / h, h / s]
}

/// Whether ribbon `i`'s brush asks for a layer of its own.
pub(super) fn isolated(s: &Scene, i: usize) -> bool {
    let brush = s.ribbon[i].as_ref().and_then(|r| s.paints.paints.get(r.brush as usize));
    brush.is_some_and(|p| p.color[0] as u32 & (BRUSH_ISOLATE | BRUSH_UNION) != 0)
}

pub(super) fn is_backdrop(e: &EffectSpec) -> bool {
    e.flags & 2 != 0
}

/// Whether a leaf draws one primitive, with the renderer's own shader.
pub(super) fn one_prim(s: &Scene, i: usize, paint_images: &[u32]) -> bool {
    let (fill, st) = (s.fill[i], s.stroke[i]);
    let stroked = st.paint != NONE && st.width > 0.0;
    let paint = if stroked { st.paint } else { fill };
    matches!(s.kind[i], Kind::Rect | Kind::Ellipse | Kind::Path | Kind::Compound)
        && s.shadows[i].is_empty()
        && stroked != (fill != NONE)
        && paint_images.get(paint as usize).is_none_or(|&im| im == NONE || im & USER_FILL == 0)
}

/// Whether a leaf's shadows need the blurred-layer path.
pub(super) fn needs_shadow_layer(s: &Scene, i: usize) -> bool {
    match s.kind[i] {
        Kind::Path | Kind::Compound | Kind::Text => true,
        Kind::Ellipse => (s.size[i][0] - s.size[i][1]).abs() > 1e-3,
        _ => false,
    }
}

/// The outline a silhouette covers, for its distance field.
pub(super) enum SilOutline {
    /// A rounded rect (or ellipse) over `rect`, local px.
    Shape { ellipse: bool, rect: Rect, radii: [f32; 4] },
    Path { id: u32, even_odd: bool },
    /// The node's compound members.
    Compound,
}

impl SilOutline {
    fn key(&self, s: &Scene, i: usize) -> u64 {
        match *self {
            SilOutline::Shape { ellipse, rect, radii } => outline_key((0u8, ellipse, rect.map(f32::to_bits), radii.map(f32::to_bits))),
            SilOutline::Path { id, even_odd } => outline_key((1u8, id, s.paths.get(id).map(|p| p.version), even_odd)),
            SilOutline::Compound => outline_key((2u8, i, members_hash(&s.members[i], &s.paths))),
        }
    }

    /// What the field is built from, in local px.
    fn source(&self, s: &Scene, i: usize) -> Option<FieldSource> {
        match *self {
            SilOutline::Shape { ellipse, rect, radii } => Some(FieldSource::Shape { ellipse, rect, radii }),
            SilOutline::Path { id, even_odd } => Some(FieldSource::Path(s.paths.get(id)?.path.clone(), even_odd)),
            SilOutline::Compound => Some(FieldSource::Path(compound_outline(&s.members[i], &s.paths, 0.05), false)),
        }
    }
}

impl FrameBuilder {
    /// Attaches node `i`'s effect chain to layer `l` (device units).
    /// The node's effects that `pick` selects, in order, as layer `l`'s chain.
    pub(super) fn attach_effects(&self, s: &Scene, out: &mut Frame, l: u32, i: usize, m: &Xf, pick: impl Fn(usize, &EffectSpec) -> bool) {
        let n = s.effects[i].iter().enumerate().filter(|(k, e)| pick(*k, e)).count() as u32;
        if n == 0 {
            return;
        }
        let sc = max_scale(m);
        let start = out.effects.len() as u32;
        for (_, e) in s.effects[i].iter().enumerate().filter(|(k, e)| pick(*k, e)) {
            out.effects.push(DevEffect {
                scale: if e.flags & 16 != 0 { self.unit } else { sc },
                time: s.effect_time[i],
                index: e.index,
                flags: e.flags,
                aux: e.aux,
                blur: [e.blur[0] * sc, e.blur[1] * sc, e.blur[2]],
                params: e.params.clone(),
                field: NONE,
                field_origin: [0.0; 2],
            });
        }
        let b = self.effect_boxes[i];
        let layer = &mut out.layers[l as usize];
        layer.effects = (start, n);
        layer.effect_box = [(b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5, b[2] - b[0], b[3] - b[1]];
        layer.node_frame = node_frame(m, s.effect_box[i], b, sc);
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn emit_group(
        &mut self,
        s: &Scene,
        geom: &mut GeomCache,
        out: &mut Frame,
        id: u32,
        ctx: &mut Ctx,
        m: Xf,
        opacity: f32,
    ) {
        let i = id as usize;
        let blend = s.blend[i];
        let filter = s.filter[i];
        let kids = &s.children[i];

        // Opacity folds into the child when exactly one paint would be drawn.
        let foldable = opacity < 1.0
            && s.effects[i].is_empty()
            && kids.len() == 1
            && matches!(filter, Filter::None)
            && blend == BLEND_NORMAL
            && {
                let c = kids[0] as usize;
                c < s.len()
                    && matches!(s.kind[c], Kind::Rect | Kind::Ellipse | Kind::Path | Kind::Compound | Kind::Text)
                    && s.shadows[c].is_empty()
                    && ((s.fill[c] != NONE) as u8 + (s.stroke[c].paint != NONE) as u8) <= 1
            };
        let masked = s.mask[i] != 0 && !kids.is_empty();
        let has_effects = s.effects[i].iter().any(|e| !is_backdrop(e));
        let needs_layer = (opacity < 1.0 && !foldable)
            || blend != BLEND_NORMAL
            || !matches!(filter, Filter::None)
            || masked
            || has_effects;

        let saved_cull = ctx.cull;
        let saved_alpha = ctx.alpha;
        let saved_clip = out.cur_clip;
        let mut layer_idx: Option<(u32, usize)> = None;

        if needs_layer {
            let sc = scale_near(&m, self.bounds[i]);
            let (dev_filter, reach) = match filter {
                Filter::None => (DevFilter::None, 0.0),
                Filter::Blur { sigma } => (DevFilter::Blur { sigma: sigma * sc }, 3.0 * sigma * sc),
                Filter::DropShadow { dx, dy, sigma, color } => {
                    let (jx, jy) = jacobian_near(&m, self.bounds[i]);
                    let off = [jx[0] * dx + jy[0] * dy, jx[1] * dx + jy[1] * dy];
                    let reach = 3.0 * sigma * sc + off[0].abs().max(off[1].abs());
                    (DevFilter::DropShadow { dx: off[0], dy: off[1], sigma: sigma * sc, color }, reach)
                }
            };
            // Content just outside the visible area still bleeds in through a
            // blur, so the layer (and what is drawn into it) reaches past the cull.
            let effect_reach: f32 = s.effects[i].iter().map(|e| e.reach.max(0.0)).sum::<f32>() * sc + self.travel(s, i, ctx.cull);
            let content_cull = outset(ctx.cull, bounded_reach(ctx.cull, reach + effect_reach));
            let r = intersect(self.bounds[i], content_cull);
            if is_empty(&r) {
                return;
            }
            let rect = [r[0].floor() as i32, r[1].floor() as i32, r[2].ceil() as i32, r[3].ceil() as i32];
            layer_idx = Some(out.begin_layer(Layer {
                rect,
                opacity: opacity * ctx.alpha,
                blend,
                filter: dev_filter,
                target: 0,
                parent: 0,
                prefix: 0,
                mask: None,
                clip: 0,
                ..Default::default()
            }));
            if let Some((l, _)) = layer_idx {
                self.attach_effects(s, out, l, i, &m, |_, e| !is_backdrop(e));
            }
            ctx.cull = r;
            ctx.alpha = 1.0;
        } else if foldable {
            ctx.alpha *= opacity;
        }

        // Masks: the first child is the mask, rendered into its own layer of
        // the same rect and multiplied in when the content layer composites.
        // With a filter, the mask applies inside (to the content) and the
        // filter to the masked result, as nested layers would.
        let mut inner_idx: Option<(u32, usize)> = None;
        if masked && let Some((outer, _)) = layer_idx {
            let rect = out.layers[outer as usize].rect;
            let target_layer = if matches!(filter, Filter::None) {
                outer
            } else {
                let li = out.begin_layer(Layer {
                    rect,
                    opacity: 1.0,
                    blend: BLEND_NORMAL,
                    filter: DevFilter::None,
                    target: 0,
                    parent: 0,
                    prefix: 0,
                    mask: None,
                    clip: 0,
                    ..Default::default()
                });
                inner_idx = Some(li);
                li.0
            };
            let (mi, saved) = out.begin_layer(Layer {
                rect,
                opacity: 1.0,
                blend: BLEND_NORMAL,
                filter: DevFilter::None,
                target: 0,
                parent: 0,
                prefix: 0,
                mask: None,
                clip: 0,
                ..Default::default()
            });
            let c = kids[0];
            if (c as usize) < s.len() {
                self.emit(s, geom, out, c, ctx);
            }
            out.end_layer_detached(mi, saved);
            out.layers[target_layer as usize].mask = Some((mi, s.mask[i]));
        }

        let clip = s.clip[i];
        let clip_path = if clip.enabled && clip.path != NONE {
            s.paths.get(clip.path).and_then(|pd| {
                let key = GeomKey {
                    source: GeomSource::Path { id: clip.path, version: pd.version },
                    style: GeomStyle::Fill { even_odd: clip.even_odd },
                    zoom: zoom_bucket(scale_range(&m, clip.rect)[0]),
                };
                geom.get_or_build(key, !pd.has_curves, self.frame_no, |tol, add| {
                    push_segments(&pd.path, tol, false, add);
                    Some(Segments { sub: 0, even_odd: clip.even_odd })
                })
            })
        } else {
            None
        };
        if clip.enabled && (clip.path == NONE || clip_path.is_some()) {
            let aa = 2.0 / scale_range(&m, clip.rect)[1];
            let mut p = Self::base_prim(&m, 1.0);
            match clip_path {
                Some(o) => {
                    p.info = [K_PATH, NONE, 0, 0];
                    path_fields(&mut p, &o);
                    p.radii = [0.0, 0.0, o.y0, o.band_h];
                    p.quad = outset(o.bounds, aa);
                }
                None => {
                    let [x0, y0, x1, y1] = clip.rect;
                    p.info = [K_FILL_RRECT, NONE, 0, 0];
                    p.rect = clip.rect;
                    p.radii = clamp_radii([clip.radius; 4], x1 - x0, y1 - y0);
                    p.quad = outset(clip.rect, aa);
                }
            }
            ctx.cull = intersect(ctx.cull, map_rect(&m, clip.rect));
            if is_empty(&ctx.cull) {
                // Nothing of the group is visible.
                ctx.cull = saved_cull;
                ctx.alpha = saved_alpha;
                out.cur_clip = saved_clip;
                if let Some((idx, saved)) = inner_idx {
                    out.end_layer(idx, saved);
                }
                if let Some((idx, saved)) = layer_idx {
                    out.end_layer(idx, saved);
                }
                return;
            }
            let c = ctx.cull;
            let inst = out.prims.len() as u32;
            mark_projective(&mut p);
            out.prims.push(p);
            out.clips.push(ClipInfo {
                prim: inst,
                parent: out.cur_clip,
                rect: [c[0].floor() as i32, c[1].floor() as i32, c[2].ceil() as i32, c[3].ceil() as i32],
            });
            out.cur_clip = out.clips.len() as u32;
        }

        let first = if masked && layer_idx.is_some() { 1 } else { 0 };
        for k in first..kids.len() {
            let c = kids[k];
            if (c as usize) < s.len() {
                self.emit(s, geom, out, c, ctx);
            }
        }

        out.cur_clip = saved_clip;
        if let Some((idx, saved)) = inner_idx {
            out.end_layer(idx, saved);
        }
        if let Some((idx, saved)) = layer_idx {
            out.end_layer(idx, saved);
        }
        ctx.cull = saved_cull;
        ctx.alpha = saved_alpha;
    }

    /// The node's silhouette (engine `clipSelf`): the fill geometry of a
    /// rect, ellipse, path or compound, or a group's clip. Text and unclipped
    /// groups have none (the engine's text never records an outline). Returns
    /// the clip primitive, its local bounds and the outline it covers.
    fn silhouette(s: &Scene, geom: &mut GeomCache, frame_no: u64, i: usize, m: &Xf, sc: [f32; 2]) -> Option<(Prim, Rect, SilOutline)> {
        let aa = 2.0 / sc[1];
        let zoom = zoom_bucket(sc[0]);
        let mut p = Self::base_prim(m, 1.0);
        let path_prim = |p: &mut Prim, o: &Outline| {
            p.info = [K_PATH, NONE, 0, 0];
            path_fields(p, o);
            p.radii = [0.0, 0.0, o.y0, o.band_h];
            p.quad = outset(o.bounds, aa);
        };
        let rrect_prim = |p: &mut Prim, r: Rect, radii: [f32; 4], ellipse: bool| {
            p.info = [if ellipse { K_FILL_ELLIPSE } else { K_FILL_RRECT }, NONE, 0, 0];
            p.rect = r;
            p.radii = radii;
            p.quad = outset(r, aa);
        };
        match s.kind[i] {
            Kind::Rect | Kind::Ellipse => {
                let [w, h] = s.size[i];
                let ellipse = s.kind[i] == Kind::Ellipse;
                let radii = if ellipse { [0.0; 4] } else { clamp_radii(s.radii[i], w, h) };
                rrect_prim(&mut p, [0.0, 0.0, w, h], radii, ellipse);
                Some((p, [0.0, 0.0, w, h], SilOutline::Shape { ellipse, rect: [0.0, 0.0, w, h], radii }))
            }
            Kind::Path | Kind::Compound => {
                let local = leaf_local_bounds(s, i);
                if is_empty(&local) {
                    return None;
                }
                let source = match s.kind[i] {
                    Kind::Compound => GeomSource::Compound { node: i as u32, hash: members_hash(&s.members[i], &s.paths) },
                    _ => GeomSource::Path { id: s.path[i], version: s.paths.get(s.path[i])?.version },
                };
                let even_odd = s.kind[i] == Kind::Path && s.fill_rule[i] == 1;
                let key = GeomKey { source, style: GeomStyle::Fill { even_odd }, zoom };
                let o = geom.get_or_build(key, leaf_exact(s, i), frame_no, |tol, add| {
                    let outline = match s.kind[i] {
                        Kind::Compound => compound_outline(&s.members[i], &s.paths, tol),
                        _ => s.paths.get(s.path[i])?.path.clone(),
                    };
                    push_segments(&outline, tol, false, add);
                    Some(Segments { sub: 0, even_odd })
                })?;
                path_prim(&mut p, &o);
                let sil = match s.kind[i] {
                    Kind::Compound => SilOutline::Compound,
                    _ => SilOutline::Path { id: s.path[i], even_odd },
                };
                Some((p, local, sil))
            }
            Kind::Group => {
                let clip = s.clip[i];
                if !clip.enabled || is_empty(&clip.rect) {
                    return None;
                }
                if clip.path != NONE {
                    let pd = s.paths.get(clip.path)?;
                    let key = GeomKey {
                        source: GeomSource::Path { id: clip.path, version: pd.version },
                        style: GeomStyle::Fill { even_odd: clip.even_odd },
                        zoom,
                    };
                    let o = geom.get_or_build(key, !pd.has_curves, frame_no, |tol, add| {
                        push_segments(&pd.path, tol, false, add);
                        Some(Segments { sub: 0, even_odd: clip.even_odd })
                    })?;
                    path_prim(&mut p, &o);
                    Some((p, clip.rect, SilOutline::Path { id: clip.path, even_odd: clip.even_odd }))
                } else {
                    let [x0, y0, x1, y1] = clip.rect;
                    let radii = clamp_radii([clip.radius; 4], x1 - x0, y1 - y0);
                    rrect_prim(&mut p, clip.rect, radii, false);
                    Some((p, clip.rect, SilOutline::Shape { ellipse: false, rect: clip.rect, radii }))
                }
            }
            _ => None,
        }
    }

    /// Backdrop effects (engine `applyBackdropEffects`): what lies beneath
    /// the node — re-rendered, not read back — goes through the effects and is
    /// composited back through the node's silhouette, before the node itself
    /// draws. The layer reaches past the silhouette by the effects' reach so
    /// blurs and lenses sample real content. A node without a silhouette
    /// (text, an unclipped group) skips them, as the engine does.
    pub(super) fn emit_backdrop(&mut self, s: &Scene, geom: &mut GeomCache, out: &mut Frame, id: u32, m: &Xf, cull: Rect) {
        let i = id as usize;
        let Some((mut p, local, sil)) = Self::silhouette(s, geom, self.frame_no, i, m, self.scales[i]) else {
            return;
        };
        let dev = outset(map_rect(m, local), 1.0);
        let visible = intersect(dev, cull);
        if is_empty(&visible) {
            return;
        }
        let reach: f32 = s.effects[i].iter().filter(|e| is_backdrop(e)).map(|e| e.reach.max(0.0)).sum::<f32>() * max_scale(m);
        let reach = bounded_reach(cull, reach);
        // Past the frame there is nothing to sample: the layer stops at its
        // edges, where a backdrop blur mirrors instead of fading to it.
        let r = intersect(intersect(outset(dev, reach), outset(cull, reach)), self.screen);
        let saved_clip = out.cur_clip;
        let inst = out.prims.len() as u32;
        mark_projective(&mut p);
        out.prims.push(p);
        out.clips.push(ClipInfo {
            prim: inst,
            parent: out.cur_clip,
            rect: [visible[0].floor() as i32, visible[1].floor() as i32, visible[2].ceil() as i32, visible[3].ceil() as i32],
        });
        let clip = out.clips.len() as u32;
        // The engine composes the filters into one backdrop layer and leaves
        // it open while each shader effect snapshots the surface — which
        // doesn't hold that layer — and paints its lens over it. So with
        // filters present every lens reads the raw backdrop (each its own
        // layer from the same prefix); without, lenses chain in one layer.
        let fx = &s.effects[i];
        let has_filters = fx.iter().any(|e| is_backdrop(e) && e.flags & 4 != 0);
        let mut chains: Vec<Box<dyn Fn(usize, &EffectSpec) -> bool>> = Vec::new();
        if has_filters {
            chains.push(Box::new(|_, e| is_backdrop(e) && e.flags & 4 != 0));
            for k in (0..fx.len()).filter(|&k| is_backdrop(&fx[k]) && fx[k].flags & 4 == 0) {
                chains.push(Box::new(move |j, _| j == k));
            }
        } else {
            chains.push(Box::new(|_, e| is_backdrop(e)));
        }
        let rect = [r[0].floor() as i32, r[1].floor() as i32, r[2].ceil() as i32, r[3].ceil() as i32];
        let mut prefix = None;
        let mut field: Option<u32> = None;
        for pick in chains {
            out.cur_clip = clip;
            let (layer, saved) = out.begin_layer(Layer { rect, opacity: 1.0, blend: BLEND_NORMAL, backdrop: true, ..Default::default() });
            let l = &mut out.layers[layer as usize];
            l.prefix = *prefix.get_or_insert(l.prefix);
            let start = out.effects.len();
            self.attach_effects(s, out, layer, i, m, pick);
            // Effects that shape themselves to the node read its outline as a
            // distance field, built once per outline and linear transform.
            for k in start..out.effects.len() {
                if out.effects[k].flags & 8 == 0 {
                    continue;
                }
                let f = *field.get_or_insert_with(|| {
                    let key = sil.key(s, i);
                    match self.fields.get(key, m, || sil.source(s, i)) {
                        Some(f) => {
                            out.fields.push(f);
                            out.fields.len() as u32 - 1
                        }
                        None => NONE,
                    }
                });
                if f != NONE {
                    let o = out.fields[f as usize].origin;
                    out.effects[k].field = f;
                    out.effects[k].field_origin = [m[4] + o[0], m[5] + o[1]];
                }
            }
            out.cur_rect = visible;
            out.end_layer(layer, saved);
        }
        out.cur_clip = saved_clip;
    }

    /// Drop shadows that the closed-form rrect shadow can't draw (paths,
    /// compounds, non-circular ellipses): the silhouette — dilated by the
    /// spread — goes into a layer whose blurred, tinted, offset copy is
    /// composited before the shape.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn emit_shadow_layers(&mut self, s: &Scene, geom: &mut GeomCache, out: &mut Frame, id: u32, m: &Xf, alpha: f32, cull: Rect) {
        let i = id as usize;
        if s.shadows[i].is_empty() || !needs_shadow_layer(s, i) {
            return;
        }
        let local = if s.kind[i] == Kind::Text { self.text_bounds(s, id) } else { leaf_local_bounds(s, i) };
        if is_empty(&local) {
            return;
        }
        let [sc_max, sc_min] = self.scales[i];
        let aa = 2.0 / sc_min;
        let zoom = zoom_bucket(sc_max);
        // Under perspective, the scale where the shape is seen, not its largest:
        // a corner near the eye would blow the blur up a thousandfold.
        let (jx, jy) = jacobian_near(m, intersect(map_rect(m, local), cull));
        let sc = scale_near(m, intersect(map_rect(m, local), cull));
        for sh in s.shadows[i].clone() {
            let off = [jx[0] * sh.dx + jy[0] * sh.dy, jx[1] * sh.dx + jy[1] * sh.dy];
            let sigma = sh.sigma * sc;
            let spread = sh.spread.max(0.0);
            let shape = outset(map_rect(m, outset(local, spread)), 1.0 + 3.0 * sigma);
            // The part of the shadow that lands inside `cull`, in silhouette space.
            let shifted_cull = [cull[0] - off[0], cull[1] - off[1], cull[2] - off[0], cull[3] - off[1]];
            let r = intersect(shape, outset(shifted_cull, bounded_reach(cull, 3.0 * sigma)));
            if is_empty(&r) {
                continue;
            }
            let rect = [r[0].floor() as i32, r[1].floor() as i32, r[2].ceil() as i32, r[3].ceil() as i32];
            let (li, saved) = out.begin_layer(Layer {
                rect,
                opacity: alpha,
                blend: BLEND_NORMAL,
                filter: DevFilter::Shadow { dx: off[0], dy: off[1], sigma, color: sh.color },
                target: 0,
                parent: 0,
                prefix: 0,
                mask: None,
                clip: 0,
                ..Default::default()
            });
            out.cur_rect = r;
            if s.kind[i] == Kind::Text {
                self.push_glyphs(s, geom, out, id, m, 1.0, NONE, None, aa);
                if spread > 0.0 {
                    let st = Stroke { paint: NONE, width: 2.0 * spread, join: 1, cap: 1, miter: 4.0, dash: NONE };
                    self.push_glyphs(s, geom, out, id, m, 1.0, NONE, Some(st), aa);
                }
            } else if s.kind[i] == Kind::Ellipse {
                let [w, h] = s.size[i];
                let mut p = Self::base_prim(m, 1.0);
                p.info = [K_FILL_ELLIPSE, NONE, 0, 0];
                p.rect = [-spread, -spread, w + spread, h + spread];
                p.quad = outset(p.rect, aa);
                p.color = [0.0, 0.0, 0.0, 1.0];
                Self::push_prim(out, p);
            } else {
                let source = match s.kind[i] {
                    Kind::Compound => GeomSource::Compound { node: id, hash: members_hash(&s.members[i], &s.paths) },
                    _ => match s.paths.get(s.path[i]) {
                        Some(pd) => GeomSource::Path { id: s.path[i], version: pd.version },
                        None => GeomSource::Path { id: NONE, version: 0 },
                    },
                };
                let even_odd = s.kind[i] == Kind::Path && s.fill_rule[i] == 1;
                let silhouette = |tol: f64| match s.kind[i] {
                    Kind::Compound => Some(compound_outline(&s.members[i], &s.paths, tol)),
                    _ => s.paths.get(s.path[i]).map(|p| p.path.clone()),
                };
                let fill_key = GeomKey { source, style: GeomStyle::Fill { even_odd }, zoom };
                let exact = leaf_exact(s, i);
                if let Some(o) = geom.get_or_build(fill_key, exact, self.frame_no, |tol, add| {
                    push_segments(&silhouette(tol)?, tol, false, add);
                    Some(Segments { sub: 0, even_odd })
                }) {
                    Self::push_outline(out, m, 1.0, NONE, o, aa);
                    out.prims.last_mut().unwrap().color = [0.0, 0.0, 0.0, 1.0];
                }
                if spread > 0.0 {
                    let st = Stroke { paint: NONE, width: 2.0 * spread, join: 1, cap: 1, miter: 4.0, dash: NONE };
                    let key = GeomKey { source, style: stroke_style(&st), zoom };
                    if let Some(o) = geom.get_or_build(key, exact && stroke_exact(&st), self.frame_no, |tol, add| {
                        push_stroke(&silhouette(tol)?, &kurbo_stroke(&st, None), tol, add);
                        Some(Segments { sub: 0, even_odd: false })
                    }) {
                        Self::push_outline(out, m, 1.0, NONE, o, aa);
                        out.prims.last_mut().unwrap().color = [0.0, 0.0, 0.0, 1.0];
                    }
                }
            }
            out.end_layer(li, saved);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(nf: &[f32; 8], p: [f32; 2]) -> [f32; 2] {
        [nf[0] * p[0] + nf[1] * p[1] + nf[2], nf[4] * p[0] + nf[5] * p[1] + nf[6]]
    }

    #[test]
    fn node_frame_turns_and_scales_with_the_node() {
        // A 100×50 box centred on the origin, scaled 2× and turned a quarter
        // clockwise, then moved to (300, 200): local +x runs down the screen.
        let m: Xf = [0.0, 2.0, -2.0, 0.0, 300.0, 200.0, 0.0, 0.0, 1.0];
        let eb = [-50.0, -25.0, 100.0, 50.0];
        let nf = node_frame(&m, eb, map_rect(&m, [-50.0, -25.0, 50.0, 25.0]), 2.0);
        let close = |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5;
        // The local top-left (-50, -25) lands at (350, 100) on screen.
        assert!(close(apply(&nf, [350.0, 100.0]), [0.0, 0.0]));
        assert!(close(apply(&nf, [300.0, 200.0]), [0.5, 0.5]));
        // Local top-right (50, -25) is at (350, 300).
        assert!(close(apply(&nf, [350.0, 300.0]), [1.0, 0.0]));
        assert!(close([nf[3], nf[7]], [100.0, 50.0]));
    }

    #[test]
    fn node_frame_falls_back_to_the_device_box_when_projective() {
        let m: Xf = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.001, 0.0, 1.0];
        let nf = node_frame(&m, [0.0, 0.0, 10.0, 10.0], [20.0, 40.0, 120.0, 90.0], 1.0);
        assert_eq!(nf, [0.01, 0.0, -0.2, 100.0, 0.0, 0.02, -0.8, 50.0]);
    }

    #[test]
    fn a_layer_reaches_past_the_cull_only_as_far_as_a_texture_holds() {
        let cull = [0.0, 0.0, 1920.0, 1080.0];
        assert_eq!(bounded_reach(cull, 24.0), 24.0);
        let reach = bounded_reach(cull, 24_000.0);
        assert!(outset(cull, reach)[2] - outset(cull, reach)[0] <= MAX_LAYER);
        assert_eq!(bounded_reach([0.0, 0.0, 9000.0, 10.0], 5.0), 0.0);
    }

    #[test]
    fn a_projective_shadow_measures_where_the_shape_is_seen() {
        // Tipped so that local y near 999 approaches the eye plane (w → 0).
        let m: Xf = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -0.001, 1.0];
        let seen = map_rect(&m, [0.0, 0.0, 100.0, 100.0]);
        let near = scale_near(&m, seen);
        assert!(near > 1.0 && near < 1.3, "scale near the visible part {near}");
        assert_eq!(scale_range(&m, [0.0, 0.0, 100.0, 999.5])[0], 1e3);
        // The affine case is the plain linear part.
        let a: Xf = [2.0, 0.0, 0.0, 3.0, 5.0, 5.0, 0.0, 0.0, 1.0];
        assert_eq!(jacobian_near(&a, [0.0, 0.0, 10.0, 10.0]), ([2.0, 0.0], [0.0, 3.0]));
    }
}
