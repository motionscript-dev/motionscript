//! One subframe of an averaged export frame, as a 3D scene sees it: the
//! projection shifted under a pixel, the eye moved across the lens (a thin lens
//! focused where the `dof` pass focuses) and shadow-casting lights moved across
//! their area. Averaged, these are anti-aliasing, depth of field and soft
//! shadows drawn rather than filtered. All of it lives here so the renderer
//! only asks at the three places it applies.

use glam::{Mat4, Vec3, Vec4};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sample3D {
    pub active: bool,
    /// Shift of the picture in texels, x right and y down.
    pub jitter: [f32; 2],
    /// A point on the unit lens disk.
    pub lens: [f32; 2],
    /// A point across a light's area, −1…1 on each axis.
    pub light: [f32; 2],
}

/// Shirley–Chiu: the unit square (−1…1) onto the unit disk.
fn disk(a: f32, b: f32) -> (f32, f32) {
    if a == 0.0 && b == 0.0 {
        return (0.0, 0.0);
    }
    let (r, phi) = if a.abs() > b.abs() {
        (a, std::f32::consts::FRAC_PI_4 * (b / a))
    } else {
        (b, std::f32::consts::FRAC_PI_2 - std::f32::consts::FRAC_PI_4 * (a / b))
    };
    (r * phi.cos(), r * phi.sin())
}

impl Sample3D {
    /// `proj` moved by the jitter over a `width`×`height` target.
    pub fn jitter(&self, proj: Mat4, width: u32, height: u32) -> Mat4 {
        if !self.active {
            return proj;
        }
        let shift = Vec3::new(2.0 * self.jitter[0] / width as f32, -2.0 * self.jitter[1] / height as f32, 0.0);
        Mat4::from_translation(shift) * proj
    }

    /// `view` seen from the lens point, sheared so the plane `focus` away stays put. The lens radius matches the
    /// `dof` pass's blur (`aperture · |d − focus| / d` of the height) for a projection whose `proj.y_axis.y` is `scale`.
    pub fn lens(&self, view: Mat4, scale: f32, focus: f32, aperture: f32) -> Mat4 {
        if !self.active || !(focus > 0.0) || !(aperture > 0.0) || !(scale.abs() > 0.0) {
            return view;
        }
        let radius = 2.0 * aperture * focus / scale.abs();
        let (lx, ly) = (self.lens[0] * radius, self.lens[1] * radius);
        // x' = x − lx·(1 + z/focus): the eye moves by lx, a point at z = −focus does not.
        let shear = Mat4::from_cols(
            Vec4::new(1.0, 0.0, 0.0, 0.0),
            Vec4::new(0.0, 1.0, 0.0, 0.0),
            Vec4::new(-lx / focus, -ly / focus, 1.0, 0.0),
            Vec4::new(-lx, -ly, 0.0, 1.0),
        );
        shear * view
    }

    /// Where a light at `position` aimed at `target` casts its shadow from in this sample: moved across a disk
    /// facing the target whose radius subtends an angle growing with `softness` (0…1), so the averaged shadow has a
    /// penumbra as wide as the occluder is far from what it shades.
    pub fn light(&self, position: Vec3, target: Vec3, softness: f32) -> Vec3 {
        if !self.active || !(softness > 0.0) {
            return position;
        }
        let axis = position - target;
        let distance = axis.length();
        if !(distance > 0.0) {
            return position;
        }
        let dir = axis / distance;
        let side = if dir.y.abs() < 0.99 { dir.cross(Vec3::Y) } else { dir.cross(Vec3::X) }.normalize();
        let up = side.cross(dir);
        let (u, v) = disk(self.light[0], self.light[1]);
        let radius = distance * (0.01 + 0.09 * softness.min(1.0)).tan();
        position + (side * u + up * v) * radius
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inactive_changes_nothing() {
        let s = Sample3D { jitter: [0.3, 0.2], lens: [0.5, 0.0], light: [1.0, 1.0], ..Default::default() };
        let m = Mat4::from_translation(Vec3::new(1.0, 2.0, 3.0));
        assert_eq!(s.jitter(m, 100, 100), m);
        assert_eq!(s.lens(m, 1.0, 5.0, 0.02), m);
        assert_eq!(s.light(Vec3::ONE, Vec3::ZERO, 1.0), Vec3::ONE);
    }

    #[test]
    fn the_focus_plane_stays_put_and_the_rest_moves() {
        let s = Sample3D { active: true, lens: [1.0, 0.0], ..Default::default() };
        let view = s.lens(Mat4::IDENTITY, 1.0, 4.0, 0.05);
        let on = view.transform_point3(Vec3::new(0.3, 0.1, -4.0));
        assert!((on - Vec3::new(0.3, 0.1, -4.0)).length() < 1e-5);
        let near = view.transform_point3(Vec3::new(0.0, 0.0, -2.0));
        assert!(near.x.abs() > 1e-3);
    }

    #[test]
    fn jitter_is_a_texel_shift() {
        let s = Sample3D { active: true, jitter: [0.5, 0.25], ..Default::default() };
        let p = s.jitter(Mat4::IDENTITY, 200, 100).project_point3(Vec3::ZERO);
        assert!((p.x - 0.005).abs() < 1e-6 && (p.y + 0.005).abs() < 1e-6);
    }
}
