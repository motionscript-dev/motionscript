//! The words a scene is sent as, read into what it says (`web/src/r3d/encode.ts` writes them).

use super::*;

pub(crate) struct Reader<'a> {
    refs: Vec<u32>,
    w: &'a [u32],
    i: usize,
    /// The materials that differ, and where each stands in the words.
    made: Vec<(&'a [u32], Arc<MaterialDesc>)>,
    /// Where a material was written, in order, and which of `made` it is.
    written: Vec<(usize, u32)>,
}

/// In place of a material: the one written at the word after (v45).
const AGAIN: u32 = 0xffff;
/// Among how many of the last materials one that is written out is looked for.
const LATELY: usize = 16;

impl<'a> Reader<'a> {
    fn new(w: &'a [u32]) -> Reader<'a> {
        Reader { refs: Vec::new(), w, i: 0, made: Vec::new(), written: Vec::new() }
    }

    /// What a draw is made of, which those of one material have together, and which one that is.
    fn material(&mut self) -> Result<(u32, Arc<MaterialDesc>), String> {
        let from = self.i;
        let which = if self.w.get(from) == Some(&AGAIN) {
            self.i += 1;
            let at = self.u()? as usize;
            self.written[self.written.binary_search_by_key(&at, |w| w.0).map_err(|_| "scene stream: no material is there")?].1
        } else {
            let (rest, late) = (&self.w[from.min(self.w.len())..], self.made.len().saturating_sub(LATELY));
            let which = match self.made[late..].iter().rposition(|(words, _)| rest.starts_with(words)) {
                Some(k) => {
                    self.i += self.made[late + k].0.len();
                    late + k
                }
                None => {
                    let m = read_material(self)?;
                    self.made.push((&self.w[from..self.i], Arc::new(m)));
                    self.made.len() - 1
                }
            } as u32;
            self.written.push((from, which));
            which
        };
        Ok((which, self.made[which as usize].1.clone()))
    }

    pub(crate) fn at(&self) -> usize {
        self.i
    }

    /// What was read from there on.
    pub(crate) fn since(&self, at: usize) -> &[u32] {
        &self.w[at..self.i]
    }

    pub(crate) fn u(&mut self) -> Result<u32, String> {
        let v = *self.w.get(self.i).ok_or("scene stream truncated")?;
        self.i += 1;
        Ok(v)
    }
    pub(crate) fn f(&mut self) -> Result<f32, String> {
        Ok(f32::from_bits(self.u()?))
    }
    fn v3(&mut self) -> Result<Vec3, String> {
        Ok(Vec3::new(self.f()?, self.f()?, self.f()?))
    }
    fn v4(&mut self) -> Result<Vec4, String> {
        Ok(Vec4::new(self.f()?, self.f()?, self.f()?, self.f()?))
    }
    fn floats(&mut self, n: usize) -> Result<Vec<f32>, String> {
        let s = self.w.get(self.i..self.i + n).ok_or("scene stream truncated")?;
        self.i += n;
        Ok(bytemuck::cast_slice(s).to_vec())
    }
    fn words(&mut self, n: usize) -> Result<Vec<u32>, String> {
        let s = self.w.get(self.i..self.i + n).ok_or("scene stream truncated")?;
        self.i += n;
        Ok(s.to_vec())
    }
    /// A colour slot: flag, then gamma-encoded RGBA.
    pub(crate) fn color(&mut self) -> Result<Option<Vec4>, String> {
        let has = self.u()? != 0;
        let c = self.v4()?;
        Ok(has.then_some(c))
    }
    fn resource(&mut self) -> Result<Option<ResourceRef>, String> {
        let (program, resource) = (self.u()?, self.u()?);
        Ok((program != NONE).then_some(ResourceRef { program, resource }))
    }
    pub(crate) fn list<T>(&mut self, mut read: impl FnMut(&mut Self) -> Result<T, String>) -> Result<Vec<T>, String> {
        let n = self.u()? as usize;
        // Every entry is at least a word, so a count past the stream is a broken one, not an allocation.
        if n > self.w.len() - self.i.min(self.w.len()) {
            return Err("scene stream truncated".into());
        }
        (0..n).map(|_| read(self)).collect()
    }
    fn text(&mut self) -> Result<String, String> {
        let n = self.u()? as usize;
        let words = self.words(n.div_ceil(4))?;
        let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).take(n).collect();
        String::from_utf8(bytes).map_err(|_| "scene stream: a name is no text".into())
    }
    fn n<const N: usize>(&mut self) -> Result<[f64; N], String> {
        let mut out = [0.0; N];
        for v in &mut out {
            *v = self.f()? as f64;
        }
        Ok(out)
    }
    fn counts<const N: usize>(&mut self) -> Result<[u32; N], String> {
        let mut out = [0; N];
        for v in &mut out {
            *v = self.u()?;
        }
        Ok(out)
    }
    fn flag(&mut self) -> Result<bool, String> {
        Ok(self.u()? != 0)
    }
    fn turn(&mut self) -> Result<Turn, String> {
        let [start, sweep] = self.n()?;
        Ok(Turn { start, sweep })
    }
    fn affine(&mut self) -> Result<Affine, String> {
        let columns = [self.n()?, self.n()?, self.n()?, self.n()?];
        Ok(Affine::columns(columns[0], columns[1], columns[2], columns[3]))
    }
}

pub(crate) fn or(v: f32, d: f32) -> f32 {
    if v.is_nan() { d } else { v }
}

/// A `Transform3D` as recorded; applied by [`Transform::local`].
#[derive(Clone, Debug, Default)]
pub(super) struct Transform {
    position: Option<Vec3>,
    rotation: Option<(Vec3, u32)>,
    quaternion: Option<Quat>,
    scale: Option<Vec3>,
    look_at: Option<Vec3>,
    hidden: bool,
    /// (casts, receives); `None` means unset (casts and receives).
    shadow: Option<(bool, bool)>,
    render_order: Option<f32>,
    /// Where it was a frame ago, unless it stayed, and a motion blur of its own.
    was: Option<Box<Transform>>,
    blur: Option<MotionBlur>,
}

impl Transform {
    fn read(r: &mut Reader) -> Result<Transform, String> {
        let flags = r.u()?;
        let mut t = Transform::default();
        if flags & 1 != 0 {
            t.position = Some(r.v3()?);
        }
        if flags & 2 != 0 {
            let v = r.v3()?;
            t.rotation = Some((v, r.u()?));
        }
        if flags & 4 != 0 {
            let q = r.v4()?;
            t.quaternion = Some(Quat::from_xyzw(q.x, q.y, q.z, q.w));
        }
        if flags & 8 != 0 {
            t.scale = Some(r.v3()?);
        }
        if flags & 16 != 0 {
            t.look_at = Some(r.v3()?);
        }
        t.hidden = flags & 32 != 0;
        if flags & 64 != 0 {
            t.shadow = Some(match r.u()? {
                0 => (false, false),
                2 => (true, false),
                3 => (false, true),
                _ => (true, true),
            });
        }
        if flags & 128 != 0 {
            t.render_order = Some(r.f()?);
        }
        if flags & 256 != 0 {
            t.was = Some(Box::new(Transform::read(r)?));
        }
        if flags & 512 != 0 {
            t.blur = Some(read_blur(r)?);
        }
        Ok(t)
    }

    fn shadows(&self) -> (Casts, bool) {
        self.shadow.map_or((Casts::Default, true), |(casts, receives)| (if casts { Casts::Asked } else { Casts::No }, receives))
    }

    /// three's `applyTransform` then `updateMatrix`: `lookAt` wins over
    /// `quaternion`, which wins over `rotation`. `aims_neg_z` is true for
    /// cameras and lights, which three aims down -Z.
    fn local(&self, parent: &Mat4, aims_neg_z: bool) -> Mat4 {
        let pos = self.position.unwrap_or(Vec3::ZERO);
        let scale = self.scale.unwrap_or(Vec3::ONE);
        let rot = if let Some(at) = self.look_at {
            let world_pos = parent.transform_point3(pos);
            let q = if aims_neg_z {
                look_rotation(world_pos, at, Vec3::Y)
            } else {
                look_rotation(at, world_pos, Vec3::Y)
            };
            rotation_of(parent).inverse() * q
        } else if let Some(q) = self.quaternion {
            q
        } else if let Some((r, order)) = self.rotation {
            turned(r, order)
        } else {
            Quat::IDENTITY
        };
        Mat4::from_scale_rotation_translation(scale, rot, pos)
    }
}

pub(super) fn read_outline(r: &mut Reader) -> Result<Outline, String> {
    Ok(match r.u()? {
        0 => {
            let [smooth, segments] = r.counts()?;
            Outline::Points { points: r.list(|r| r.n())?, smooth: smooth != 0, segments }
        }
        1 => Outline::Circle { radius: r.n()?, segments: r.u()? },
        _ => {
            let [w, h, corner_radius] = r.n()?;
            Outline::Rect { size: [w, h], corner_radius, segments: r.u()? }
        }
    })
}

/// All filled in: what a shape has unset is the encoder's to say.
pub(super) fn read_shape(r: &mut Reader, kind: u32) -> Result<Shape, String> {
    Ok(match kind {
        0 => {
            let [w, h, d, corner_radius] = r.n()?;
            Shape::Box { size: [w, h, d], corner_radius, segments: r.counts()? }
        }
        1 => Shape::Sphere { radius: r.n()?, segments: r.counts()?, turn: r.turn()?, latitude: r.turn()?, capped: r.flag()? },
        2 => Shape::Plane { size: r.n()?, segments: r.counts()? },
        3 => {
            let [top, bottom, height] = r.n()?;
            Shape::Cylinder { top, bottom, height, segments: r.counts()?, turn: r.turn()?, capped: r.flag()? }
        }
        5 => {
            let [radius, thickness] = r.n()?;
            Shape::Torus { radius, thickness, segments: r.counts()?, turn: r.turn()?, capped: r.flag()? }
        }
        6 => {
            let [radius, thickness] = r.n()?;
            Shape::TorusKnot { radius, thickness, segments: r.counts()?, windings: r.n()? }
        }
        7 => {
            let [radius] = r.n()?;
            Shape::Circle { radius, segments: r.u()?, turn: r.turn()? }
        }
        8 => {
            let [radius, inner] = r.n()?;
            Shape::Ring { radius, inner, segments: r.counts()?, turn: r.turn()? }
        }
        10 => {
            let [radius, height] = r.n()?;
            Shape::Capsule { radius, height, segments: r.counts()? }
        }
        11 => {
            let [shape, detail] = r.counts()?;
            let [radius] = r.n()?;
            Shape::Polyhedron { shape, radius, detail }
        }
        12 => {
            let [smooth, steps, segments] = r.counts()?;
            Shape::Lathe { smooth: smooth != 0, steps, segments, turn: r.turn()?, capped: r.flag()?, points: r.list(|r| r.n())? }
        }
        13 => {
            let [closed, even, capped, along, around] = r.counts()?;
            let [radius] = r.n()?;
            Shape::Tube { points: r.list(|r| r.n())?, closed: closed != 0, radius, segments: [along, around], even: even != 0, capped: capped != 0 }
        }
        _ => {
            let [depth] = r.n()?;
            let bevel = match r.flag()? {
                true => {
                    let [size, thickness, offset] = r.n()?;
                    Some(Bevel { size, thickness, offset, segments: r.u()? })
                }
                false => None,
            };
            Shape::Extrude { depth, bevel, outline: r.list(read_outline)? }
        }
    })
}

/// v34: how a line is stroked.
pub(super) fn read_line(r: &mut Reader) -> Result<LineDesc, String> {
    fn cap(r: &mut Reader) -> Result<Cap, String> {
        Ok(match r.u()? {
            1 => Cap::Round,
            2 => Cap::Square,
            _ => Cap::Butt,
        })
    }
    Ok(LineDesc {
        mode: r.u()?,
        solid: r.flag()?,
        width: or(r.f()?, 1.0),
        cap: cap(r)?,
        start_cap: cap(r)?,
        end_cap: cap(r)?,
        join: match r.u()? {
            1 => Join::Round,
            2 => Join::Bevel,
            _ => Join::Miter,
        },
        miter_limit: or(r.f()?, 4.0).max(1.0),
        dash_offset: or(r.f()?, 0.0),
        dash: r.list(|r| r.f())?,
    })
}

/// A line's own geometry, unless a GPU program draws it: that is a pixel wide.
pub(super) fn lined(source: GeometryDesc, line: LineDesc) -> GeometryDesc {
    if matches!(source, GeometryDesc::Gpu { .. } | GeometryDesc::Unsupported(_)) { source } else { GeometryDesc::Line { source: Box::new(source), line } }
}

pub(super) fn read_places(r: &mut Reader) -> Result<Places, String> {
    if r.u()? == 0 {
        return Ok(Places::Each(r.list(|r| Ok(Transform::read(r)?.local(&Mat4::IDENTITY, false)))?));
    }
    let (n, scale, turned) = (r.u()? as usize, r.u()? as usize, r.flag()?);
    let at = r.floats(n * 3)?;
    let turns = if turned { r.floats(n * 3)? } else { Vec::new() };
    Ok(Places::Flat { at, turns, scales: r.floats(n * scale)? })
}

pub(super) fn read_geometry(r: &mut Reader) -> Result<GeometryDesc, String> {
    let from = r.i;
    let ty = r.u()?;
    Ok(match ty {
        0..=3 | 5..=8 | 10..=13 | 18 => {
            let flags = r.u()?;
            let shape = read_shape(r, ty)?;
            let place = if flags & 1 != 0 { Some(r.affine()?) } else { None };
            let part = if flags & 2 != 0 { r.text()? } else { String::new() };
            let faces = if flags & 4 != 0 { r.list(|r| Ok((r.u()?, r.text()?)))? } else { Vec::new() };
            GeometryDesc::Shape(Box::new(ShapeDesc { shape, place, part, faces, words: r.w[from..r.i].to_vec() }))
        }
        9 => {
            let flags = r.u()?;
            let n = r.u()? as usize;
            let ni = r.u()? as usize;
            let mut b = BufferDesc { positions: r.floats(n * 3)?, compute_normals: flags & 16 != 0, ..Default::default() };
            if flags & 1 != 0 {
                b.normals = Some(r.floats(n * 3)?);
            }
            if flags & 2 != 0 {
                b.uvs = Some(r.floats(n * 2)?);
            }
            if flags & 4 != 0 {
                b.colors = Some(r.floats(n * 3)?);
            }
            if flags & 256 != 0 {
                b.seconds = Some(r.floats(n * 2)?);
            }
            if flags & 8 != 0 {
                b.indices = Some(r.words(ni)?);
            }
            // v5: what moves the vertices.
            if flags & 32 != 0 {
                b.joints = r.words(n * 2)?;
                b.weights = r.floats(n * 4)?;
            }
            if flags & 64 != 0 {
                for _ in 0..r.u()? {
                    let has = r.u()?;
                    b.morphs.push(MorphDesc {
                        positions: if has & 1 != 0 { r.floats(n * 3)? } else { Vec::new() },
                        normals: if has & 2 != 0 { r.floats(n * 3)? } else { Vec::new() },
                    });
                }
            }
            if flags & 128 != 0 {
                b.parts = r.list(|r| Ok(Group { start: r.u()?, count: r.u()?, part: r.text()? }))?;
            }
            b.stays = flags & 512 != 0;
            b.prepared = flags & 1024 != 0;
            GeometryDesc::Buffer(b)
        }
        14 => {
            let threshold = or(r.f()?, 1.0);
            GeometryDesc::Edges { source: Box::new(read_geometry(r)?), threshold }
        }
        15 => GeometryDesc::Wireframe { source: Box::new(read_geometry(r)?) },
        16 => {
            let id = r.u()?;
            r.refs.push(id);
            GeometryDesc::Ref(id)
        }
        17 => {
            let vertices = r.resource()?;
            let indices = r.resource()?;
            let count = r.u()?;
            let bounds = if r.flag()? { Some((r.v3()?, r.v3()?)) } else { None };
            match vertices {
                Some(vertices) => GeometryDesc::Gpu { vertices, indices, count, bounds },
                None => GeometryDesc::Unsupported(17),
            }
        }
        19 => {
            let (of, n, facing) = (r.u()?, r.u()? as usize, r.flag()?);
            GeometryDesc::Moved { of, positions: r.floats(n * 3)?, normals: if facing { Some(r.floats(n * 3)?) } else { None } }
        }
        other => GeometryDesc::Unsupported(other),
    })
}

pub(super) fn read_texture_use(r: &mut Reader) -> Result<TextureUse, String> {
    Ok(match r.u()? {
        1 => TextureUse::Map(read_picture(r)?),
        2 => {
            let at = r.resource()?;
            let sampler = r.u()? as u8;
            at.map_or(TextureUse::None, |at| TextureUse::Gpu { at, sampler })
        }
        _ => TextureUse::None,
    })
}

/// A user shader and what it is given (v5).
/// An environment, and the sun taken out of its picture as the light it is.
pub(super) fn read_environment(r: &mut Reader) -> Result<(EnvDesc, Option<Light>), String> {
    let kind = r.u()?;
    let intensity = or(r.f()?, 1.0).max(0.0);
    let weight = or(r.f()?, 1.0);
    let turn = Vec3::from_array(r.v3()?.to_array().map(|v| or(v, 0.0).to_radians()));
    let rotation = Mat3::from_euler(glam::EulerRot::XYZ, turn.x, turn.y, turn.z);
    let shadow = or(r.f()?, 1.0).clamp(0.0, 1.0);
    let mut sun = None;
    let source = match kind {
        0 => {
            fn light(r: &mut Reader) -> Result<Vec3, String> {
                Ok(r.color()?.map(linear_rgb).unwrap_or(Vec3::ZERO))
            }
            let (floor, backdrop) = (light(r)?, light(r)?);
            let panels = r.list(|r| {
                Ok(PanelDesc { position: r.v3()?, width: r.f()?, height: r.f()?, softness: or(r.f()?, 0.0).clamp(0.0, 1.0), color: light(r)? * or(r.f()?, 1.0).max(0.0) })
            })?;
            EnvSource::Studio(StudioDesc { floor, backdrop, panels })
        }
        1 => {
            let id = r.u()?;
            if r.u()? != 0 {
                let (direction, color) = (r.v3()?, r.v3()?);
                sun = Some(Light::sky_sun(rotation * direction, color * intensity * weight));
            }
            EnvSource::Image(id)
        }
        _ => EnvSource::Shader(read_shader(r)?),
    };
    Ok((EnvDesc { source, intensity, weight, rotation, shadow }, sun))
}

pub(crate) fn read_shader(r: &mut Reader) -> Result<ShaderUse, String> {
    Ok(ShaderUse {
        program: r.u()?,
        time: r.f()?,
        params: r.list(|r| r.u())?,
        textures: r.list(read_texture_use)?,
        buffers: r.list(|r| r.resource())?,
    })
}

pub(super) fn read_pass(r: &mut Reader) -> Result<PassDesc, String> {
    let kind = r.u()?;
    let program = r.u()?;
    let over = match r.u()? {
        0 => Over::Resource(r.u()?),
        _ => Over::Groups([r.u()?, r.u()?, r.u()?]),
    };
    let repeat = r.u()?;
    let params = r.list(|r| r.list(|r| r.u()))?;
    let inputs = r.list(|r| {
        let kind = r.u()?;
        let at = r.u()?;
        Ok(match kind {
            0 => PassInput::Own(at),
            1 => PassInput::Texture(at),
            2 => PassInput::Buffer(at),
            _ => PassInput::Surface(at),
        })
    })?;
    let draw = if r.u()? != 0 {
        Some(PassDraw {
            count: r.u()?,
            instances: r.u()?,
            blend: r.u()?,
            topology: r.u()?,
            clear: r.u()? != 0,
            targets: r.list(|r| r.u())?,
            indirect: Some(r.u()?).filter(|v| *v != NONE),
            depth: r.u()? != 0,
        })
    } else {
        None
    };
    let scene = if kind == KIND_SCENE {
        let ops = if r.flag()? { Some(r.list(|r| r.u())?) } else { None };
        let material = if r.flag()? { Some(Arc::new(read_material(r)?)) } else { None };
        Some(Box::new(SceneUse { ops, material }))
    } else {
        None
    };
    Ok(PassDesc { kind, program, over, repeat, params, inputs, draw, scene })
}

pub(super) fn read_program(r: &mut Reader) -> Result<GpuProgramDesc, String> {
    Ok(GpuProgramDesc {
        slot: r.u()?,
        time: r.f()?,
        step: r.f()?,
        checkpoint: r.u()?,
        target: r.u()?,
        seed: r.f()?,
        resources: r.list(|r| {
            Ok(match r.u()? {
                0 => ResourceDesc::Buffer { count: r.u()?, init: r.list(|r| r.u())? },
                _ => ResourceDesc::Grid { size: [r.u()?, r.u()?, r.u()?], three_d: r.u()? != 0, format: r.u()? },
            })
        })?,
        textures: r.list(read_texture_use)?,
        buffers: r.list(|r| r.resource())?,
        surfaces: r.list(|r| {
            let id = Some(r.u()?).filter(|v| *v != NONE);
            let places = r.list(|r| {
                let mut rows = [0; 12];
                for v in &mut rows {
                    *v = r.u()?;
                }
                Ok(rows)
            })?;
            Ok(SurfaceUse { id, places })
        })?,
        init: r.list(read_pass)?,
        passes: r.list(read_pass)?,
    })
}

#[derive(Clone, Copy)]
pub(super) struct Frame {
    world: Mat4,
    visible: bool,
    /// Where it was a frame ago, and what moves it so (`Draw::motion`).
    was: Mat4,
    motion: u32,
}

impl Frame {
    /// The space of `t` in this one. What moves as this does keeps its movement.
    fn within(&self, t: &Transform, motion: &mut Option<MotionDesc>) -> Frame {
        let world = self.world * t.local(&self.world, false);
        let visible = self.visible && !t.hidden;
        let Some(m) = motion else { return Frame { world, visible, was: world, motion: 0 } };
        let was = self.was * t.was.as_deref().unwrap_or(t).local(&self.was, false);
        if t.was.is_none() && t.blur.is_none() && (t.look_at.is_none() || self.was == self.world) {
            return Frame { world, visible, was, motion: self.motion };
        }
        let blur = t.blur.unwrap_or(if self.motion > 0 { m.moves[self.motion as usize - 1].blur } else { m.blur });
        let back = was * world.inverse();
        m.moves.push(Movement { back: if back.is_finite() { back } else { Mat4::IDENTITY }, blur });
        Frame { world, visible, was, motion: m.moves.len() as u32 }
    }
}

pub(super) fn read_blur(r: &mut Reader) -> Result<MotionBlur, String> {
    Ok(MotionBlur { amount: r.f()?, x: r.f()?, y: r.f()?, phase: r.f()? })
}

pub(super) fn read_camera(r: &mut Reader, parent: &Mat4) -> Result<CameraDesc, String> {
    let kind = if r.u()? == 1 { CameraKind::Orthographic } else { CameraKind::Perspective };
    let t = Transform::read(r)?;
    let (fov, lens, sensor, f_stop) = (r.f()?, r.f()?, r.f()?, r.f()?);
    let focus = if r.u()? == 1 { Focus::On(r.v3()?) } else { Focus::At(r.v3()?.x) };
    let (fh, near, far, distance) = (r.f()?, r.f()?, r.f()?, r.f()?);
    Ok(CameraDesc {
        kind,
        world: *parent * t.local(parent, true),
        fov,
        lens: lens.max(0.1),
        sensor: sensor.max(0.1),
        f_stop,
        focus,
        frustum_height: or(fh, 10.0),
        near,
        far,
        distance,
    })
}

/// Decodes a scene stream (see `docs-3d-renderer.md`).
/// What is going to be drawn (`Shared3D::prepare`): each kind of drawable with a material, and what the frame does with them all.
/// `lights`: the scripts of the scene's lights, in the order a frame has them.
/// On the kind of a look whose mesh or copies have colours of their own.
pub(crate) const COLORED: u32 = 16;

pub(crate) fn read_looks(words: &[u32], each: &mut dyn FnMut(&[ShaderUse], &[u32], DrawKind, MaterialDesc)) -> Result<(u32, Vec<ShaderUse>), String> {
    let mut r = Reader::new(words);
    let does = r.u()?;
    let lights = r.list(|r| Ok(read_shader(r)?.timed()))?;
    let tones = r.list(read_shader)?;
    for _ in 0..r.u()? {
        let from = r.i;
        let kind = match r.u()? & !COLORED {
            0 => DrawKind::Mesh,
            1 => DrawKind::Points,
            2 => DrawKind::Line,
            3 => DrawKind::Sprite,
            4 => DrawKind::Particles,
            // Copies of a mesh, as the shape they come in says.
            5 => DrawKind::Mesh,
            // One drawn by its clusters.
            6 => DrawKind::Mesh,
            k => return Err(format!("look {k}")),
        };
        let material = read_material(&mut r)?;
        each(&lights, &words[from..r.i], kind, material);
    }
    Ok((does, tones))
}

/// One geometry by itself.
pub(crate) fn decode_geometry(words: &[u32]) -> Result<GeometryDesc, String> {
    read_geometry(&mut Reader::new(words))
}

pub fn decode(words: &[u32]) -> Result<Scene, String> {
    let mut r = Reader::new(words);
    if r.u()? != MAGIC {
        return Err("not a scene stream (bad magic)".into());
    }
    let version = r.u()?;
    if version != VERSION {
        return Err(format!("scene stream version {version}, expected {VERSION}"));
    }
    let mut scene = Scene::default();
    let s = &mut scene.settings;
    s.pixel = or(r.f()?, 1.0).max(1e-3);
    let tone = r.u()?;
    s.tone = match tone {
        0 => ToneMapping::None,
        1 => ToneMapping::Linear,
        2 => ToneMapping::Reinhard,
        3 => ToneMapping::Cineon,
        4 => ToneMapping::Aces,
        5 => ToneMapping::AgX,
        _ => ToneMapping::Neutral,
    };
    if tone == 7 {
        s.toned = Some(read_shader(&mut r)?);
    }
    s.exposure = or(r.f()?, 1.0);
    s.shadows = r.u()? != 0;
    s.shadow_map_size = match r.u()? {
        0 => 512,
        2 => 4096,
        _ => 2048,
    };
    s.fog = r.u()?;
    // three uploads fogColor in the output space (getUnlitUniformColorSpace)
    // and mixes after encoding, so the gamma-encoded colour is used as is.
    s.fog_color = r.color()?.map(|c| c.truncate()).unwrap_or(Vec3::ZERO);
    s.fog_near = or(r.f()?, 1.0);
    s.fog_far = or(r.f()?, 1000.0);
    s.fog_density = or(r.f()?, 0.0);
    s.env_background = r.u()? != 0;
    s.env_blur = or(r.f()?, 0.0).clamp(0.0, 1.0);
    for _ in 0..r.u()? {
        let (env, sun) = read_environment(&mut r)?;
        s.environments.push(env);
        scene.lights.extend(sun);
    }
    s.ground = if r.u()? != 0 { Some(r.f()?) } else { None };
    // v17: indirect light from what stands near.
    let kind = r.u()?;
    if kind != 0 {
        s.indirect = Some(IndirectDesc { reach: r.f()?, own_reach: r.f()?, strength: or(r.f()?, 1.0), bounce: or(r.f()?, 1.0), rays: kind >= 2 });
        s.fewer_rays = kind == 3;
    }
    // v5: volumetric fog, post.
    if r.u()? != 0 {
        s.air = Some(AirDesc { shader: read_shader(&mut r)?, steps: r.u()?, reach: r.f()? });
    }
    let mut fewer = false;
    s.post = r.list(|r| {
        Ok(match r.u()? {
            0 => PostDesc::Shader(read_shader(r)?),
            1 => PostDesc::Bloom { threshold: or(r.f()?, 1.0), strength: or(r.f()?, 0.6), radius: or(r.f()?, 0.6) },
            4 => {
                let mut line = || Ok::<_, String>((r.color()?.unwrap_or(Vec4::W), r.f()?));
                PostDesc::Outline(OutlineDesc { edge: line()?, crease: line()?, only: None })
            }
            kind => {
                fewer |= kind == 7;
                PostDesc::Ssr { strength: or(r.f()?, 1.0), reach: r.f()?, thickness: r.f()?, rays: kind >= 6 }
            }
        })
    })?;
    s.fewer_rays |= fewer;

    // v28: motion blur.
    if r.u()? != 0 {
        scene.motion = Some(MotionDesc { blur: read_blur(&mut r)?, ghosts: r.u()?.checked_sub(1), ..Default::default() });
    }

    let count = r.u()? as usize;
    let mut stack = vec![Frame { world: Mat4::IDENTITY, visible: true, was: Mat4::IDENTITY, motion: 0 }];
    let mut gather = Gather::default();
    // Which of the written lights each of the scene's is.
    let (mut lights_seen, mut written_lights) = (0u32, Vec::new());
    // Shadow flags ride on each drawable's own transform (core copies the
    // scope's onto ops that state none), so groups don't pass them down.
    let mut order = 0u32;
    for at in 0..count as u32 {
        let op = r.u()?;
        let scope = *stack.last().unwrap();
        let top = (scope.world, scope.visible);
        match op {
            1 => {
                let t = Transform::read(&mut r)?;
                stack.push(scope.within(&t, &mut scene.motion));
            }
            2 => {
                if stack.len() > 1 {
                    stack.pop();
                }
            }
            3 => {
                let ty = r.u()?;
                let (color, ground) = (r.v3()?, r.v3()?);
                let (position, target) = (r.v3()?, r.v3()?);
                let (distance, angle, penumbra) = (r.f()?, r.f()?, r.f()?);
                let casts = r.u()? != 0;
                let (size, width, height) = (r.f()?, r.f()?, r.f()?);
                let mut written = || Ok::<_, String>(if r.u()? != 0 { Some(read_shader(&mut r)?.timed()) } else { None });
                let (script, shade) = (written()?, written()?);
                let nth = lights_seen;
                lights_seen += 1;
                if !top.1 {
                    continue;
                }
                let kind = match ty {
                    0 => LightKind::Ambient,
                    1 => LightKind::Hemisphere,
                    2 => LightKind::Directional,
                    3 => LightKind::Point,
                    4 => LightKind::Spot,
                    _ => LightKind::Area,
                };
                // It is in its node's space, and as large there as all else.
                let unit = Mat3::from_mat4(top.0).determinant().abs().cbrt();
                let way = |v: Vec3| top.0.transform_vector3(v).normalize_or_zero();
                let (at, to) = match kind {
                    LightKind::Hemisphere => (way(Vec3::Y), Vec3::ZERO),
                    LightKind::Directional => (way(position), Vec3::ZERO),
                    _ => (top.0.transform_point3(position), top.0.transform_point3(target)),
                };
                let facing = look_rotation(at, to, Vec3::Y);
                let (width, height) = (width * unit, height * unit);
                let away = at.distance(to);
                let shown = 1.0 / rectangle_share(width, height, away).max(1e-7);
                let (scale, measured) = match kind {
                    LightKind::Point => (std::f32::consts::PI * unit * unit, unit * unit),
                    LightKind::Spot => (std::f32::consts::PI * away * away, away * away),
                    // As much as a white surface at the target sends back, facing its middle.
                    LightKind::Area => (shown, shown),
                    _ => (std::f32::consts::PI, 1.0),
                };
                scene.lights.push(Light {
                    kind,
                    color: color * scale,
                    measured: measured.max(1e-12),
                    ground: ground * scale,
                    position: at,
                    target: to,
                    distance: distance * unit,
                    angle: angle.to_radians(),
                    penumbra,
                    shadow: if casts { Casts::Asked } else { Casts::No },
                    size: match kind {
                        LightKind::Directional => size.max(0.0),
                        // As wide as a disk with as much light.
                        LightKind::Area => 2.0 * (width * height * std::f32::consts::FRAC_1_PI).max(0.0).sqrt(),
                        _ => size.max(0.0) * unit,
                    },
                    half_width: facing * Vec3::new(width * 0.5, 0.0, 0.0),
                    half_height: facing * Vec3::new(0.0, height * 0.5, 0.0),
                    script,
                    shade,
                    share: 1.0,
                    only: None,
                });
                written_lights.push((nth, scene.lights.len() - 1));
            }
            4 => {
                // The picture's shape where it is the shot's camera, and not the one to draw from.
                let shot = r.f()?;
                let camera = read_camera(&mut r, &scope.world)?;
                let was = if scene.motion.is_some() && r.u()? != 0 { Some(read_camera(&mut r, &scope.was)?) } else { None };
                if shot > 0.0 {
                    scene.shot = Some((camera, shot));
                } else {
                    scene.camera = Some(camera);
                    scene.motion.iter_mut().for_each(|m| m.camera = was.clone());
                }
            }
            5..=9 => {
                let geometry = if op == 9 { GeometryDesc::SpriteQuad } else { read_geometry(&mut r)? };
                let (which, material) = r.material()?;
                let mut materials = vec![material];
                let mut parts = Vec::new();
                if matches!(op, 5 | 6) {
                    for _ in 0..r.u()? {
                        parts.push(r.text()?);
                        materials.push(r.material()?.1);
                    }
                }
                let line = if op == 8 { Some(read_line(&mut r)?) } else { None };
                if line.is_some() && stack.len() < 2 {
                    scene.scenery.push(at);
                }
                // A GPU geometry's own draw arguments (v5).
                let indirect = if matches!(geometry, GeometryDesc::Gpu { .. }) { r.resource()? } else { None };
                let t = Transform::read(&mut r)?;
                let mut copies = ListDesc::default();
                let mut list = None;
                if op == 6 {
                    // 0 is a list for this frame alone.
                    list = Some(r.u()?).filter(|id| *id != 0);
                    scene.list_refs.extend(list);
                    if r.flag()? {
                        copies.places = read_places(&mut r)?;
                        for _ in 0..r.u()? {
                            copies.colors.push(linear_rgb(r.v4()?));
                        }
                        if list.is_none() && copies.places.is_empty() {
                            continue;
                        }
                        if let Some(id) = list {
                            scene.lists.push((id, std::mem::take(&mut copies)));
                        }
                    }
                }
                let (instances, instance_colors) = (copies.places.within(Mat4::IDENTITY), copies.colors);
                if !(top.1 && !t.hidden) {
                    continue;
                }
                if let GeometryDesc::Unsupported(ty) = geometry {
                    let _ = ty;
                    scene.skipped.push("geometry");
                    continue;
                }
                let Frame { world, motion, .. } = scope.within(&t, &mut scene.motion);
                let (cast, receive) = t.shadows();
                let thin = line.as_ref().is_some_and(|l| !l.solid) || matches!(geometry, GeometryDesc::Gpu { .. });
                let geometry = if let Some(line) = line { lined(geometry, line) } else { geometry };
                scene.draws.push(Draw {
                    kind: match op {
                        7 => DrawKind::Points,
                        8 if thin => DrawKind::Line,
                        9 => DrawKind::Sprite,
                        _ => DrawKind::Mesh,
                    },
                    geometry,
                    materials,
                    parts,
                    world,
                    motion,
                    unit: Vec3::ONE,
                    instances,
                    instance_colors,
                    list,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size: Vec3::ONE,
                    indirect,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                let at = scene.draws.len() - 1;
                gather.note(at, &scene.draws[at], which);
                order += 1;
            }
            11 => {
                let geometry = read_geometry(&mut r)?;
                let mut material = read_material(&mut r)?;
                let particles = ParticlesDesc { count: r.u()?, sort: r.u()? != 0, soft: or(r.f()?, 0.0), from: r.resource()?, indirect: r.resource()? };
                // Sorted or soft, they are blended.
                if particles.sort || particles.soft > 0.0 {
                    material.transparent = true;
                    material.depth_write = material.depth_write && material.depth_write_set;
                }
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible {
                    continue;
                }
                let (cast, receive) = t.shadows();
                // A map holds whole squares, which smoke and sparks have no use for unless their author says `cast`.
                let cast = if material.transparent && receive { Casts::No } else { cast };
                scene.draws.push(Draw {
                    kind: DrawKind::Particles,
                    geometry,
                    materials: vec![Arc::new(material)],
                    parts: Vec::new(),
                    world: placed.world,
                    motion: placed.motion,
                    unit: Vec3::ONE,
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    indirect: particles.indirect,
                    particles: Some(particles),
                    size: Vec3::ONE,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                order += 1;
            }
            12 => {
                let size = Vec3::new(or(r.f()?, 1.0), or(r.f()?, 1.0), or(r.f()?, 1.0));
                let material = r.material()?.1;
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible {
                    continue;
                }
                scene.draws.push(Draw {
                    kind: DrawKind::Volume,
                    geometry: GeometryDesc::Volume(size),
                    materials: vec![material],
                    parts: Vec::new(),
                    world: placed.world,
                    motion: placed.motion,
                    unit: Vec3::ONE,
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: Casts::No,
                    receive_shadow: false,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size,
                    indirect: None,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                order += 1;
            }
            10 => {
                let t = Transform::read(&mut r)?;
                let shown = top.1 && !t.hidden;
                let Frame { world, motion, .. } = scope.within(&t, &mut scene.motion);
                let (cast, receive) = t.shadows();
                let first = order;
                for nth in 0..r.u()? {
                    let mut width = 1.0;
                    let kind = match r.u()? {
                        1 => DrawKind::Points,
                        2 => {
                            width = r.f()?;
                            DrawKind::Line
                        }
                        _ => DrawKind::Mesh,
                    };
                    let geometry = read_geometry(&mut r)?;
                    let material = r.material()?.1;
                    let unit = r.v3()?;
                    let mut places = Vec::new();
                    for _ in 0..r.u()? {
                        let m: [f32; 16] = r.floats(16)?.try_into().unwrap();
                        places.push(Mat4::from_cols_array(&m));
                    }
                    let flags = r.u()?;
                    let mut deform = DeformDesc::default();
                    if flags & 1 != 0 {
                        let n = r.u()? as usize;
                        deform.joints = r.floats(n * 12)?;
                    }
                    if flags & 2 != 0 {
                        let n = r.u()? as usize;
                        deform.weights = r.floats(n)?;
                    }
                    if flags & 4 != 0 {
                        deform.bounds = Some((r.v3()?, r.v3()?));
                    }
                    if !shown || places.is_empty() {
                        continue;
                    }
                    // Each copy of a line faces the eye by itself. One that moves is a pixel wide.
                    let lines = kind == DrawKind::Line && flags & 3 == 0;
                    let geometry = if lines { lined(geometry, LineDesc { mode: 1, width, ..Default::default() }) } else { geometry };
                    let apart = if lines && places.len() > 1 { std::mem::take(&mut places) } else { Vec::new() };
                    let draw = Draw {
                        kind,
                        geometry,
                        materials: vec![material],
                        parts: Vec::new(),
                        motion,
                        world: if places.len() == 1 { world * places[0] } else { world },
                        unit: if unit.is_finite() && unit.min_element() > 0.0 { unit } else { Vec3::ONE },
                        instances: if places.len() == 1 { Vec::new() } else { places },
                        instance_colors: Vec::new(),
                        list: None,
                        members: Vec::new(),
                        cast_shadow: cast,
                        receive_shadow: receive,
                        render_order: t.render_order.unwrap_or(0.0),
                        order,
                        made: (at, nth),
                        particles: None,
                        size: Vec3::ONE,
                        indirect: None,
                        deform: (flags != 0).then_some(deform),
                        model: Some(first),
                        copies: None,
                        unseen: false,
                    };
                    for place in &apart {
                        scene.draws.push(Draw { world: world * *place, order, ..draw.clone() });
                        order += 1;
                    }
                    if apart.is_empty() {
                        scene.draws.push(draw);
                        order += 1;
                    }
                }
            }
            // v18: copies of a mesh, by a set of them.
            13 => {
                let mut copies = CopiesDesc {
                    set: r.u()?,
                    error: r.f()?,
                    simpler: r.f()?,
                    base: r.f()?,
                    height: r.f()?,
                    high: r.f()?,
                    fine: r.f()?,
                    tall: false,
                    blades: r.f()?,
                    grow: r.f()?,
                    wind: WindDesc { way: r.f()?, strength: r.f()?, speed: r.f()?, gust: r.f()?, time: r.f()? },
                };
                // v19: 0 for what is round, 1 for what is tall, and more for grass.
                copies.tall = copies.blades >= 1.0;
                copies.blades = (copies.blades - 1.0).max(0.0);
                scene.copy_refs.push(copies.set);
                // The first draw of a set the renderer hasn't got brings it.
                if r.u()? != 0 {
                    let bounds = (r.v3()?, r.v3()?);
                    let n = r.u()? as usize;
                    let data = r.floats(n * 12)?;
                    let cells = r.list(|r| Ok(CopyCell { first: r.u()?, count: r.u()?, lo: r.v3()?, hi: r.v3()? }))?;
                    if cells.iter().any(|c| c.first as usize + c.count as usize > n) {
                        return Err("a set of copies has a cell past its end".into());
                    }
                    scene.copy_sets.push((copies.set, CopySetDesc { data, cells, bounds }));
                }
                let unit = r.v3()?;
                let geometry = read_geometry(&mut r)?;
                let mut materials = vec![r.material()?.1];
                let mut parts = Vec::new();
                for _ in 0..r.u()? {
                    parts.push(r.text()?);
                    materials.push(r.material()?.1);
                }
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible || !(copies.grow > 0.0) {
                    continue;
                }
                let (cast, receive) = t.shadows();
                scene.draws.push(Draw {
                    kind: DrawKind::Mesh,
                    geometry,
                    materials,
                    parts,
                    world: placed.world,
                    motion: placed.motion,
                    unit: if unit.is_finite() && unit.min_element() > 0.0 { unit } else { Vec3::ONE },
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size: Vec3::ONE,
                    indirect: None,
                    deform: None,
                    model: None,
                    copies: Some(copies),
                    unseen: false,
                });
                order += 1;
            }
            other => return Err(format!("unknown scene op {other}")),
        }
    }
    let n = r.u()?;
    for _ in 0..n {
        let id = r.u()?;
        scene.geometry_defs.push((id, read_geometry(&mut r)?));
    }
    // v36: the lights that are for some objects only.
    for _ in 0..r.u()? {
        let nth = r.u()?;
        let mut only = r.list(|r| r.u())?;
        only.sort_unstable();
        let Some((_, at)) = written_lights.iter().find(|(n, _)| *n == nth) else { continue };
        let light = &mut scene.lights[*at];
        light.only = Some(Arc::new(only));
        if light.kind == LightKind::Ambient {
            // An even light is one number for the scene: one that isn't for all of it is a sky's, alike all around.
            (light.kind, light.ground, light.position) = (LightKind::Hemisphere, light.color, Vec3::Y);
        }
    }
    // v44: the outlines that are of some objects only.
    for _ in 0..r.u()? {
        let nth = r.u()? as usize;
        let mut only = r.list(|r| r.u())?;
        only.sort_unstable();
        if let Some(PostDesc::Outline(o)) = scene.settings.post.get_mut(nth) {
            o.only = Some(Arc::new(only));
        }
    }
    scene.programs = r.list(read_program)?;
    for _ in 0..r.u()? {
        let id = r.u()?;
        let words = r.u()? as usize;
        scene.surfaces.push((id, r.words(words)?));
    }
    scene.dropped_textures = r.list(|r| r.u())?;
    // v43: whether a pixel shows one place.
    if r.i < words.len() {
        scene.settings.single = r.u()? != 0;
    }
    if r.i < words.len() {
        scene.settings.under = r.color()?;
    }
    scene.geometry_refs = r.refs;
    gather.gather(&mut scene.draws, &scene.lights, &scene.settings.post);
    Ok(scene)
}
