//! The camera a frame is seen from.

use super::*;

/// A camera projection with reversed Z: `near` lands on depth 1, `far` (which
/// may be infinite) on 0. Float depth is densest near 0, so this puts its
/// precision at the far end, where standard Z leaves steps of about
/// `distance² × 6e-8 / near` (1e-3 at 20 units with a 0.02 near plane) and
/// thin parts a hair apart stripe through each other. Mathematically
/// `z = 1 - z_standard`.
pub fn perspective_reversed(fov_y: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    if far.is_infinite() {
        Mat4::perspective_infinite_reverse_rh(fov_y, aspect, near)
    } else {
        Mat4::perspective_rh(fov_y, aspect, far, near)
    }
}

/// [`perspective_reversed`]'s orthographic twin.
pub fn orthographic_reversed(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Mat4 {
    Mat4::orthographic_rh(left, right, bottom, top, far, near)
}

pub(super) struct Eye {
    pub(super) world: Mat4,
    pub(super) view: Mat4,
    pub(super) proj: Mat4,
    pub(super) ortho: bool,
}

impl Eye {
    pub(super) fn position(&self) -> Vec3 {
        self.world.w_axis.truncate()
    }

    /// The scene's camera over a `width`x`height` picture, or the default one. `span` is the scene's widest side.
    pub(super) fn new(scene: &Scene, sample: &crate::sample::Sample3D, span: Option<f32>, width: u32, height: u32) -> Eye {
        let aspect = width as f32 / height as f32;
        let (world, proj, ortho) = match &scene.camera {
            None => {
                let eye = Vec3::new(0.0, 0.0, 5.0);
                let world = Mat4::from_rotation_translation(look_rotation(eye, Vec3::ZERO, Vec3::Y), eye);
                (world, perspective_reversed(50f32.to_radians(), aspect, 0.1, 1000.0), false)
            }
            Some(c) => {
                let (near, far) = if !c.near.is_nan() && !c.far.is_nan() {
                    (c.near, c.far)
                } else {
                    let span = span.unwrap_or(10.0);
                    let distance = if c.distance.is_nan() { span.max(1.0) * 2.0 } else { c.distance };
                    let reach = span.max(distance).max(1.0);
                    (
                        if c.near.is_nan() { (reach / 1000.0).max(0.01) } else { c.near },
                        if c.far.is_nan() { reach * 10.0 } else { c.far },
                    )
                };
                match c.kind {
                    CameraKind::Perspective => {
                        let fov = 2.0 * ((c.fov.to_radians() * 0.5).tan() / c.zoom).atan();
                        // A derived far plane only guards against clipping, and
                        // any finite one costs depth precision (~10x at reach·10).
                        let far = if c.far.is_nan() { f32::INFINITY } else { far };
                        (c.world, perspective_reversed(fov, aspect, near, far), false)
                    }
                    CameraKind::Orthographic => {
                        let hh = c.frustum_height / 2.0 / c.zoom;
                        let hw = c.frustum_height / 2.0 * aspect / c.zoom;
                        (c.world, orthographic_reversed(-hw, hw, -hh, hh, near, far), true)
                    }
                }
            }
        };
        let view = world.inverse();
        let dof = scene.settings.post.iter().find_map(|p| match p {
            PostDesc::Dof { focus, aperture, .. } => Some((if focus.is_nan() { world.w_axis.truncate().length() } else { *focus }, *aperture)),
            _ => None,
        });
        let view = dof.map_or(view, |(focus, aperture)| sample.lens(view, proj.y_axis.y, focus, aperture));
        let proj = sample.jitter(proj, width, height);
        Eye { world: view.inverse(), view, proj, ortho }
    }

    /// Where the picture's centre lies off the lens's axis, as the fullscreen passes add it to a pixel's place.
    pub(super) fn offset(&self) -> [f32; 2] {
        if self.ortho { [-self.proj.w_axis.x, -self.proj.w_axis.y] } else { [self.proj.z_axis.x, self.proj.z_axis.y] }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample::Sample3D;

    const W: u32 = 320;
    const H: u32 = 180;

    fn eye(kind: CameraKind, sample: &Sample3D) -> Eye {
        let from = Vec3::new(4.0, 2.5, -6.0);
        let mut scene = Scene { camera: Some(CameraDesc {
            kind, world: Mat4::from_rotation_translation(look_rotation(from, Vec3::new(0.5, 0.2, 0.0), Vec3::Y), from),
            near: f32::NAN, far: f32::NAN, zoom: 1.3, fov: 40.0, frustum_height: 6.0, distance: 7.0,
        }), ..Default::default() };
        scene.settings.post.push(PostDesc::Dof { focus: 5.0, aperture: 0.05, max_blur: 0.02 });
        Eye::new(&scene, sample, Some(4.0), W, H)
    }

    /// The fullscreen passes go from a pixel back to the scene with `proj`, `offset` and `world` alone.
    #[test]
    fn a_pixel_leads_back_to_what_it_shows() {
        let moved = Sample3D { active: true, jitter: [7.0, -11.5], lens: [0.8, -0.5], light: [0.0; 2] };
        for sample in [Sample3D::default(), moved] {
            for kind in [CameraKind::Perspective, CameraKind::Orthographic] {
                let eye = eye(kind, &sample);
                let [ox, oy] = eye.offset();
                for p in [Vec3::ZERO, Vec3::new(1.2, 0.7, -0.4), Vec3::new(-0.9, -0.3, 1.5)] {
                    let seen = eye.view.transform_point3(p);
                    let ndc = eye.proj.project_point3(seen);
                    let d = -seen.z;
                    let k = if eye.ortho { 1.0 } else { d };
                    let back = Vec3::new((ndc.x + ox) / eye.proj.x_axis.x * k, (ndc.y + oy) / eye.proj.y_axis.y * k, -d);
                    assert!((back - seen).length() < 1e-3, "{back} is not {seen}");
                    assert!((eye.world.transform_point3(back) - p).length() < 1e-3);
                }
            }
        }
    }
}
