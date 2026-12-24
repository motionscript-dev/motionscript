//! What a scene draws: every material of every draw as an [`Item`], with its uniforms and instances, sorted.

use super::*;

/// The roughness at which a traced reflection has faded out (`trace_reflection`).
const SSR_ROUGHEST: f32 = 0.7;

pub(super) struct Item {
    /// The map and gradient map ((texture id, sampler key), WHITE when absent).
    pub(super) maps: MapKey,
    pub(super) geom: u64,
    pub(super) pipe: PipeKey,
    pub(super) uniform: u32,
    pub(super) first_instance: u32,
    pub(super) instances: u32,
    pub(super) range: (u32, u32),
    pub(super) z: f32,
    pub(super) render_order: f32,
    pub(super) order: u32,
    /// A user shader, by place in the frame's list.
    pub(super) user: Option<usize>,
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
    /// In the depth and normal pass.
    pub(super) prepass: bool,
    /// Something an outline goes around.
    pub(super) solid: bool,
}

pub(super) struct ShadowCaster {
    pub(super) geom: u64,
    pub(super) cull: u8,
    pub(super) cw: bool,
    pub(super) first_instance: u32,
    pub(super) instances: u32,
    pub(super) range: (u32, u32),
    /// A user shader that moves its vertices, and its engine block for the first shadow layer.
    pub(super) user: Option<(usize, u32)>,
    /// A displaced built-in material: its draw uniform and maps.
    pub(super) displaced: Option<(u32, MapKey)>,
    pub(super) shape: VertexShape,
    pub(super) indirect: Option<wgpu::Buffer>,
    pub(super) mesh: Option<usize>,
}

impl Item {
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

/// A user shader a frame uses: its program, what it is given, and where its uniforms lie.
pub(super) struct Pending<'a> {
    pub(super) program: Rc<user_programs::Program3D>,
    pub(super) shader: &'a ShaderUse,
    pub(super) params: u32,
    pub(super) engine: u32,
    /// The draw whose sorted order it reads.
    pub(super) sorted: Option<u32>,
}

/// How far a scene reaches.
pub(super) struct Extent {
    /// Its widest side.
    pub(super) span: Option<f32>,
    pub(super) center: Vec3,
    /// The box everything drawn is inside. `None` where that isn't certain: a size in pixels, a sprite that turns to
    /// the camera, or vertices a shader, a pose or a program places.
    pub(super) inside: Option<(Vec3, Vec3)>,
}

/// One draw's geometry and where its copies stand.
pub(super) struct Placed {
    draw: usize,
    geom: u64,
    instances: Vec<Mat4>,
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
    /// What any item reads of the frame (`programs::USES_*`).
    pub(super) uses: u32,
}

impl Draws<'_> {
    pub(super) fn items(&self) -> impl Iterator<Item = &Item> {
        self.opaque.iter().chain(&self.readers).chain(&self.transparent)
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

    fn has_flag(&self, item: &Item, flag: u32) -> bool {
        self.uniforms[item.uniform as usize].flags[1] & flag != 0
    }

    /// Whether any of the frame's colour is one the tone curve must leave alone; `fog`: the scene has some.
    pub(super) fn marked(&self, fog: bool) -> bool {
        self.items().any(|it| it.marked || (fog && self.has_flag(it, F_FOG)))
    }

    pub(super) fn refracts(&self) -> bool {
        self.readers.iter().any(|it| self.uniforms[it.uniform as usize].layer0[2] > 0.0)
    }
}

impl Renderer3D {
    /// Every draw's geometry, built if it is new, and how far all of it reaches.
    pub(super) fn place(&mut self, scene: &Scene) -> (Vec<Placed>, Extent) {
        let mut placed = Vec::with_capacity(scene.draws.len());
        let mut bounds: Option<(Vec3, Vec3)> = None;
        let mut certain = true;
        for (i, d) in scene.draws.iter().enumerate() {
            let mode = match d.kind {
                DrawKind::Points => Mode::Points,
                DrawKind::Line(0) => Mode::LineStrip,
                DrawKind::Line(1) => Mode::LineSegments,
                DrawKind::Line(_) => Mode::LineLoop,
                DrawKind::Sprite | DrawKind::Particles | DrawKind::Volume => Mode::Tri,
                DrawKind::Mesh => {
                    if d.materials.first().is_some_and(|m| m.wireframe) {
                        Mode::Wire
                    } else {
                        Mode::Tri
                    }
                }
            };
            let geom = self.ensure_geometry(&d.geometry, mode);
            let instances: Vec<Mat4> =
                if d.instances.is_empty() { vec![d.world] } else { d.instances.iter().map(|l| d.world * *l).collect() };
            let reach = d.materials.iter().map(|m| m.surface.as_ref().map_or(0.0, |s| s.reach).max(layers::displacement_reach(m))).fold(0.0, f32::max);
            certain &= matches!(d.kind, DrawKind::Mesh | DrawKind::Line(_)) && d.deform.is_none() && d.indirect.is_none() && self.geoms[&geom].bounds.is_some()
                && d.materials.iter().all(|m| m.surface.is_none() && layers::displacement_reach(m) == 0.0);
            let moved = d.deform.as_ref().and_then(|p| p.bounds);
            if let Some((lo, hi)) = moved.or(self.geoms[&geom].bounds).map(|(lo, hi)| (lo - Vec3::splat(reach), hi + Vec3::splat(reach))) {
                for m in &instances {
                    for c in 0..8 {
                        let p = Vec3::new(
                            if c & 1 == 0 { lo.x } else { hi.x },
                            if c & 2 == 0 { lo.y } else { hi.y },
                            if c & 4 == 0 { lo.z } else { hi.z },
                        );
                        let w = m.transform_point3(p);
                        bounds = Some(match bounds {
                            Some((a, b)) => (a.min(w), b.max(w)),
                            None => (w, w),
                        });
                    }
                }
            }
            placed.push(Placed { draw: i, geom, instances });
        }
        (placed, Extent { span: bounds.map(|(a, b)| (b - a).max_element()), center: bounds.map_or(Vec3::ZERO, |(a, b)| (a + b) * 0.5), inside: bounds.filter(|_| certain) })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn collect<'a>(&mut self, encoder: &mut Recorder, scene: &'a Scene, programs: &Programs3D, placed: &[Placed], eye: &Eye, lighting: &Lighting, background: bool, stats: &mut Stats) -> Draws<'a> {
        let mut instances: Vec<InstanceU> = Vec::new();
        let mut uniforms: Vec<DrawU> = Vec::new();
        let mut opaque: Vec<Item> = Vec::new();
        let mut transparent: Vec<Item> = Vec::new();
        let mut readers: Vec<Item> = Vec::new();
        let mut casters: Vec<ShadowCaster> = Vec::new();
        // User shaders: their uniforms staged first, their groups made once the buffer's size is known.
        let mut staged = UserUniforms::default();
        let mut pending: Vec<Pending> = Vec::new();
        let mut meshes: Vec<GpuMesh> = Vec::new();
        let mut uses = 0u32;

        if background {
            uniforms.push(DrawU {
                color: [0.0; 4],
                emissive: [0.0; 4],
                pbr: [0.0; 4],
                flags: [4, F_TONE_MAPPED | F_OPAQUE, 0, 0],
                spec: [0.0; 4],
                map0: [0.0; 4],
                map1: [0.0; 4],
                layer0: [0.0; 4],
                layer1: [0.0; 4],
                layer2: [0.0; 4],
                maps: [[0.0; 4]; 6],
                layers: LayersU::zeroed(),
            });
            opaque.push(Item {
                maps: NO_MAPS,
                geom: 0,
                pipe: PipeKey {
                    lines: false,
                    cull: 0,
                    cw: false,
                    blend: 0,
                    depth_write: false,
                    depth_test: false,
                    background: true,
                    into: Into::Scene,
                    bias: (0, 0),
                    shape: MESH_SHAPE,
                    reflections: false,
                },
                uniform: 0,
                first_instance: 0,
                instances: 0,
                range: (0, 3),
                z: f32::NEG_INFINITY,
                render_order: f32::NEG_INFINITY,
                order: 0,
                user: None,
                mesh: None,
                indirect: None,
                uses: 0,
                mirror: None,
                mirrored: None,
                stand: None,
                glossy: false,
                marked: false,
                prepass: false,
                solid: false,
            });
        }

        let mut models: HashMap<u32, u32> = HashMap::new();
        for r in placed {
            let d = &scene.draws[r.draw];
            let g = &self.geoms[&r.geom];
            let first = instances.len() as u32;
            // A model's parts are one object: its first part's place in the frame, from 1.
            let object = d.model.map_or(0, |m| *models.entry(m).or_insert(first + 1));
            let colored = !d.instance_colors.is_empty();
            for (k, m) in r.instances.iter().enumerate() {
                let nm = Mat3::from_mat4(*m).inverse().transpose();
                let c = d.instance_colors.get(k).copied().unwrap_or(Vec3::ONE);
                instances.push(InstanceU {
                    model: mat(*m),
                    normal: [v4(nm.x_axis, 0.0), v4(nm.y_axis, 0.0), v4(nm.z_axis, 0.0)],
                    color: v4(c, 1.0),
                });
            }
            let n_inst = r.instances.len() as u32;
            stats.instances += n_inst;
            let center = d.world.transform_point3(g.sphere.0);
            let clip = eye.proj * eye.view * center.extend(1.0);
            // Standard-Z NDC depth (reversed flipped back), the key three sorts by.
            let z = if clip.w != 0.0 { 1.0 - clip.z / clip.w } else { 0.0 };
            let cw = Mat3::from_mat4(d.world).determinant() < 0.0;
            let lines = matches!(d.kind, DrawKind::Line(_)) || d.materials.first().is_some_and(|m| m.wireframe);

            // A mesh a GPU program fills, or copies of one it places.
            let mut shape = MESH_SHAPE;
            let mut mesh = None;
            let mut mesh_count = 0;
            if let GeometryDesc::Gpu { vertices, indices, count } = &d.geometry {
                let Some((m, s, n)) = self.gpu_mesh(programs, *vertices, *indices, d.indirect) else { continue };
                shape = s;
                mesh_count = if *count > 0 { *count } else { n };
                mesh = Some(meshes.len());
                meshes.push(m);
            }
            if let Some(pose) = &d.deform
                && let Some(vertices) = self.deform(encoder, r.geom, d.order, pose)
            {
                let g = &self.geoms[&r.geom];
                mesh_count = g.count;
                mesh = Some(meshes.len());
                meshes.push(GpuMesh { vertices, indices: Some(g.ibuf.clone()), indirect: None, colored: true });
            }
            for m in d.materials.iter().filter(|m| !m.stack.is_empty()) {
                self.stack_atlas(encoder, m);
            }
            let g = &self.geoms[&r.geom];
            let mut copies = n_inst;
            let mut indirect = None;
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
                ([world], Some(b)) if !lines && d.kind == DrawKind::Mesh => Some(Rc::new(Stand::new(*world, b, eye.position()))),
                _ => None,
            };
            for (mi, range) in parts {
                let m = &d.materials[mi];
                if !m.visible || range.1 == 0 {
                    continue;
                }
                let kind = match m.kind {
                    MaterialKind::Standard => 1,
                    MaterialKind::Normal => 2,
                    MaterialKind::Shadow => 3,
                    MaterialKind::Phong => 5,
                    MaterialKind::Toon => 6,
                    MaterialKind::Depth => 7,
                    MaterialKind::User => 1,
                    _ => 0,
                };
                let mut item_uses = 0;
                let mut user = None;
                let mut mirror = None;
                if let Some(surface) = &m.surface {
                    let Some(program) = programs.get(&surface.shader.program) else { continue };
                    let soft = d.particles.as_ref().map_or(0.0, |p| p.soft);
                    item_uses = program.source.uses | if soft > 0.0 { user_programs::USES_DEPTH } else { 0 };
                    uses |= item_uses;
                    if surface.mirror {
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
                        time: surface.shader.time,
                        soft,
                        first_instance: if shape.shared_instance { 0 } else { first },
                        steps: surface.steps,
                        size: [d.size.x, d.size.y, d.size.z, if sorted.is_some() { 1.0 } else { 0.0 }],
                    };
                    let params = staged.push(bytemuck::cast_slice(&surface.shader.params), program.source.params_size.max(16) as u64);
                    let at = staged.push(engine_bytes(&engine), ENGINE_SIZE);
                    // One block per shadow layer follows, with that layer's projection.
                    for svp in &lighting.view_projs {
                        engine.shadow_vp = mat(*svp);
                        staged.push(engine_bytes(&engine), ENGINE_SIZE);
                    }
                    user = Some(pending.len());
                    pending.push(Pending { program: program.clone(), shader: &surface.shader, params, engine: at, sorted });
                }
                // A lit surface that mirrors the scene, in the plane its flat mesh lies in.
                let mut mirror_strength = 0.0;
                if m.surface.is_none() && m.mirror > 0.0 && kind == 1 && !lines && d.kind == DrawKind::Mesh && r.instances.len() == 1 {
                    match flat_plane(r.instances[0], g.bounds, eye.position()) {
                        Some(plane) => {
                            mirror = Some(plane);
                            mirror_strength = m.mirror.min(1.0);
                        }
                        None => self.issues.push("`mirror` needs a flat mesh (a plane, a disc, a thin box): this one reflects the environment".into()),
                    }
                }
                let blend = match (m.blend, m.transparent) {
                    (Blend::None, _) => 0,
                    (Blend::Normal, false) => 0,
                    (Blend::Normal, true) => 1,
                    (Blend::Additive, _) => 2,
                    (Blend::Subtractive, _) => 3,
                    (Blend::Multiply, _) => 4,
                };
                let mut flags = 0;
                if (m.vertex_colors && g.has_color) || user.is_some() {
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
                if m.fog && m.kind != MaterialKind::Normal {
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
                // A map whose texture the host hasn't provided draws untextured
                // (three draws nothing until the image decodes; ours keeps the colour).
                let map = match &m.map {
                    Some(md) if d.kind != DrawKind::Points && self.textures.contains_key(&md.texture) => {
                        flags |= F_MAP;
                        if md.flip_y {
                            flags |= F_MAP_FLIP_Y;
                        }
                        Some((md.texture, sampler_key(md), md.transform))
                    }
                    _ => None,
                };
                if m.size_attenuation {
                    flags |= F_SIZE_ATTENUATION;
                }
                if m.dash.is_some() && lines {
                    flags |= F_DASHED;
                }
                let grad = match &m.gradient_map {
                    Some(gm) if self.textures.contains_key(&gm.texture) => {
                        flags |= F_GRADIENT;
                        if gm.flip_y {
                            flags |= F_GRADIENT_FLIP_Y;
                        }
                        (gm.texture, sampler_key(gm))
                    }
                    _ => WHITE,
                };
                // What reads the scene is drawn after it, and over it.
                let reads = m.transmission > 0.0 || (!m.transparent && item_uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH) != 0);
                let prepass = !reads && !m.transparent && blend == 0 && !lines && m.depth_write && m.depth_test;
                if prepass {
                    flags |= F_INDIRECT;
                }
                if blend > 2 {
                    flags |= F_STRAIGHT;
                }
                let mut keys = NO_MAPS;
                keys[0] = map.map(|(t, k, _)| (t, k)).unwrap_or(WHITE);
                keys[1] = grad;
                // The other maps: what is loaded, as a flag, a uv offset and scale, and a flip.
                let mut others = [[0.0f32; 4]; 6];
                let mut flips = 0u32;
                for (i, o) in m.maps.iter().enumerate() {
                    let Some(o) = o.as_ref().filter(|o| user.is_none() && self.textures.contains_key(&o.texture)) else { continue };
                    flags |= F_NORMAL_MAP << i;
                    flips |= (o.flip_y as u32) << i;
                    others[i] = [o.transform[2], o.transform[5], o.transform[0], o.transform[4]];
                    keys[2 + i] = (o.texture, sampler_key(o));
                }
                let mut ext = self.layers(m, kind == 1 && user.is_none(), user.is_none() && !lines && d.kind == DrawKind::Mesh, &mut keys, &mut flags);
                if kind == 1 && user.is_none() && !lines {
                    let (at, count) = stack::stack_block(&mut self.stacks, &self.textures, m, g.bounds, &mut keys);
                    ext.set_stack(at, count);
                }
                // Maps, layers and noise only make a surface smoother than its own roughness says.
                let varies = m.maps[1].is_some() || !m.stack.is_empty() || ext.varies_roughness();
                // A ray is looked for from the depth and normals pass, which an opaque item without depth isn't in.
                let glossy = kind == 1 && !lines && (prepass || reads || m.transparent) && user.map_or(varies || m.roughness < SSR_ROUGHEST, |u| pending[u].program.uses(user_programs::IS_LIT));
                let dash = m.dash.unwrap_or([0.0; 3]);
                let sides: &[(Side, u32)] = match (m.side, m.transparent && !lines) {
                    (Side::Both, true) => &[(Side::Back, F_DOUBLE_SIDED), (Side::Front, F_DOUBLE_SIDED)],
                    (Side::Both, false) => &[(Side::Both, F_DOUBLE_SIDED)],
                    (Side::Back, _) => &[(Side::Back, F_FLIP_SIDED)],
                    (Side::Front, _) => &[(Side::Front, 0)],
                };
                for (side, side_flag) in sides {
                    let uniform = uniforms.len() as u32;
                    uniforms.push(DrawU {
                        color: v4(m.color, m.opacity),
                        emissive: v4(m.emissive, m.env_intensity),
                        pbr: [m.roughness, m.metalness, m.alpha_test, m.size],
                        flags: [kind, flags | side_flag, flips | object << 8, m.map_scale[2].to_bits()],
                        spec: v4(m.specular, m.shininess),
                        map0: map.map(|(_, _, t)| [t[0], t[1], t[2], m.map_scale[0]]).unwrap_or([1.0, 0.0, 0.0, m.map_scale[0]]),
                        map1: map.map(|(_, _, t)| [t[3], t[4], t[5], m.map_scale[1]]).unwrap_or([0.0, 1.0, 0.0, m.map_scale[1]]),
                        layer0: [m.clearcoat, m.clearcoat_roughness, m.transmission, m.thickness],
                        layer1: [
                            m.ior,
                            if m.attenuation_distance.is_finite() { m.attenuation_distance } else { -1.0 },
                            if mirror_strength > 0.0 { mirror_strength } else { dash[0] },
                            dash[1],
                        ],
                        layer2: v4(m.attenuation_color, dash[2]),
                        maps: others,
                        layers: ext,
                    });
                    let cull = if lines {
                        0
                    } else {
                        match side {
                            Side::Front => 1,
                            Side::Back => 2,
                            Side::Both => 0,
                        }
                    };
                    let item = Item {
                        maps: keys,
                        geom: r.geom,
                        pipe: PipeKey {
                            lines,
                            cull,
                            cw,
                            blend,
                            depth_write: m.depth_write,
                            // A volume ends where the scene does by itself; its far side alone would be hidden whole.
                            depth_test: m.depth_test && d.kind != DrawKind::Volume,
                            background: false,
                            into: Into::Scene,
                            // WebGPU refuses depth bias on line topology.
                            bias: match m.polygon_offset {
                                Some((factor, units)) if !lines => (-(units.round() as i32), (-factor).to_bits()),
                                _ => (0, 0),
                            },
                            shape,
                            reflections: false,
                        },
                        uniform,
                        first_instance: first,
                        instances: copies,
                        range,
                        z,
                        render_order: d.render_order,
                        order: d.order,
                        user,
                        mesh,
                        indirect: indirect.clone(),
                        uses: item_uses,
                        mirror,
                        mirrored: (mirror_strength > 0.0).then_some((uniform, m.mirror_fade)),
                        stand: stand.clone(),
                        glossy,
                        marked: blend < 3 && (!m.tone_mapped || matches!(kind, 2 | 7)),
                        prepass,
                        solid: !lines && matches!(d.kind, DrawKind::Mesh | DrawKind::Sprite),
                    };
                    stats.draws += 1;
                    if !lines {
                        stats.triangles += (range.1 / 3) as u64 * copies as u64;
                    }
                    if reads {
                        readers.push(item)
                    } else if m.transparent {
                        transparent.push(item)
                    } else {
                        opaque.push(item)
                    }
                }
                if d.cast_shadow && !lines && matches!(d.kind, DrawKind::Mesh | DrawKind::Particles) && !lighting.view_projs.is_empty() {
                    // three renders the opposite side into the shadow map.
                    let cull = match m.side {
                        Side::Front => 2,
                        Side::Back => 1,
                        Side::Both => 0,
                    };
                    let moves = user.filter(|u| pending[*u].program.uses(user_programs::HAS_VERTEX) || d.particles.is_some());
                    casters.push(ShadowCaster {
                        geom: r.geom,
                        cull,
                        cw,
                        first_instance: first,
                        instances: copies,
                        range,
                        user: moves.map(|u| (u, pending[u].engine + UNIFORM_STRIDE as u32)),
                        displaced: (ext.displaced() && moves.is_none()).then(|| (uniforms.len() as u32 - 1, keys)),
                        shape,
                        indirect: indirect.clone(),
                        mesh,
                    });
                }
            }
        }
        let cmp = |a: &f32, b: &f32| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal);
        opaque.sort_by(|a, b| cmp(&a.render_order, &b.render_order).then(cmp(&a.z, &b.z)).then(a.order.cmp(&b.order)));
        let back_to_front = |a: &Item, b: &Item| cmp(&a.render_order, &b.render_order).then(cmp(&b.z, &a.z)).then(a.order.cmp(&b.order));
        transparent.sort_by(back_to_front);
        readers.sort_by(back_to_front);
        Draws { instances, uniforms, opaque, readers, transparent, casters, staged, pending, meshes, uses }
    }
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
