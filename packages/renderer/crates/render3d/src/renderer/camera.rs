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

/// A scene's that sets no camera, in degrees.
const DEFAULT_FOV: f32 = 50.0;

/// What is out of focus: the distance that is sharp, and how far a blur reaches for each `|d - focus| / d`, as a share of
/// the picture's height.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Blur {
    pub(super) focus: f32,
    pub(super) reach: f32,
}

pub(super) struct Eye {
    pub(super) world: Mat4,
    pub(super) view: Mat4,
    pub(super) proj: Mat4,
    pub(super) ortho: bool,
    pub(super) blur: Option<Blur>,
}

impl Eye {
    pub(super) fn position(&self) -> Vec3 {
        self.world.w_axis.truncate()
    }

    /// `camera` over a picture of that shape, or the default one. `span` is the scene's widest side.
    pub(super) fn of(camera: Option<&CameraDesc>, span: Option<f32>, aspect: f32) -> Eye {
        let (world, proj, ortho) = match camera {
            None => {
                let eye = Vec3::new(0.0, 0.0, 5.0);
                let world = Mat4::from_rotation_translation(look_rotation(eye, Vec3::ZERO, Vec3::Y), eye);
                (world, perspective_reversed(DEFAULT_FOV.to_radians(), aspect, 0.01, f32::INFINITY), false)
            }
            Some(c) => {
                let (near, far) = if !c.near.is_nan() && !c.far.is_nan() {
                    (c.near, c.far)
                } else {
                    // Followed from the scene alone, so that one a hundredth the size is drawn the same.
                    let span = span.filter(|s| *s > 0.0);
                    let distance = if c.distance > 0.0 { c.distance } else { span.unwrap_or(5.0) * 2.0 };
                    let reach = span.unwrap_or(0.0).max(distance);
                    (
                        // Depth is as fine from nearer on: only its far end takes from it.
                        if c.near.is_nan() { reach.min(distance * 10.0) / 1000.0 } else { c.near },
                        if c.far.is_nan() { reach * 10.0 } else { c.far },
                    )
                };
                match c.kind {
                    CameraKind::Perspective => {
                        // A derived far plane only guards against clipping, and
                        // any finite one costs depth precision (~10x at reach·10).
                        let far = if c.far.is_nan() { f32::INFINITY } else { far };
                        (c.world, perspective_reversed(c.fov(aspect), aspect, near, far), false)
                    }
                    CameraKind::Orthographic => {
                        let hh = c.frustum_height / 2.0;
                        let hw = hh * aspect;
                        (c.world, orthographic_reversed(-hw, hw, -hh, hh, near, far), true)
                    }
                }
            }
        };
        let view = world.inverse();
        let blur = camera.and_then(|c| {
            let focus = match c.focus {
                Focus::At(distance) => distance,
                Focus::On(point) => -view.transform_point3(point).z,
            };
            c.blur(aspect, focus).map(|reach| Blur { focus, reach })
        });
        Eye { world, view, proj, ortho, blur }
    }

    /// The scene's camera as this sample sees through it, over a `width`x`height` picture.
    pub(super) fn new(scene: &Scene, sample: &crate::sample::Sample3D, span: Option<f32>, width: u32, height: u32) -> Eye {
        Eye::sampled(scene.camera.as_ref(), sample, span, width, height)
    }

    pub(super) fn sampled(camera: Option<&CameraDesc>, sample: &crate::sample::Sample3D, span: Option<f32>, width: u32, height: u32) -> Eye {
        let Eye { view, proj, ortho, blur, .. } = Eye::of(camera, span, width as f32 / height as f32);
        let view = blur.map_or(view, |b| sample.lens(view, proj.y_axis.y, b.focus, b.reach));
        let proj = sample.jitter(proj, width, height);
        Eye { world: view.inverse(), view, proj, ortho, blur }
    }

    /// The pixels a box can show in (x, y, width, height), `past` more on each side; `None` when it reaches behind the eye.
    pub(super) fn area(&self, (lo, hi): (Vec3, Vec3), past: f32, width: u32, height: u32) -> Option<[u32; 4]> {
        let to_clip = self.proj * self.view;
        let size = Vec2::new(width as f32, height as f32);
        let (mut from, mut to) = (Vec2::INFINITY, Vec2::NEG_INFINITY);
        for c in 0..8 {
            let corner = Vec3::select(BVec3::new(c & 1 == 0, c & 2 == 0, c & 4 == 0), lo, hi);
            let clip = to_clip * corner.extend(1.0);
            let at = Vec2::new(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5) * size;
            if !(clip.w > 1e-4) || !at.is_finite() {
                return None;
            }
            (from, to) = (from.min(at), to.max(at));
        }
        // One for what is a pixel wide, and one for rounding.
        let past = past.ceil() + 2.0;
        let from = (from.floor() - past).clamp(Vec2::ZERO, size);
        let to = (to.ceil() + past).clamp(from, size);
        Some([from.x as u32, from.y as u32, (to.x - from.x) as u32, (to.y - from.y) as u32])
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
        let scene = Scene { camera: Some(CameraDesc {
            kind, world: Mat4::from_rotation_translation(look_rotation(from, Vec3::new(0.5, 0.2, 0.0), Vec3::Y), from),
            near: f32::NAN, far: f32::NAN, fov: 31.0, lens: 50.0, sensor: 36.0, f_stop: 0.1, focus: Focus::At(5.0), frustum_height: 4.6, distance: 7.0,
        }), ..Default::default() };
        Eye::new(&scene, sample, Some(4.0), W, H)
    }

    #[test]
    fn a_box_shows_inside_its_area() {
        let eye = eye(CameraKind::Perspective, &Sample3D::default());
        let (lo, hi) = (Vec3::new(-0.6, -0.4, -0.5), Vec3::new(0.7, 0.3, 0.6));
        let [x, y, w, h] = eye.area((lo, hi), 0.0, W, H).unwrap();
        assert!(w * h < W * H / 4 && x > 0 && y > 0, "{x} {y} {w} {h}");
        assert_eq!(eye.area((lo, hi), 9.5, W, H).unwrap(), [x - 10, y - 10, w + 20, h + 20]);
        for p in [lo, hi, Vec3::new(lo.x, hi.y, lo.z), (lo + hi) / 2.0] {
            let at = eye.proj.project_point3(eye.view.transform_point3(p));
            let at = ((at.x * 0.5 + 0.5) * W as f32, (0.5 - at.y * 0.5) * H as f32);
            assert!(at.0 > x as f32 && at.0 < (x + w) as f32 && at.1 > y as f32 && at.1 < (y + h) as f32);
        }
        let past = Vec3::new(500.0, 0.0, 0.0);
        assert!(eye.area((lo + past, hi + past), 0.0, W, H).is_none_or(|[_, _, w, h]| w * h == 0));
        assert_eq!(eye.area((Vec3::splat(-50.0), Vec3::splat(50.0)), 0.0, W, H), None);
        assert_eq!(eye.area((lo, Vec3::splat(f32::NAN)), 0.0, W, H), None);
    }

    /// The fullscreen passes go from a pixel back to the scene with `proj`, `offset` and `world` alone.
    #[test]
    fn a_pixel_leads_back_to_what_it_shows() {
        let moved = Sample3D { active: true, jitter: [7.0, -11.5], lens: [0.8, -0.5], light: [0.0; 2], part: 0.25, boxes: false };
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
