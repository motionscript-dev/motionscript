//! What a scene draws: every material of every draw as an [`Item`], with its uniforms and instances, sorted.

use super::felt::felt_key;
use super::*;
use copies::Field;
use lists::{Box3, Standing, instance};
use std::sync::Arc;

pub(super) struct Item {
    pub(super) maps: MapKey,
    pub(super) geom: u64,
    /// What it is a material of, by place among the placed.
    pub(super) placed: Option<usize>,
    /// How its uvs lie on it, where its material asks.
    pub(super) laid: Option<wgpu::Buffer>,
    /// How curved and thick it is, where light gets into it.
    pub(super) inner: Option<wgpu::Buffer>,
    /// Where it folds, for a material that lies there.
    pub(super) folds: Option<FeltKey>,
    pub(super) pipe: PipeKey,
    pub(super) uniform: u32,
    pub(super) first_instance: u32,
    pub(super) instances: u32,
    pub(super) range: (u32, u32),
    pub(super) z: f32,
    pub(super) render_order: f32,
    pub(super) order: u32,
    /// `Draw::made`, of this material.
    pub(super) made: (u32, u32),
    /// A user shader, by place in the frame's list; `own`: it is what it is made of, and not only how that takes light.
    pub(super) user: Option<usize>,
    pub(super) own: bool,
    /// A light it takes, or where something lies on it, is an author's to say, so what it sends back in the wide view is by that too.
    pub(super) told: bool,
    /// The scattered copies it is drawn for, by place in the frame's list.
    pub(super) field: Option<usize>,
    /// The kept list its copies are in.
    pub(super) list: Option<u32>,
    /// A GPU program's mesh, by place in the frame's list.
    pub(super) mesh: Option<usize>,
    /// Draw arguments from a buffer (particles).
    pub(super) indirect: Option<wgpu::Buffer>,
    /// What the item reads of the frame (`programs::USES_*`).
    pub(super) uses: u32,
    pub(super) mirror: Option<[f32; 4]>,
    /// A standard surface's mirror: its strength's place in the uniforms, and how high its reflections reach.
    pub(super) mirrored: Option<(u32, f32)>,
    /// Where it stands, for a mesh drawn once.
    pub(super) stand: Option<Rc<Stand>>,
    /// Smooth enough for screen-space reflections to show in.
    pub(super) glossy: bool,
    /// Some of its colour is a display colour already, which the tone curve must leave alone.
    pub(super) marked: bool,
    /// Glass whose light is found by rays (`Draws::bend`).
    pub(super) bent: bool,
    /// In the depth and normal pass.
    pub(super) prepass: bool,
    /// `Look::firm`.
    pub(super) firm: bool,
    /// In the wide view: the ground is too.
    pub(super) wide: bool,
    /// There, and something with a far side.
    pub(super) closed: bool,
    /// Leaves no depth, though a lens blur may have to go by it.
    pub(super) through: bool,
    /// Something an outline goes around.
    pub(super) solid: bool,
    /// `mesh` is its own but for what would be thinner than a pixel.
    pub(super) thickened: bool,
    /// `mesh` is its own as a pose or morphs have it.
    pub(super) posed: bool,
    /// It turns to whoever looks.
    pub(super) faces_eye: bool,
    /// Each of its triangles is lit as a facet.
    pub(super) flat: bool,
    /// How far its shader moves a vertex at most, in the mesh's own units; infinite where nothing says.
    pub(super) reach: f32,
    /// A line whose width is in pixels.
    pub(super) line: bool,
}

pub(super) struct ShadowCaster {
    pub(super) geom: u64,
    pub(super) placed: usize,
    pub(super) laid: Option<wgpu::Buffer>,
    pub(super) inner: Option<wgpu::Buffer>,
    pub(super) first_instance: u32,
    pub(super) instances: u32,
    pub(super) range: (u32, u32),
    /// A user shader that moves its vertices, and its engine block for the first shadow layer.
    pub(super) user: Option<(usize, u32)>,
    /// A built-in material whose heights move it, or that is cut out: its draw uniform and maps, and whether it is cut out.
    pub(super) dressed: Option<(u32, MapKey, bool)>,
    pub(super) shape: VertexShape,
    /// How far its shader or its heights move a vertex at most, as an [`Item`]'s.
    pub(super) reach: f32,
    pub(super) field: Option<usize>,
    pub(super) list: Option<u32>,
    pub(super) indirect: Option<wgpu::Buffer>,
    pub(super) mesh: Option<usize>,
    /// Light gets into it: it is on the second of each map's layers, too.
    pub(super) scatters: bool,
    /// Copies that let lamps inside them through: which one, and the lights as bits.
    pub(super) spares: Vec<(u32, u32)>,
}

impl ShadowCaster {
    /// The copies that cast for a light, of those its map sees: all of them where nothing says which.
    pub(super) fn copies(&self, light: usize, seen: Option<&[Run]>) -> Vec<Run> {
        let mut spared = self.spares.iter().filter(|(_, lights)| lights & (1 << light) != 0).map(|s| s.0).peekable();
        let mut out = Vec::new();
        for run in seen.unwrap_or(&[Run { first: 0, count: self.instances }]) {
            let (mut next, end) = (run.first, run.first + run.count);
            while let Some(k) = spared.next_if(|k| *k < end) {
                if k >= next {
                    out.push(Run { first: next, count: k - next });
                    next = k + 1;
                }
            }
            out.push(Run { first: next, count: end - next });
        }
        out.retain(|run| run.count > 0);
        out
    }
}

impl Item {
    /// The user shader it is drawn with in a pass.
    pub(super) fn shader(&self, into: Into) -> Option<usize> {
        self.user.filter(|_| self.own || into.pictures() || matches!(into, Into::Hit | Into::HitThrough | Into::Facing | Into::FacingGlass) || self.told && matches!(into, Into::WideLit | Into::HitMatt))
    }

    /// Depth alone keeps it in front of what it was drawn over, and what covers it in front of it.
    fn held_by_depth(&self) -> bool {
        self.pipe.depth_test && self.pipe.depth_write
    }

    fn blends(&self) -> bool {
        self.pipe.blend != 0
    }
}

/// The opaque items to draw again once the scene is captured, in order.
pub(super) struct Redrawn<'a> {
    pub(super) items: Vec<&'a Item>,
    /// They are all of them, over nothing: one blends, and would add itself twice.
    pub(super) afresh: bool,
}

/// A user shader a frame uses: its program, and what each script in it is given, with where that one's parameters lie.
pub(super) struct Pending<'a> {
    pub(super) program: Rc<user_programs::Program3D>,
    pub(super) uses: Vec<(&'a ShaderUse, u32)>,
    pub(super) engine: u32,
    /// The draw whose sorted order it reads.
    pub(super) sorted: Option<u32>,
}

/// Where parameters lie that many draws share, as those of a scene's lighting are: each is staged once.
#[derive(Default)]
struct SharedParams<'a>(Vec<(&'a ShaderUse, u64, u32)>);

impl<'a> SharedParams<'a> {
    fn push(&mut self, staged: &mut UserUniforms, shader: &'a ShaderUse, size: u64) -> u32 {
        let lately = self.0.len().saturating_sub(8);
        if let Some(same) = self.0[lately..].iter().find(|(s, n, _)| *n == size && s.program == shader.program && s.params == shader.params) {
            return same.2;
        }
        let at = staged.push(bytemuck::cast_slice(&shader.params), size);
        self.0.push((shader, size, at));
        at
    }
}

/// How far a scene reaches.
pub(super) struct Extent {
    /// Its widest side.
    pub(super) span: Option<f32>,
    /// The box everything drawn is inside. `None` where that isn't certain: a size in pixels, a sprite that turns to
    /// the camera, or vertices a shader, a pose or a program places.
    pub(super) inside: Option<(Vec3, Vec3)>,
    /// A mesh may leave the box around it: nothing says how far its shader moves its vertices, or where a program puts them.
    pub(super) loose: bool,
}

/// One draw's geometry and where its copies stand.
pub(super) struct Placed {
    pub(super) draw: usize,
    pub(super) geom: u64,
    laid: Option<u64>,
    folds: Option<FoldsKey>,
    pub(super) instances: Arc<Vec<Mat4>>,
    /// The box one copy is inside, in its own space, and the one all are inside.
    pub(super) own: Option<(Vec3, Vec3)>,
    pub(super) within: Option<(Vec3, Vec3)>,
    /// The box each copy stays in as it stands, for telling which views see it. `None` where that isn't certain, and for scattered
    /// copies, whose sets know.
    pub(super) boxes: Option<Arc<Vec<Box3>>>,
    /// Something is drawn, and nothing says where.
    pub(super) lost: bool,
    /// Per material, and the copies that let lamps inside them through (`ShadowCaster::spares`); see `casters.rs`.
    pub(super) stops: Vec<Stops>,
    /// A picture painted around the scene, whatever its shadow.
    pub(super) sky: bool,
    pub(super) spares: Vec<(u32, u32)>,
    /// How far the nearest lamp it lets through is from it.
    pub(super) lamp_off: f32,
    /// Its material says by itself which lamps are inside it (`let_out`).
    pub(super) inside: bool,
}

pub(super) struct Draws<'a> {
    pub(super) instances: Vec<InstanceU>,
    pub(super) uniforms: Vec<DrawU>,
    /// Front to back.
    pub(super) opaque: Vec<Item>,
    /// Drawn after the opaque scene because they read it: glass, and shaders that ask for its colour or depth.
    pub(super) readers: Vec<Item>,
    /// Back to front.
    pub(super) transparent: Vec<Item>,
    pub(super) casters: Vec<ShadowCaster>,
    pub(super) staged: UserUniforms,
    pub(super) pending: Vec<Pending<'a>>,
    pub(super) meshes: Vec<GpuMesh>,
    pub(super) fields: Vec<Field>,
    /// Which copies each view sees, once `cull` has asked.
    pub(super) culled: Culled,
    /// What any item reads of the frame (`programs::USES_*`).
    pub(super) uses: u32,
}

impl Draws<'_> {
    pub(super) fn items(&self) -> impl Iterator<Item = &Item> {
        self.opaque.iter().chain(&self.readers).chain(&self.transparent)
    }

    /// The runs of a draw's copies that `view` sees. Nothing where all of them are to be drawn.
    pub(super) fn seen(&self, field: Option<usize>, placed: Option<usize>, view: View) -> Option<&[Run]> {
        match field {
            Some(f) => Some(self.fields[f].runs(view)),
            None => self.culled.runs(placed?, view),
        }
    }

    /// The opaque items that leave the picture as it was with each `reflector` drawn again over itself: the reflectors,
    /// and what was drawn after one that depth doesn't keep from being painted over.
    pub(super) fn redrawn(&self, reflector: impl Fn(&Item) -> bool) -> Redrawn<'_> {
        let mut items: Vec<&Item> = Vec::new();
        let mut loose = false;
        for it in &self.opaque {
            // At the same depth the later one is in front.
            let flush = || it.stand.as_ref().is_some_and(|a| items.iter().any(|o| o.stand.as_ref().is_some_and(|b| a.flush(b))));
            // A line runs along the edges of what it outlines, at their depth.
            let again = reflector(it) || (!items.is_empty() && (loose || it.pipe.lines || !it.held_by_depth() || flush()));
            if !again {
                continue;
            }
            if it.blends() {
                return Redrawn { items: self.opaque.iter().collect(), afresh: true };
            }
            // Nothing in the depth buffer says what later covered this one.
            loose |= !it.held_by_depth();
            items.push(it);
        }
        Redrawn { items, afresh: false }
    }

    /// The opaque items whose depth can all come before any of their light, with the picture the same. Something that blends and leaves
    /// a depth keeps what it is over, however near what comes next is, so none after it.
    pub(super) fn firm(&self) -> impl Iterator<Item = &Item> {
        self.opaque.iter().take_while(|it| !(it.blends() && it.pipe.depth_write)).filter(|it| it.firm)
    }

    fn has_flag(&self, item: &Item, flag: u32) -> bool {
        self.uniforms[item.uniform as usize].flags[1] & flag != 0
    }

    /// Whether any of the frame's colour is one the tone curve must leave alone; `fog`: the scene has some.
    pub(super) fn marked(&self, fog: bool) -> bool {
        self.items().any(|it| it.marked || (fog && self.has_flag(it, F_FOG)))
    }

    /// Whether fog takes all of them, and none shows through it or asks what is behind.
    pub(super) fn all_fogged(&self) -> bool {
        self.readers.is_empty() && self.items().all(|it| it.pipe.blend <= 1 && self.has_flag(it, F_FOG))
    }

    /// What of the glass rays can see behind is drawn as what needs no picture of the scene: among all that is seen through, each over
    /// what is farther.
    pub(super) fn bend(&mut self) {
        let (mut bent, readers): (Vec<_>, Vec<_>) = std::mem::take(&mut self.readers).into_iter().partition(Item::bends);
        self.readers = readers;
        if bent.is_empty() {
            return;
        }
        for it in &mut bent {
            it.bent = true;
            self.uniforms[it.uniform as usize].flags[1] |= F_FACING;
        }
        self.transparent.append(&mut bent);
        in_order(&mut self.transparent, true);
    }

    pub(super) fn refracts(&self) -> bool {
        self.readers.iter().map(|it| &self.uniforms[it.uniform as usize]).any(|u| u.layer0[2] > 0.0 || u.feat[0] & G_GLASS != 0)
    }
}

impl Renderer3D {
    /// Whether layers only lie where this mesh doesn't fold.
    fn lies_nowhere(&self, materials: &[Arc<MaterialDesc>], folds: &FoldsKey) -> bool {
        let has = self.folded[folds].has;
        materials.iter().flat_map(|m| &m.layers).all(|l| l.masks().any(|k| stack::channel(k).is_some_and(|c| !has[c])))
    }

    /// Every draw's geometry, built if it is new, and how far all of it reaches.
    pub(super) fn place(&mut self, scene: &Scene, programs: &Programs3D) -> (Vec<Placed>, Extent) {
        let mut placed = Vec::with_capacity(scene.draws.len());
        let mut bounds: Option<(Vec3, Vec3)> = None;
        let mut certain = true;
        let mut loose = false;
        for (i, d) in scene.draws.iter().enumerate() {
            let mode = match d.kind {
                DrawKind::Points => Mode::Points,
                DrawKind::Line if !matches!(d.geometry, GeometryDesc::Line { .. }) => Mode::LineSegments,
                DrawKind::Line | DrawKind::Sprite | DrawKind::Particles | DrawKind::Volume => Mode::Tri,
                DrawKind::Mesh => {
                    if d.materials.first().is_some_and(|m| m.wireframe) {
                        Mode::Wire
                    } else {
                        Mode::Tri
                    }
                }
            };
            // What a program makes can't be measured.
            let measured = mode == Mode::Tri && !matches!(d.geometry, GeometryDesc::Gpu { .. }) && d.materials.iter().any(|m| m.reads_lay());
            let mesh = d.kind == DrawKind::Mesh;
            let folds = (mesh && !matches!(d.geometry, GeometryDesc::Gpu { .. })).then_some((&d.materials[..], d.unit));
            let pushed = mesh && d.pushed();
            let Kept { geom, laid, folds } = self.ensure_geometry(&d.geometry, mode, measured.then_some(d.unit), scene.settings.shadows, mesh && d.materials.iter().any(|m| m.scatters(m.wireframe)), folds, pushed);
            if folds.is_some_and(|f| self.lies_nowhere(&d.materials, &f)) {
                self.issues.push("a layer lies on `edges` or in `creases` of a mesh that has none: it is not seen".into());
            }
            if folds.is_some() {
                self.issues.extend(d.materials.iter().flat_map(|m| &m.layers).filter_map(|l| stack::unfit(l, self.geoms[&geom].bounds, d.unit)));
            }
            if let (Some(flaw), GeometryDesc::Ref(id)) = (laid.and_then(|l| self.laid[&l].flaw.clone()), &d.geometry)
                && d.materials.iter().any(|m| m.in_metres())
            {
                self.shape_errors.push((*id, flaw));
            }
            // An author's is in the mesh's own units, a height in metres.
            let reach = d.materials.iter().map(|m| if m.surface.is_some() { Vec3::splat(m.reach()) } else { m.reach() / d.unit }).fold(Vec3::ZERO, Vec3::max);
            let sure = matches!(d.kind, DrawKind::Mesh | DrawKind::Line) && d.deform.is_none() && d.indirect.is_none() && self.geoms[&geom].bounds.is_some()
                && d.materials.iter().all(|m| m.surface.is_none() && m.reach() == 0.0);
            certain &= sure;
            let moved = d.deform.as_ref().and_then(|p| p.bounds);
            let stated = match &d.geometry {
                GeometryDesc::Gpu { bounds, .. } => *bounds,
                _ => None,
            };
            let own = match &d.copies {
                Some(c) => self.copies_box(c, &d.world),
                None => moved.or(stated).or(self.geoms[&geom].bounds).map(|(lo, hi)| (lo - reach, hi + reach)),
            };
            let stays = |m: &MaterialDesc| m.surface.as_ref().is_none_or(|s| s.reach > 0.0 || programs.get(&s.shader.program).is_some_and(|p| !p.uses(user_programs::HAS_VERTEX)));
            let stays = d.materials.iter().all(|m| stays(m)) && match &d.geometry {
                GeometryDesc::Gpu { .. } => stated.is_some() && d.indirect.is_none(),
                _ => d.deform.is_none() || moved.is_some(),
            };
            loose |= mesh && !stays;
            let boxed = mode == Mode::Tri && mesh && d.copies.is_none() && stays;
            let stands = d.list.and_then(|id| self.standing_list(id, d.world, own, boxed)).unwrap_or_else(|| Standing::new(d.world, &d.instances, own, boxed));
            let Standing { copies: instances, boxes, within, astray, .. } = stands;
            if astray {
                self.issues.push("a mesh has a position, a scale or vertices that aren't finite numbers: it is left out of the shadows".into());
            }
            if let Some((lo, hi)) = within {
                bounds = Some(bounds.map_or((lo, hi), |(a, b)| (a.min(lo), b.max(hi))));
            }
            // Particles stand where a buffer says.
            let lost = d.particles.is_some() || (own.is_none() && matches!(d.geometry, GeometryDesc::Gpu { .. }));
            placed.push(Placed { draw: i, geom, laid, folds, instances, own, within, boxes, lost, stops: Vec::new(), sky: false, spares: Vec::new(), lamp_off: 0.0, inside: false });
        }
        (placed, Extent { span: bounds.map(|(a, b)| (b - a).max_element()), inside: bounds.filter(|_| certain), loose })
    }

    /// The scene's last draw is its ground, which came after all else was placed.
    pub(super) fn place_ground(&mut self, scene: &Scene, placed: &mut Vec<Placed>, extent: &mut Extent) -> shadows::Body {
        let d = scene.draws.last().unwrap();
        let Kept { geom, laid, folds } = self.ensure_geometry(&d.geometry, Mode::Tri, None, false, false, None, false);
        let own = (Vec3::new(-0.5, -0.5, 0.0), Vec3::new(0.5, 0.5, 0.0));
        let (lo, hi) = boxed(own, &d.world);
        extent.inside = extent.inside.map(|(x, y)| (x.min(lo), y.max(hi)));
        placed.push(Placed { draw: scene.draws.len() - 1, geom, laid, folds, instances: Arc::new(vec![d.world]), own: Some(own), within: Some((lo, hi)), boxes: Some(Arc::new(vec![(lo, hi)])), lost: false, stops: Vec::new(), sky: false, spares: Vec::new(), lamp_off: 0.0, inside: false });
        shadows::Body { lo, hi, casts: false, receives: true, spares: 0, solid: false, scatters: false }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn collect<'a>(&mut self, encoder: &mut Recorder, scene: &'a Scene, programs: &Programs3D, placed: &[Placed], eye: &Eye, canvas: Canvas, lighting: &Lighting, lights: &'a Uses, background: bool, stats: &mut Stats) -> Draws<'a> {
        let mut instances: Vec<InstanceU> = Vec::new();
        let mut uniforms: Vec<DrawU> = Vec::new();
        let mut opaque: Vec<Item> = Vec::new();
        let mut transparent: Vec<Item> = Vec::new();
        let mut readers: Vec<Item> = Vec::new();
        let mut casters: Vec<ShadowCaster> = Vec::new();
        // User shaders: their uniforms staged first, their groups made once the buffer's size is known.
        let mut staged = UserUniforms::default();
        let mut shared = SharedParams::default();
        let mut pending: Vec<Pending> = Vec::new();
        let mut meshes: Vec<GpuMesh> = Vec::new();
        let mut fields: Vec<Field> = Vec::new();
        let mut uses = 0u32;
        let mut moving = deform::Moving::default();

        if background {
            uniforms.push(DrawU { flags: [4, F_TONE_MAPPED | F_OPAQUE, 0, 0], ..DrawU::zeroed() });
            opaque.push(Item {
                maps: NO_MAPS,
                geom: 0,
                placed: None,
                laid: None,
                inner: None,
                folds: None,
                pipe: BACKGROUND,
                uniform: 0,
                first_instance: 0,
                instances: 0,
                range: (0, 3),
                z: f32::NEG_INFINITY,
                render_order: f32::NEG_INFINITY,
                order: 0,
                made: (u32::MAX, 0),
                user: None,
                own: false,
                told: false,
                field: None,
                list: None,
                mesh: None,
                indirect: None,
                uses: 0,
                mirror: None,
                mirrored: None,
                stand: None,
                glossy: false,
                marked: false,
                bent: false,
                prepass: false,
                firm: false,
                wide: false,
                closed: false,
                through: false,
                solid: false,
                thickened: false,
                posed: false,
                faces_eye: false,
                flat: false,
                reach: 0.0,
                line: false,
            });
        }

        scene.draws.iter().filter_map(|d| d.list).for_each(|id| self.upload_list(id));
        let mut models: HashMap<u32, u32> = HashMap::default();
        // Each material's number, its layers' after it.
        let mut numbers: (u32, HashMap<u64, u32>) = (1, HashMap::default());
        // Only the wide view asks (`Plan::wide`), and rays.
        let closes = scene.settings.indirect.is_some() || lighting.panels || scene.lights.iter().any(|l| l.kind == LightKind::Area) || scene.settings.mirrored_by_rays().is_some() || user::sends_rays(scene, programs);
        for (at, r) in placed.iter().enumerate() {
            let d = &scene.draws[r.draw];
            if d.unseen && (d.cast_shadow == Casts::No || lighting.layers.is_empty()) {
                continue;
            }
            if closes {
                self.closes(r.geom, &d.geometry);
            }
            let g = &self.geoms[&r.geom];
            let list = d.list.filter(|id| self.lists.contains_key(id));
            let first = if list.is_some() { 0 } else { instances.len() as u32 };
            // A model's parts are one object: its first part's place in the frame, from 1.
            let object = d.model.map_or(if d.copies.is_some() { first + 1 } else { 0 }, |m| *models.entry(m).or_insert(first + 1));
            let colored = !d.instance_colors.is_empty() || d.copies.is_some() || list.is_some_and(|id| self.lists[&id].colored());
            if list.is_none() {
                instances.extend(r.instances.iter().enumerate().map(|(k, m)| instance(k, m, d.instance_colors.get(k).copied().unwrap_or(Vec3::ONE))));
            }
            let n_inst = r.instances.len() as u32;
            stats.instances += n_inst;
            let center = if d.gathered() { r.instances[0] } else { d.world }.transform_point3(r.own.filter(|_| d.copies.is_some()).map_or(g.middle, |(lo, hi)| (lo + hi) * 0.5));
            let clip = eye.proj * eye.view * center.extend(1.0);
            // Standard-Z NDC depth (reversed flipped back), the key three sorts by.
            let z = if clip.w != 0.0 { 1.0 - clip.z / clip.w } else { 0.0 };
            let cw = Mat3::from_mat4(d.world).determinant() < 0.0;
            let band = if let GeometryDesc::Line { line, .. } = &d.geometry && d.kind == DrawKind::Line { Some(line) } else { None };
            let lines = d.kind == DrawKind::Line && band.is_none() || d.materials.first().is_some_and(|m| m.wireframe);

            // A mesh a GPU program fills, or copies of one it places.
            let mut shape = MESH_SHAPE;
            let mut mesh = None;
            let mut mesh_count = 0;
            if let GeometryDesc::Gpu { vertices, indices, count, .. } = &d.geometry {
                let Some((m, s, n)) = self.gpu_mesh(programs, *vertices, *indices, d.indirect) else { continue };
                shape = s;
                mesh_count = if *count > 0 { *count } else { n };
                mesh = Some(meshes.len());
                meshes.push(m);
            }
            if let Some(line) = band {
                let Some(world) = bands::whole(d.world) else { continue };
                instances[first as usize] = instance(0, &world, Vec3::ONE);
                let Some(vertices) = self.band(encoder, r.geom, line, world, eye, canvas, d.order) else { continue };
                let g = &self.geoms[&r.geom];
                mesh_count = g.count;
                mesh = Some(meshes.len());
                meshes.push(GpuMesh { vertices, indices: Some(g.ibuf.clone()), indirect: None, colored: true });
            }
            // Its shadow is as thin as it is: one is kept while the camera moves.
            let mut seen = None;
            if let GeometryDesc::Line { line, .. } = &d.geometry
                && band.is_none()
                && let Some(vertices) = self.no_thinner(encoder, r.geom, line, r.instances[0], eye, canvas, d.order)
            {
                seen = Some(meshes.len());
                meshes.push(GpuMesh { vertices, indices: Some(self.geoms[&r.geom].ibuf.clone()), indirect: None, colored: true });
            }
            let mut laid = r.laid.map(|l| self.laid[&l].buf.clone());
            if let Some(pose) = &d.deform
                && let Some((vertices, moved)) = self.deform(&mut moving, r.geom, laid.as_ref(), d.order, pose)
            {
                let g = &self.geoms[&r.geom];
                mesh_count = g.count;
                mesh = Some(meshes.len());
                laid = moved;
                meshes.push(GpuMesh { vertices, indices: Some(g.ibuf.clone()), indirect: None, colored: true });
            }
            for m in &d.materials {
                self.pack(encoder, m);
                if !m.layers.is_empty() {
                    self.stack_atlas(encoder, m);
                    self.cover(encoder, m);
                }
                if let Some(folds) = r.folds.filter(|_| m.folds(lines)) {
                    self.feel(encoder, felt_key(folds, stack::reaches(m, self.geoms[&r.geom].bounds, d.unit)));
                }
            }
            let g = &self.geoms[&r.geom];
            let mut copies = n_inst;
            let mut indirect = None;
            let mut field = None;
            if let Some(c) = &d.copies {
                shape.copies = true;
                field = Some(fields.len());
                fields.push(Field::new(c, d.world));
            }
            if let Some(p) = &d.particles {
                shape.shared_instance = true;
                copies = p.count;
                if let Some(at) = p.indirect {
                    match self.gpu.buffer(at) {
                        Some(b) => indirect = Some(b.0),
                        None => continue,
                    }
                }
            }

            // (material, index range): in one draw, but for the parts with a material of their own.
            let whole = (0, (0, if mesh.is_some() { mesh_count } else { g.count }));
            let mut parts: Vec<(usize, (u32, u32))> = vec![whole];
            if !d.parts.is_empty() && !lines && !g.groups.is_empty() {
                parts = part_ranges(&g.groups, &d.parts, g.count);
            }

            let stand = match (&r.instances[..], g.bounds) {
                ([world], Some(b)) if !lines && d.kind == DrawKind::Mesh && d.copies.is_none() => Some(Rc::new(Stand::new(*world, b, eye.position()))),
                _ => None,
            };
            for (mi, range) in parts {
                let m = &d.materials[mi];
                if !m.visible || range.1 == 0 {
                    continue;
                }
                let kind = shader_kind(m.kind);
                let mut item_uses = 0;
                let mut user = None;
                let mut mirror = None;
                let Ok(scripts) = Scripts::of(&self.device, m, lines, programs, lights) else { continue };
                if let Some(Scripts { program, uses: given }) = scripts {
                    let surface = m.surface.as_ref();
                    let soft = d.particles.as_ref().filter(|_| surface.is_some()).map_or(0.0, |p| p.soft);
                    item_uses = program.source.uses | if soft > 0.0 { user_programs::USES_DEPTH } else { 0 };
                    uses |= item_uses;
                    if surface.is_some_and(|s| s.mirror) {
                        let normal = d.world.transform_vector3(Vec3::Z).normalize_or_zero();
                        mirror = Some([normal.x, normal.y, normal.z, normal.dot(d.world.w_axis.truncate())]);
                    }
                    let sorted = match &d.particles {
                        Some(p) if p.sort && p.from.is_some() => Some(d.order),
                        _ => None,
                    };
                    let mut engine = EngineU {
                        shadow_vp: mat(Mat4::IDENTITY),
                        model: mat(d.world),
                        inv_model: mat(d.world.inverse()),
                        time: given[0].time,
                        soft,
                        first_instance: if shape.shared_instance || shape.copies { 0 } else { first },
                        steps: surface.map_or(0, |s| s.steps),
                        size: [d.size.x, d.size.y, d.size.z, if sorted.is_some() { 1.0 } else { 0.0 }],
                    };
                    let sizes = std::iter::once(program.source.given()).chain(program.parts.iter().map(|p| p.size));
                    let uses = given.into_iter().zip(sizes).map(|(shader, size)| (shader, shared.push(&mut staged, shader, size))).collect();
                    let at = staged.push(engine_bytes(&engine), ENGINE_SIZE);
                    // One block per shadow layer follows, with that layer's projection.
                    for map in lighting.layers.iter().filter(|_| surface.is_some()) {
                        engine.shadow_vp = mat(map.view_proj);
                        staged.push(engine_bytes(&engine), ENGINE_SIZE);
                    }
                    user = Some(pending.len());
                    pending.push(Pending { program, uses, engine: at, sorted });
                }
                // A lit surface that mirrors the scene, in the plane its flat mesh lies in.
                let mut mirror_strength = 0.0;
                if m.mirror.amount > 0.0 && m.lit(lines) && d.kind == DrawKind::Mesh && r.instances.len() == 1 && d.copies.is_none() {
                    match flat_plane(r.instances[0], g.bounds, eye.position()) {
                        Some(plane) => {
                            mirror = Some(plane);
                            mirror_strength = m.mirror.amount.min(1.0);
                        }
                        None => self.issues.push("`mirror` needs a flat mesh (a plane, a disc, a thin box): this one reflects the environment".into()),
                    }
                }
                let mut flags = 0;
                let own = m.surface.is_some();
                if (m.vertex_colors && g.has_color) || own {
                    flags |= F_VERTEX_COLORS;
                }
                if m.flat && kind != 0 && kind != 3 {
                    flags |= F_FLAT;
                }
                if m.tone_mapped {
                    flags |= F_TONE_MAPPED;
                }
                if d.receive_shadow {
                    flags |= F_RECEIVE_SHADOW;
                }
                if m.kind != MaterialKind::Normal {
                    flags |= F_FOG;
                }
                if colored {
                    flags |= F_INSTANCE_COLOR;
                }
                if !m.transparent && m.blend == Blend::Normal {
                    flags |= F_OPAQUE;
                }
                if d.kind == DrawKind::Sprite {
                    flags |= F_BILLBOARD;
                }
                if d.kind == DrawKind::Points {
                    flags |= F_POINTS;
                }
                if m.size_attenuation {
                    flags |= F_SIZE_ATTENUATION;
                }
                if m.dash.is_some() && lines {
                    flags |= F_DASHED;
                }
                let reads_lay = laid.is_some() && m.reads_lay();
                let reach = match &m.surface {
                    Some(s) if s.reach <= 0.0 && item_uses & user_programs::HAS_VERTEX != 0 => f32::INFINITY,
                    Some(_) => m.reach(),
                    None => (m.reach() / d.unit).max_element(),
                };
                let inner = g.inner.clone().filter(|_| (m.scatters(lines) || m.folds(lines) && g.deform.is_some()) && shape.gpu.is_none());
                let shape = VertexShape { laid: reads_lay, within: inner.is_some(), ..shape };
                let look = Look::new(m, d.kind, lines, shape, item_uses, colored || m.vertex_colors && g.has_color);
                let wide = look.prepass || m.kind == MaterialKind::Shadow && m.metalness > 0.5;
                if wide {
                    flags |= F_INDIRECT;
                }
                let closed = wide && g.closed.unwrap_or(false) && d.kind == DrawKind::Mesh && !lines && m.side != Side::Back;
                if !closed {
                    flags |= F_OPEN;
                }
                if look.blend > 2 {
                    flags |= F_STRAIGHT;
                }
                if look.blend == 2 {
                    flags |= F_LIGHT;
                }
                if look.prepass && look.glossy {
                    flags |= F_FACING;
                }
                if reads_lay && m.in_metres() {
                    flags |= F_METRES;
                }
                let mut dressed = self.dress(m, d.kind, lines);
                if let Some(f) = field {
                    dressed.uniform.copies = fields[f].uniform();
                }
                let (next, of) = &mut numbers;
                dressed.uniform.disp[3] = *of.entry(m.told).or_insert_with(|| std::mem::replace(next, *next + 1 + m.layers.len() as u32)) as f32;
                dressed.uniform.unit = v4(d.unit, if m.flat { 0.0 } else { 1.0 });
                // The whole mesh's box, so that its parts share one picture.
                if let (true, Some((lo, hi))) = (m.place.fill.is_some_and(|f| f.object), g.bounds) {
                    let (lo, hi) = (lo * d.unit, hi * d.unit);
                    dressed.uniform.fill0 = materials::over_box(dressed.uniform.fill0, lo, hi);
                    dressed.uniform.fill1 = materials::over_box(dressed.uniform.fill1, lo, hi);
                }
                if m.lit(lines) {
                    let (at, count) = stack::stack_block(&mut self.stacks, &self.covers, &self.textures, m, g.bounds, d.unit, r.folds.is_some(), &mut dressed.keys);
                    dressed.uniform.feat[2] = at;
                    dressed.uniform.feat[3] = count;
                }
                if m.scatters(lines) {
                    let let_out = r.spares.iter().fold(0, |all, s| all | s.1);
                    let casts = r.stops.get(mi).is_some_and(|s| *s != Stops::Nothing);
                    dressed.uniform.feat[0] |= let_out * G_LETS_OUT | if casts { 0 } else { G_CASTS_NONE };
                    dressed.uniform.through[3] = r.lamp_off;
                }
                dressed.uniform.feat[3] |= lighting.for_others(d.made.0);
                for (side, side_flag) in look.sides {
                    let uniform = uniforms.len() as u32;
                    let mut u = dressed.uniform;
                    u.flags[1] |= flags | side_flag;
                    u.flags[2] |= object << 8;
                    u.ray[0] = uniform;
                    if mirror_strength > 0.0 {
                        u.layer1[2] = mirror_strength;
                    }
                    uniforms.push(u);
                    let item = Item {
                        maps: dressed.keys,
                        geom: r.geom,
                        placed: Some(at),
                        laid: laid.clone().filter(|_| reads_lay),
                        inner: inner.clone(),
                        folds: r.folds.filter(|_| m.folds(lines)).map(|f| felt_key(f, stack::reaches(m, g.bounds, d.unit))),
                        pipe: look.pipe(*side, cw),
                        uniform,
                        first_instance: first,
                        instances: copies,
                        range,
                        z,
                        render_order: d.render_order,
                        order: d.order,
                        made: (d.made.0, d.made.1 + mi as u32),
                        user,
                        own,
                        told: item_uses & (user_programs::SHINES | user_programs::MASKS) != 0,
                        field,
                        list,
                        mesh: seen.or(mesh),
                        indirect: indirect.clone(),
                        uses: item_uses,
                        mirror,
                        mirrored: (mirror_strength > 0.0).then_some((uniform, m.mirror.fade)),
                        stand: stand.clone(),
                        glossy: look.glossy,
                        marked: look.marked,
                        bent: false,
                        prepass: look.prepass,
                        firm: look.firm,
                        wide,
                        closed,
                        // A shadow is on nothing but the page, unless there is a picture behind the scene.
                        through: look.through && !(background && m.kind == MaterialKind::Shadow),
                        flat: flags & F_FLAT != 0,
                        reach,
                        line: band.is_some(),
                        solid: !lines && m.kind != MaterialKind::Shadow && matches!(d.kind, DrawKind::Mesh | DrawKind::Sprite),
                        thickened: seen.is_some() && mesh.is_none(),
                        posed: d.deform.is_some() && mesh.is_some(),
                        faces_eye: d.kind == DrawKind::Sprite,
                    };
                    if d.unseen {
                        continue;
                    }
                    stats.draws += 1;
                    if look.reads {
                        readers.push(item)
                    } else if m.transparent {
                        transparent.push(item)
                    } else {
                        opaque.push(item)
                    }
                }
                let stops = r.stops.get(mi).copied().unwrap_or(Stops::Nothing);
                if !lighting.layers.is_empty() && !lines && band.is_none() && stops != Stops::Nothing {
                    let cut = m.cut_out();
                    let moves = user.filter(|u| own && (pending[*u].program.uses(user_programs::HAS_VERTEX) || d.particles.is_some() || field.is_some()));
                    casters.push(ShadowCaster {
                        geom: r.geom,
                        placed: at,
                        laid: laid.clone().filter(|_| reads_lay),
                        inner,
                        first_instance: first,
                        instances: copies,
                        range,
                        user: moves.map(|u| (u, pending[u].engine + UNIFORM_STRIDE as u32)),
                        reach,
                        dressed: (moves.is_none() && (cut || field.is_some() || d.kind == DrawKind::Mesh && m.moves(lines))).then(|| (uniforms.len() as u32 - 1, dressed.keys, cut)),
                        shape,
                        field,
                        list,
                        indirect: indirect.clone(),
                        mesh,
                        scatters: m.scatters(lines),
                        spares: if stops == Stops::Outside { r.spares.clone() } else { Vec::new() },
                    });
                }
            }
        }
        in_order(&mut opaque, false);
        in_order(&mut transparent, true);
        in_order(&mut readers, true);
        self.moved(encoder, &moving);
        Draws { instances, uniforms, opaque, readers, transparent, casters, staged, pending, meshes, fields, culled: Culled::default(), uses }
    }
}

fn cmp(a: &f32, b: &f32) -> std::cmp::Ordering {
    a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
}

/// Puts `items` in the order they are drawn: as their author says, then the nearest first, or the farthest. An item is large, so each
/// is moved once.
fn in_order(items: &mut Vec<Item>, farthest: bool) {
    let mut keys: Vec<_> = items.iter().enumerate().map(|(at, it)| (it.render_order, if farthest { -it.z } else { it.z }, it.order, at)).collect();
    if keys.is_sorted_by(|a, b| order(a, b).is_le()) {
        return;
    }
    keys.sort_by(order);
    let mut from: Vec<_> = std::mem::take(items).into_iter().map(Some).collect();
    items.extend(keys.iter().filter_map(|k| from[k.3].take()));
}

fn order(a: &(f32, f32, u32, usize), b: &(f32, f32, u32, usize)) -> std::cmp::Ordering {
    cmp(&a.0, &b.0).then(cmp(&a.1, &b.1)).then(a.2.cmp(&b.2))
}

/// Which material draws which run of indices: 0 is the mesh's own, for whatever no part covers too, and 1 on are
/// those of `named`.
fn part_ranges(groups: &[Group], named: &[String], count: u32) -> Vec<(usize, (u32, u32))> {
    // As good as sorted always.
    let mut order: Vec<&Group> = Vec::with_capacity(groups.len());
    for g in groups {
        let at = order.iter().rposition(|o| o.start <= g.start).map_or(0, |i| i + 1);
        order.insert(at, g);
    }
    let mut out: Vec<(usize, (u32, u32))> = Vec::new();
    let mut put = |material: usize, start: u32, n: u32| match out.last_mut() {
        _ if n == 0 => {}
        Some((m, (from, had))) if *m == material && *from + *had == start => *had += n,
        _ => out.push((material, (start, n))),
    };
    let mut done = 0;
    for g in order {
        let (start, end) = (g.start.min(count), g.start.saturating_add(g.count).min(count));
        put(0, done, start.saturating_sub(done));
        put(named.iter().position(|p| *p == g.part).map_or(0, |i| i + 1), start, end - start);
        done = done.max(end);
    }
    put(0, done, count - done);
    out
}

#[test]
fn what_no_part_covers_is_drawn_with_the_meshs_own_material() {
    let of = |groups: &[(u32, u32, &str)]| {
        let groups: Vec<Group> = groups.iter().map(|&(start, count, part)| Group { start, count, part: part.into() }).collect();
        part_ranges(&groups, &["lid".into()], 12)
    };
    assert_eq!(of(&[(0, 6, "lid")]), [(1, (0, 6)), (0, (6, 6))]);
    assert_eq!(of(&[(3, 3, "lid")]), [(0, (0, 3)), (1, (3, 3)), (0, (6, 6))]);
    assert_eq!(of(&[(6, 6, "lid"), (0, 6, "side")]), [(0, (0, 6)), (1, (6, 6))]);
    assert_eq!(of(&[(0, 3, "a"), (3, 9, "b")]), [(0, (0, 12))]);
    assert_eq!(of(&[(0, 90, "lid"), (20, 5, "lid")]), [(1, (0, 12))]);
    assert_eq!(of(&[]), [(0, (0, 12))]);
}

#[test]
fn a_lamp_gets_past_the_copies_that_let_it_out() {
    let caster = |spares: &[(u32, u32)]| ShadowCaster { geom: 0, placed: 0, laid: None, inner: None, first_instance: 0, instances: 9, range: (0, 3), user: None, dressed: None, shape: MESH_SHAPE, reach: 0.0, field: None, list: None, indirect: None, mesh: None, scatters: false, spares: spares.to_vec() };
    let runs = |c: &ShadowCaster, light: usize, seen: Option<&[Run]>| c.copies(light, seen).iter().map(|r| (r.first, r.count)).collect::<Vec<_>>();
    let seen = [Run { first: 0, count: 3 }, Run { first: 5, count: 4 }];
    assert_eq!(runs(&caster(&[]), 0, None), [(0, 9)]);
    assert_eq!(runs(&caster(&[]), 0, Some(&seen)), [(0, 3), (5, 4)]);
    let c = caster(&[(0, 1), (4, 1), (5, 3), (7, 1)]);
    assert_eq!(runs(&c, 0, None), [(1, 3), (6, 1), (8, 1)]);
    assert_eq!(runs(&c, 0, Some(&seen)), [(1, 2), (6, 1), (8, 1)]);
    assert_eq!(runs(&c, 1, Some(&seen)), [(0, 3), (6, 3)]);
    assert_eq!(runs(&c, 2, Some(&seen)), [(0, 3), (5, 4)]);
    assert!(runs(&c, 0, Some(&[])).is_empty());
}
