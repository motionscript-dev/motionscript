//! The passes that draw the scene's own geometry: shadow maps, the mirror, depth and normals, then the scene itself, once
//! where nothing reads it and in two where something does.

use super::compiled::Of;
use super::targets::ShadowMaps;
use super::*;

/// What a frame's geometry passes share.
pub(super) struct Frame<'a> {
    pub(super) draws: &'a Draws<'a>,
    pub(super) users: &'a [Option<UserDraw>],
    /// What of the picture's items is drawn by its clusters.
    pub(super) cuts: clusters::Cuts,
    /// The frame's uniforms with nothing a pass could be drawing into.
    pub(super) standins: wgpu::BindGroup,
    pub(super) shadows: bool,
    pub(super) areas: bool,
    /// Depth comes before light.
    pub(super) first: bool,
}

/// How a pass draws an item, beside what the item says itself.
#[derive(Clone, Copy)]
pub(super) struct How {
    pub(super) into: Into,
    /// Seen in a mirror, where triangles wind the other way.
    pub(super) flip: bool,
}

impl Frame<'_> {
    /// The pipeline `it` is drawn with; `reflections`: it mirrors some of the scene there.
    pub(super) fn key(&self, it: &Item, how: How, reflections: bool) -> PipeKey {
        let key = PipeKey {
            into: how.into,
            cw: it.pipe.cw != how.flip,
            reflections,
            shadows: self.shadows && it.pipe.shadows,
            areas: self.areas && it.pipe.areas,
            cuts: it.pipe.cuts || how.flip,
            ..it.pipe
        };
        match how.into {
            Into::Prepass => key.prepass(),
            Into::Through => key.through(),
            Into::FarSides => key.far_sides(),
            Into::Facing | Into::Hides => key.facing(how.into == Into::Hides),
            Into::FacingGlass | Into::HidesGlass => key.facing_glass(how.into == Into::HidesGlass),
            // What is in a mirror sends no rays.
            Into::Scene | Into::Marked if it.bent && !how.flip => key.laid_over(),
            Into::Stand => key.stand(),
            Into::Wide | Into::WideLit => key.wide(how.into == Into::WideLit),
            _ => key,
        }
    }
}

/// How a pass takes over the scene's targets.
struct Begin<'a> {
    label: &'static str,
    /// Draws onto what the pass before left.
    onto: bool,
    /// What it draws has laid its depth down already.
    deep: bool,
    /// Where the samples are averaged into when it ends.
    resolve: Option<&'a wgpu::TextureView>,
    /// What later passes read.
    store: wgpu::StoreOp,
    store_depth: wgpu::StoreOp,
}

impl Begin<'_> {
    /// Tile `k` of `count`: what the first finds and what the last leaves is the whole pass's.
    fn of(&self, k: usize, count: usize) -> Begin<'_> {
        let last = k + 1 == count;
        let kept = |store| if last { store } else { wgpu::StoreOp::Store };
        Begin { onto: self.onto || k > 0, resolve: self.resolve.filter(|_| last), store: kept(self.store), store_depth: kept(self.store_depth), ..*self }
    }
}

/// `r3d-wide`'s distance where there is nothing (`WIDE_FAR` in mesh/indirect.wgsl).
const WIDE_FAR: f64 = 60000.0;

fn cleared(view: &wgpu::TextureView, clear: wgpu::Color) -> Option<wgpu::RenderPassColorAttachment<'_>> {
    Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(clear), store: wgpu::StoreOp::Store } })
}

impl Renderer3D {
    pub(super) fn draw_shadow_maps(&self, encoder: &mut Recorder, f: &Frame, maps: &[shadows::Layer], lights: usize, stats: &mut Stats) {
        let Some(ShadowMaps { layers, .. }) = &self.shadow_maps else { return };
        // What light gets into comes again by itself, behind all others (`mesh/subsurface.wgsl`). A copy to start the others from would
        // cost more than drawing it twice.
        for (at, (view, reductions)) in layers.iter().enumerate().take(if maps.is_empty() { 0 } else { layers.len() }) {
            let (k, by_itself) = (at % maps.len(), at >= maps.len());
            let map = &maps[k];
            let seen = |c: &draws::ShadowCaster| f.draws.seen(c.field, Some(c.placed), View::Shadow(k));
            let casts = |c: &draws::ShadowCaster| !seen(c).is_some_and(<[Run]>::is_empty);
            // Nothing asks how far it is to a studio's panel, nor a map that no such body reaches.
            if by_itself && (map.light >= lights || !f.draws.casters.iter().any(|c| c.scatters && casts(c))) {
                continue;
            }
            let view = if map.halved { &reductions[0].1 } else { view };
            self.cut_view(encoder, f, View::Shadow(k));
            let mut pass = encoder.render(
                "r3d-shadow",
                &[],
                Some(wgpu::RenderPassDepthStencilAttachment {
                    view,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Store }),
                    stencil_ops: None,
                }),
            );
            for (i, c) in f.draws.casters.iter().enumerate().filter(|(_, c)| (c.scatters || !by_itself) && casts(c)) {
                let cut = f.cuts.of(i as u32, View::Shadow(k));
                let shape = c.shape.by_clusters(cut.is_some());
                let g = &self.geoms[&c.geom];
                let mesh = c.mesh.map(|m| &f.draws.meshes[m]);
                let vbuf = mesh.map_or(&g.vbuf, |m| &m.vertices);
                let inst = if c.shape.shared_instance { c.first_instance as u64 * std::mem::size_of::<InstanceU>() as u64 } else { 0 };
                let copies = c.field.and_then(|i| self.set_of(&f.draws.fields[i])).map(|s| &s.buf);
                match c.user {
                    Some((u, engine)) => {
                        let Some(d) = &f.users[u] else { continue };
                        let Some(pipeline) = self.user_pipe(&d.program, Stage::Shadow(shape)) else { continue };
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(0, &f.standins, &[]);
                        pass.set_bind_group(1, &self.draw_group, &[0]);
                        pass.set_bind_group(2, &self.user_map_group(NO_MAPS, OWN_SLOTS), &[]);
                        pass.set_bind_group(3, &d.group, &[d.params, engine + k as u32 * UNIFORM_STRIDE as u32]);
                        pass.set_vertex_buffer(0, vbuf.slice(..));
                        pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                        pass.set_vertex_buffer(2, copies.unwrap_or_else(|| self.copies_buf(c.list)).slice(inst..));
                        pass.set_vertex_buffer(3, c.laid.as_ref().unwrap_or(&self.shared.no_lay).slice(..));
                        pass.set_vertex_buffer(4, c.inner.as_ref().unwrap_or(&self.shared.solid).slice(..));
                    }
                    None if c.dressed.is_some() => {
                        let (uniform, maps, holes) = c.dressed.unwrap();
                        let Some(pipeline) = self.pipe(Program::DressedShadow(holes, shape)) else { continue };
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(0, &f.standins, &[]);
                        pass.set_bind_group(1, &self.draw_group, &[(uniform as u64 * DRAW_STRIDE) as u32]);
                        pass.set_bind_group(2, &self.map_groups[&maps], &[]);
                        pass.set_bind_group(3, &self.shadow_group, &[(k as u64 * UNIFORM_STRIDE) as u32]);
                        pass.set_vertex_buffer(0, vbuf.slice(..));
                        pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                        pass.set_vertex_buffer(2, copies.unwrap_or_else(|| self.copies_buf(c.list)).slice(inst..));
                        pass.set_vertex_buffer(3, c.laid.as_ref().unwrap_or(&self.shared.no_lay).slice(..));
                        pass.set_vertex_buffer(4, c.inner.as_ref().unwrap_or(&self.shared.solid).slice(..));
                    }
                    None => {
                        let Some(pipeline) = self.pipe(Program::Shadow(shape)) else { continue };
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(0, &self.shadow_group, &[(k as u64 * UNIFORM_STRIDE) as u32]);
                        pass.set_vertex_buffer(0, vbuf.slice(..));
                        pass.set_vertex_buffer(1, self.copies_buf(c.list).slice(inst..));
                    }
                }
                if let Some(cut) = cut {
                    let uniform = c.dressed.map_or(0, |d| (d.0 as u64 * DRAW_STRIDE) as u32);
                    cut.draw_with(&mut pass, &cut.group, if c.user.is_some() || c.dressed.is_some() { std::slice::from_ref(&uniform) } else { &[] });
                    continue;
                }
                let first = if c.shape.shared_instance || c.field.is_some() { 0 } else { c.first_instance };
                draw_geometry(&mut pass, g, mesh, c.range, c.copies(map.light, seen(c)).into_iter().map(|r| Run { first: first + r.first, ..r }), c.indirect.as_ref());
            }
            drop(pass);
            for (i, (from, into)) in reductions.iter().take(if by_itself { 0 } else { map.reductions() }).enumerate() {
                let mut pass = encoder.render(
                    "r3d-reduce",
                    &[],
                    Some(wgpu::RenderPassDepthStencilAttachment {
                        view: into,
                        depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Store }),
                        stencil_ops: None,
                    }),
                );
                pass.set_pipeline(&self.shared.reduce_pipelines[i.min(1)]);
                pass.set_bind_group(0, from, &[]);
                pass.draw(0..3, 0..1);
            }
            stats.shadow_maps += 1;
        }
    }

    /// What the mirror sees, into its layer: everything from the eye's reflection, glass refracting the environment there.
    pub(super) fn draw_mirror(&self, encoder: &mut Recorder, f: &Frame, group: &wgpu::BindGroup, mirror: &Mirror, layer: u32) {
        self.cut_view(encoder, f, View::Mirror);
        let items: Vec<&Item> = f.draws.items().filter(|it| mirror.sees(it)).collect();
        let resolve = Some(&self.layers.as_ref().unwrap().levels[layer as usize][0]);
        let begin = Begin { label: "r3d-mirror", onto: false, deep: false, resolve, store: wgpu::StoreOp::Discard, store_depth: wgpu::StoreOp::Discard };
        self.scene_pass(encoder, f, begin, group, &items, How { into: Into::Scene, flip: true }, |_| mirror.fade > 0.0);
        self.draw_mips(encoder, layer);
    }

    /// The scene in linear light and one pass, into `target`, on nothing.
    pub(super) fn draw_apart(&self, encoder: &mut Recorder, f: &Frame, group: &wgpu::BindGroup, target: &wgpu::TextureView) {
        self.cut_view(encoder, f, View::Picture);
        let begin = Begin { label: "r3d-aside", onto: false, deep: false, resolve: Some(target), store: wgpu::StoreOp::Discard, store_depth: wgpu::StoreOp::Discard };
        self.scene_pass(encoder, f, begin, group, &f.draws.items().collect::<Vec<_>>(), How { into: Into::Scene, flip: false }, |_| false);
    }

    /// The opaque scene's distances, for what reads them while it is lit.
    pub(super) fn draw_prepass(&self, encoder: &mut Recorder, f: &Frame) {
        self.cut_view(encoder, f, View::Picture);
        let t = self.prepass.as_ref().unwrap();
        let far = wgpu::Color { r: FAR as f64, g: 0.0, b: 0.0, a: 1.0 };
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &t.depth,
            depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
            stencil_ops: None,
        };
        let mut pass = encoder.render("r3d-prepass", &[cleared(&t.distance, far)], Some(depth));
        pass.set_bind_group(0, &f.standins, &[]);
        for it in f.draws.opaque.iter().filter(|it| it.prepass) {
            self.draw_item(&mut pass, f, it, How { into: Into::Prepass, flip: false }, false);
        }
    }

    /// The wide view: what is there, and for indirect light how far back it goes, and with a bounce (`indirect`) the light it sends.
    /// For rays (`traced`) no more than the first.
    pub(super) fn draw_wide(&self, encoder: &mut Recorder, f: &Frame, group: &wgpu::BindGroup, indirect: Option<bool>, traced: bool) {
        self.cut_view(encoder, f, View::Wide);
        let lit = indirect == Some(true) && !traced;
        let t = self.wide.as_ref().unwrap();
        let far = wgpu::Color { r: 0.0, g: 0.0, b: WIDE_FAR, a: 0.0 };
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &t.depth,
            depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
            stencil_ops: None,
        };
        let into = [cleared(&t.layers[0], far), cleared(&t.layers[1], wgpu::Color::TRANSPARENT)];
        let mut pass = encoder.render("r3d-wide", &into[..if lit { 2 } else { 1 }], Some(depth));
        pass.set_bind_group(0, group, &[]);
        let how = How { into: if lit { Into::WideLit } else { Into::Wide }, flip: false };
        for it in f.draws.items().filter(|it| it.wide) {
            self.draw_item(&mut pass, f, it, how, false);
        }
        drop(pass);
        if traced {
            return;
        }
        if indirect.is_none() {
            // Nothing hides anything from its surroundings.
            encoder.render("r3d-open", &[cleared(&t.layers[2], wgpu::Color::BLACK)], None);
            return;
        }
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &t.depth,
            depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
            stencil_ops: None,
        };
        let far = wgpu::Color { r: WIDE_FAR, g: 0.0, b: 0.0, a: 1.0 };
        let mut pass = encoder.render("r3d-far-sides", &[cleared(&t.far_sides, far)], Some(depth));
        pass.set_bind_group(0, group, &[]);
        for it in f.draws.items().filter(|it| it.closed) {
            self.draw_item(&mut pass, f, it, How { into: Into::FarSides, flip: false }, false);
        }
    }

    /// The depth of what is seen but left none, onto the finished scene's. `group` has the distances without it.
    pub(super) fn draw_through(&self, encoder: &mut Recorder, f: &Frame, group: &wgpu::BindGroup) {
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &self.target.as_ref().unwrap().depth,
            depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store }),
            stencil_ops: None,
        };
        let mut pass = encoder.render("r3d-through", &[], Some(depth));
        pass.set_bind_group(0, group, &[]);
        for it in f.draws.items().filter(|it| it.through) {
            self.draw_item(&mut pass, f, it, How { into: Into::Through, flip: false }, false);
        }
    }

    /// The scene in linear light. What reads its opaque part (glass, screen-space reflections, a shader's `scene_color`) is
    /// drawn in a second pass on the same targets, after that part is captured into its layer.
    pub(super) fn draw_scene(&self, encoder: &mut Recorder, f: &Frame, plan: &Plan, groups: &SceneGroups) {
        self.cut_view(encoder, f, View::Picture);
        let how = How { into: if plan.marks { Into::Marked } else { Into::Scene }, flip: false };
        let mirrors = |it: &Item| plan.mirror.is_some_and(|m| m.shows_in(it));
        let shows = |it: &Item| mirrors(it) || plan.told_by_rays(it);
        let store_depth = if plan.late_depth { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard };
        let Some(layer) = plan.capture else {
            let deep = self.draw_first(encoder, f, &groups.all, how, shows);
            let begin = Begin { label: "r3d-scene", onto: false, deep, resolve: None, store: wgpu::StoreOp::Store, store_depth };
            return self.scene_pass(encoder, f, begin, &groups.all, &f.draws.items().collect::<Vec<_>>(), how, shows);
        };
        let resolve = Some(&self.layers.as_ref().unwrap().levels[layer as usize][0]);
        let deep = self.draw_first(encoder, f, &groups.before_capture, how, shows);
        let begin = Begin { label: "r3d-scene", onto: false, deep, resolve, store: wgpu::StoreOp::Store, store_depth: wgpu::StoreOp::Store };
        self.scene_pass(encoder, f, begin, &groups.before_capture, &f.draws.opaque.iter().collect::<Vec<_>>(), how, shows);
        self.draw_mips(encoder, layer);
        // A reflector is in the picture it reads, so it is drawn again over itself.
        let traces = |it: &Item| plan.ssr.is_some() && it.glossy && !shows(it);
        let Redrawn { mut items, afresh } = f.draws.redrawn(traces);
        items.extend(f.draws.readers.iter().chain(&f.draws.transparent));
        let begin = Begin { label: "r3d-readers", onto: !afresh, deep: false, resolve: None, store: wgpu::StoreOp::Store, store_depth };
        self.scene_pass(encoder, f, begin, &groups.all, &items, how, |it| shows(it) || traces(it));
    }

    /// The passes of a view that draw `it`, and whether it mirrors some of the scene in each.
    pub(super) fn passes_of(&self, plan: &Plan, it: &Item, view: View) -> Vec<(How, bool)> {
        let how = |into| How { into, flip: view == View::Mirror };
        let passes = match view {
            View::Picture => {
                let mirrored = plan.mirror.is_some_and(|m| m.shows_in(it));
                let into = if plan.marks { Into::Marked } else { Into::Scene };
                let again = plan.capture.is_some() && plan.ssr.is_some() && it.glossy;
                let [off, behind] = plan.reflected.map_or([false; 2], |told| told.faces()).map(|on| on && it.prepass);
                let facing = if it.glossy && !mirrored { Into::Facing } else { Into::Hides };
                vec![
                    (into, mirrored || plan.told_by_rays(it), true),
                    (into, true, again),
                    (Into::Prepass, false, plan.prepass && it.prepass),
                    (Into::Through, false, it.through),
                    (facing, false, off),
                    (Into::HidesGlass, false, behind),
                ]
            }
            View::Wide => {
                let lit = !plan.traced && plan.indirect.as_ref().is_some_and(|i| i.bounce > 0.0);
                vec![(if lit { Into::WideLit } else { Into::Wide }, false, it.wide), (Into::FarSides, false, !plan.traced && plan.indirect.is_some() && it.closed)]
            }
            View::Mirror => vec![(Into::Scene, plan.mirror.is_some_and(|m| m.fade > 0.0), plan.mirror.is_some_and(|m| m.sees(it)))],
            View::Shadow(_) => Vec::new(),
        };
        passes.into_iter().filter(|p| p.2).map(|(into, reflections, _)| (how(into), reflections)).collect()
    }

    /// Whether all that draws `it` by clusters in `passes`, and for what is `told` of it, is compiled, which the host is asked for
    /// where it isn't.
    pub(super) fn clustered_ready(&self, f: &Frame, it: &Item, passes: &[(How, bool)], told: impl Iterator<Item = Told>) -> bool {
        let told = told.map(|asked| match it.user.filter(|_| it.own).and_then(|u| f.users[u].as_ref()) {
            Some(d) => compiled::Program::User(Of(d.program.clone()), Stage::Told(asked, asked.key(it.pipe.clustered(true), false))),
            None => compiled::Program::Told(asked, asked.key(it.pipe.clustered(true), true)),
        });
        self.made_or_wanted(told.chain(passes.iter().map(|(how, reflections)| {
            let key = f.key(it, *how, *reflections).clustered(true);
            match it.shader(how.into).and_then(|u| f.users[u].as_ref()) {
                Some(d) => compiled::Program::User(Of(d.program.clone()), Stage::Draw(key)),
                None => compiled::Program::Draw(key),
            }
        })))
    }

    /// The same of its shadow.
    pub(super) fn clustered_shadow_ready(&self, f: &Frame, c: &draws::ShadowCaster) -> bool {
        let shape = c.shape.by_clusters(true);
        self.made_or_wanted(std::iter::once(match (c.user.and_then(|u| f.users[u.0].as_ref()), c.dressed) {
            (Some(d), _) => compiled::Program::User(Of(d.program.clone()), Stage::Shadow(shape)),
            (None, Some((_, _, holes))) => compiled::Program::DressedShadow(holes, shape),
            (None, None) => compiled::Program::Shadow(shape),
        }))
    }

    fn made_or_wanted(&self, programs: impl Iterator<Item = compiled::Program>) -> bool {
        let mut ready = true;
        for program in programs {
            match self.shared.known(&program) {
                Some(made) => ready &= made.is_ok(),
                None if !self.shared.hosted() => {}
                None => {
                    self.shared.want(program);
                    ready = false;
                }
            }
        }
        ready
    }

    /// The depth of what the scene's first pass covers without holes, so that pass shades only what is in front. Says whether it did.
    /// It draws the same vertices with the same samples, so the picture is the same; no frame waits for its pipelines, and what has
    /// none yet leaves its depth as it is shaded.
    fn draw_first(&self, encoder: &mut Recorder, f: &Frame, group: &wgpu::BindGroup, how: How, reflects: impl Fn(&Item) -> bool) -> bool {
        if !f.first {
            return false;
        }
        let seen = f.draws.firm().filter(|it| !f.draws.seen(it.field, it.placed, View::Picture).is_some_and(<[Run]>::is_empty));
        let ready: Vec<(&Item, wgpu::RenderPipeline)> = seen.filter_map(|it| Some((it, self.first_pipeline(f, it, f.key(it, how, reflects(it)).clustered(f.cuts.of(it.uniform, View::Picture).is_some()))?))).collect();
        if ready.is_empty() {
            return false;
        }
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &self.target.as_ref().unwrap().depth,
            depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }),
            stencil_ops: None,
        };
        let mut pass = encoder.render("r3d-depth-first", &[], Some(depth));
        pass.set_bind_group(0, group, &[]);
        for (it, pipeline) in ready {
            pass.set_pipeline(&pipeline);
            let user = it.user.filter(|u| f.users[*u].as_ref().is_some_and(|d| d.program.uses(user_programs::HAS_VERTEX)));
            self.bind_look(&mut pass, f, it, user, it.pipe.first());
            self.draw_cut(&mut pass, f, it, View::Picture, user);
        }
        true
    }

    /// What lays down the depth of what `key` shades, if it is compiled.
    fn first_pipeline(&self, f: &Frame, it: &Item, key: PipeKey) -> Option<wgpu::RenderPipeline> {
        let first = it.pipe.first().clustered(key.shape.clustered);
        let Some(u) = it.user else { return self.shared.spare(Program::first(None, first)) };
        let program = &f.users[u].as_ref()?.program;
        // A shader the GPU refuses to shade with would leave a hole.
        self.user_pipe(program, Stage::Draw(key))?;
        self.shared.spare(Program::first(Some(&Of(program.clone())), first))
    }

    /// Binds what `it` is made of, for the pipeline of `key` with an author's shader (`user`) or without.
    pub(super) fn bind_look(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, user: Option<usize>, key: PipeKey) {
        match user.and_then(|u| f.users[u].as_ref()) {
            Some(d) => {
                pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                pass.set_bind_group(2, &self.user_map_group(it.maps, key.slots()), &[]);
            }
            None => pass.set_bind_group(2, &self.map_groups[&it.maps], &[]),
        }
    }

    fn scene_pass(&self, encoder: &mut Recorder, f: &Frame, begin: Begin, group: &wgpu::BindGroup, items: &[&Item], how: How, reflects: impl Fn(&Item) -> bool) {
        let tiles = encoder.tiles();
        for (k, tile) in tiles.iter().enumerate() {
            encoder.next();
            self.scene_tile(encoder, f, begin.of(k, tiles.len()), *tile, group, items, how, &reflects);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn scene_tile(&self, encoder: &mut Recorder, f: &Frame, begin: Begin, tile: Option<Tile>, group: &wgpu::BindGroup, items: &[&Item], how: How, reflects: impl Fn(&Item) -> bool) {
        let t = self.target.as_ref().unwrap();
        let load = if begin.onto { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT) };
        let into = |view, resolve_target| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target, ops: wgpu::Operations { load, store: begin.store } });
        let mut color = vec![into(&t.color, begin.resolve)];
        if how.into == Into::Marked {
            color.push(into(t.marks.as_ref().unwrap(), None));
        }
        let depth = wgpu::RenderPassDepthStencilAttachment {
            view: &t.depth,
            depth_ops: Some(wgpu::Operations { load: if begin.onto || begin.deep { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(0.0) }, store: begin.store_depth }),
            stencil_ops: None,
        };
        let mut pass = encoder.render(begin.label, &color, Some(depth));
        if let Some([x, y, w, h]) = tile {
            pass.set_scissor_rect(x, y, w, h);
        }
        pass.set_bind_group(0, group, &[]);
        for it in items {
            if it.bent {
                // Only the nearest of it, over nothing of what lies straight behind.
                for lays in [true, false] {
                    let key = f.key(it, how, false).clears(how.into == Into::Marked, lays);
                    self.draw_with(&mut pass, f, it, key, View::Picture);
                }
            }
            self.draw_item(&mut pass, f, it, how, reflects(it));
        }
    }

    pub(super) fn draw_item(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, how: How, reflections: bool) {
        let view = match how.into {
            Into::Wide | Into::WideLit | Into::FarSides => View::Wide,
            _ if how.flip => View::Mirror,
            _ => View::Picture,
        };
        if f.draws.seen(it.field, it.placed, view).is_some_and(<[Run]>::is_empty) {
            return;
        }
        self.draw_with(pass, f, it, f.key(it, how, reflections), view);
    }

    fn draw_with(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, key: PipeKey, view: View) {
        let key = key.clustered(f.cuts.of(it.uniform, view).is_some());
        let user = it.shader(key.into);
        let pipeline = match user {
            Some(u) => f.users[u].as_ref().and_then(|d| self.user_pipe(&d.program, Stage::Draw(key))),
            None => self.pipe(Program::Draw(key)),
        };
        let Some(pipeline) = pipeline else { return };
        pass.set_pipeline(&pipeline);
        self.bind_look(pass, f, it, user, key);
        self.draw_cut(pass, f, it, view, user);
    }

    /// Draws `it` with the pipeline that is set, one of the shader of `user` if of any, by its clusters where `view` has them.
    fn draw_cut(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, view: View, user: Option<usize>) {
        match f.cuts.of(it.uniform, view) {
            Some(cut) => cut.draw(pass, f, user, it.uniform),
            None => self.draw_mesh(pass, f, it, view),
        }
    }

    /// Draws `it` with the pipeline that is set, as `view` sees it.
    pub(super) fn draw_mesh(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, view: View) {
        self.draw_mesh_by(pass, f, it, view, it.uniform);
    }

    /// The same, with other uniforms than its own.
    pub(super) fn draw_mesh_by(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, view: View, uniform: u32) {
        self.bind_draw(pass, it, uniform);
        if it.pipe.background {
            pass.draw(0..3, 0..1);
            return;
        }
        self.bind_vertices(pass, f, it);
        let g = &self.geoms[&it.geom];
        let mesh = it.mesh.map(|m| &f.draws.meshes[m]);
        let first = if it.pipe.shape.shared_instance || it.field.is_some() { 0 } else { it.first_instance };
        let all = [Run { first: 0, count: it.instances }];
        let seen = f.draws.seen(it.field, it.placed, view).unwrap_or(&all);
        draw_geometry(pass, g, mesh, it.range, seen.iter().map(|r| Run { first: first + r.first, ..*r }), it.indirect.as_ref());
    }

    /// Binds its uniforms, and what is known of its folds.
    pub(super) fn bind_draw(&self, pass: &mut wgpu::RenderPass, it: &Item, uniform: u32) {
        let folds = it.folds.and_then(|k| self.felt[&k].group.as_ref());
        pass.set_bind_group(1, folds.unwrap_or(&self.draw_group), &[(uniform as u64 * DRAW_STRIDE) as u32]);
    }

    /// Binds its vertices and copies.
    pub(super) fn bind_vertices(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item) {
        let g = &self.geoms[&it.geom];
        let mesh = it.mesh.map(|m| &f.draws.meshes[m]);
        pass.set_vertex_buffer(0, mesh.map_or(&g.vbuf, |m| &m.vertices).slice(..));
        pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
        let copies = it.field.and_then(|i| self.set_of(&f.draws.fields[i])).map(|s| &s.buf);
        let shared = it.pipe.shape.shared_instance;
        pass.set_vertex_buffer(2, copies.unwrap_or_else(|| self.copies_buf(it.list)).slice(if shared { it.first_instance as u64 * std::mem::size_of::<InstanceU>() as u64 } else { 0 }..));
        pass.set_vertex_buffer(3, it.laid.as_ref().unwrap_or(&self.shared.no_lay).slice(..));
        pass.set_vertex_buffer(4, it.inner.as_ref().unwrap_or(&self.shared.solid).slice(..));
    }
}
