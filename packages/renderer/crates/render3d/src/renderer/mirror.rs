//! A planar mirror: the plane a flat mesh lies in, and the scene seen from behind it.

use super::*;

/// The plane a flat mesh lies in, from its own bounds: across its thinnest side, on the face toward `eye`, as (normal,
/// offset). `None` for a mesh that isn't flat (its thinnest side more than a tenth of the next).
pub fn flat_plane(world: Mat4, bounds: Option<(Vec3, Vec3)>, eye: Vec3) -> Option<[f32; 4]> {
    let (lo, hi) = bounds?;
    let size = (hi - lo).to_array();
    let k = (0..3).min_by(|a, b| size[*a].total_cmp(&size[*b]))?;
    if size[k] > size[(k + 1) % 3].min(size[(k + 2) % 3]) * 0.1 {
        return None;
    }
    face(world, upright(world), (lo, hi), k, eye)
}

/// What turns a side's normal as `world` turns the side.
fn upright(world: Mat4) -> Mat3 {
    Mat3::from_mat4(world).inverse().transpose()
}

/// The side of a mesh's box toward `eye` across its axis `k`, as (normal, offset).
fn face(world: Mat4, upright: Mat3, (lo, hi): (Vec3, Vec3), k: usize, eye: Vec3) -> Option<[f32; 4]> {
    let axis = Vec3::AXES[k];
    let normal = (upright * axis).normalize_or_zero();
    if normal == Vec3::ZERO {
        return None;
    }
    let center = (lo + hi) * 0.5;
    let side = if normal.dot(eye - world.transform_point3(center)) >= 0.0 { 1.0 } else { -1.0 };
    let n = normal * side;
    let p = world.transform_point3(center + axis * ((hi - lo)[k] * 0.5 * side));
    Some([n.x, n.y, n.z, n.dot(p)])
}

/// Where one mesh stands: the box around it, and the sides of its own box toward the eye.
pub(super) struct Stand {
    lo: Vec3,
    hi: Vec3,
    faces: [Option<[f32; 4]>; 3],
}

impl Stand {
    pub(super) fn new(world: Mat4, bounds: (Vec3, Vec3), eye: Vec3) -> Stand {
        let center = world.transform_point3((bounds.0 + bounds.1) * 0.5);
        let half = Mat3::from_mat4(world);
        let upright = upright(world);
        let half = Mat3::from_cols(half.x_axis.abs(), half.y_axis.abs(), half.z_axis.abs()) * ((bounds.1 - bounds.0) * 0.5);
        Stand { lo: center - half, hi: center + half, faces: [0, 1, 2].map(|k| face(world, upright, bounds, k, eye)) }
    }

    /// Whether a side of one may lie in a side of the other, where depth can't tell them apart.
    pub(super) fn flush(&self, other: &Stand) -> bool {
        self.lo.cmple(other.hi + 1e-3).all()
            && other.lo.cmple(self.hi + 1e-3).all()
            && self.faces.iter().flatten().any(|a| other.faces.iter().flatten().any(|b| same_plane(*a, *b)))
    }
}

/// Whether two (normal, offset) planes are one, either way round.
pub(super) fn same_plane(a: [f32; 4], b: [f32; 4]) -> bool {
    let close = |s: f32| a.iter().zip(&b).all(|(x, y)| (x - s * y).abs() <= 1e-3);
    close(1.0) || close(-1.0)
}

/// The frame's one mirror.
#[derive(Clone, Copy)]
pub(super) struct Mirror {
    pub(super) plane: [f32; 4],
    /// How high above it reflections reach; 0 without end.
    pub(super) fade: f32,
}

impl Mirror {
    /// The first mirror's plane. Another plane's shader reads its picture all the same; another plane's standard surface
    /// stops being a mirror, and `issues` says so.
    pub(super) fn choose(draws: &mut Draws, issues: &mut Vec<String>) -> Option<Mirror> {
        let mirrors: Vec<_> = draws
            .items()
            .filter(|it| it.mirrored.is_some() || it.uses & user_programs::USES_MIRROR != 0)
            .filter_map(|it| Some((it.mirror?, it.mirrored)))
            .collect();
        let plane = mirrors.first()?.0;
        let mut fade = 0.0;
        let mut others = false;
        for (at, mirrored) in mirrors {
            let same = same_plane(at, plane);
            others |= !same;
            match mirrored {
                Some((_, own)) if same && fade <= 0.0 => fade = own,
                Some((uniform, _)) if !same => draws.uniforms[uniform as usize].layer1[2] = 0.0,
                _ => {}
            }
        }
        if others {
            issues.push("a scene has one mirror plane: the first is used, and surfaces in other planes reflect the environment (a shader's `reflection` reads the first)".into());
        }
        Some(Mirror { plane, fade: fade.max(0.0) })
    }

    /// Whether `item`'s surface shows this mirror's picture.
    pub(super) fn shows_in(&self, item: &Item) -> bool {
        item.mirrored.is_some() && item.mirror.is_some_and(|p| same_plane(p, self.plane))
    }

    /// Whether `item` can be in the picture: it isn't the mirror itself, and reads nothing the pass has no answer for. A
    /// standard mirror in another plane reflects the environment, so it can.
    pub(super) fn sees(&self, item: &Item) -> bool {
        item.mirror.is_none_or(|p| item.mirrored.is_some() && !same_plane(p, self.plane))
            && item.uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH | user_programs::USES_MIRROR) == 0
    }

    /// `frame` seen from the eye's reflection, with only what is on the eye's side of the mirror.
    pub(super) fn frame(&self, frame: &FrameU, eye: &Eye) -> FrameU {
        let [x, y, z, d] = self.plane;
        let across = reflection(self.plane);
        let side = if Vec3::new(x, y, z).dot(eye.position()) >= d { 1.0 } else { -1.0 };
        FrameU {
            view: mat(eye.view * across),
            unview: mat(across * eye.world),
            camera: v4(across.transform_point3(eye.position()), frame.camera[3]),
            camera_dir: v4(across.transform_vector3(eye.world.z_axis.truncate()).normalize_or_zero(), frame.camera_dir[3]),
            clip_plane: [x * side, y * side, z * side, d * side],
            places: [-1.0; 4],
            wide: [-1.0, 0.0, 1.0, 1.0],
            reflections: [0.0, 0.0, 0.0, self.fade],
            glass: [0.0; 4],
            ..*frame
        }
    }
}

/// Across the plane (normal, offset).
fn reflection([x, y, z, d]: [f32; 4]) -> Mat4 {
    Mat4::from_cols(
        Vec4::new(1.0 - 2.0 * x * x, -2.0 * x * y, -2.0 * x * z, 0.0),
        Vec4::new(-2.0 * x * y, 1.0 - 2.0 * y * y, -2.0 * y * z, 0.0),
        Vec4::new(-2.0 * x * z, -2.0 * y * z, 1.0 - 2.0 * z * z, 0.0),
        Vec4::new(2.0 * x * d, 2.0 * y * d, 2.0 * z * d, 1.0),
    )
}
