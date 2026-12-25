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
    /// Only the soft boxes are sampled, and the grain of indirect light: all else is drawn as in a frame drawn once.
    pub boxes: bool,
    /// Shift of the picture in texels, x right and y down.
    pub jitter: [f32; 2],
    /// A point on the unit lens disk.
    pub lens: [f32; 2],
    /// A point across a light's area, −1…1 on each axis.
    pub light: [f32; 2],
    /// How much of a light's width and height each sample stands for.
    pub part: f32,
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
    /// Whether the picture, the lens and every light are sampled.
    pub fn whole(&self) -> bool {
        self.active && !self.boxes
    }

    /// `proj` moved by the jitter over a `width`×`height` target.
    pub fn jitter(&self, proj: Mat4, width: u32, height: u32) -> Mat4 {
        if !self.whole() {
            return proj;
        }
        let shift = Vec3::new(2.0 * self.jitter[0] / width as f32, -2.0 * self.jitter[1] / height as f32, 0.0);
        Mat4::from_translation(shift) * proj
    }

    /// `view` seen from the lens point, sheared so the plane `focus` away stays put. The lens radius matches the
    /// `dof` pass's blur (`aperture · |d − focus| / d` of the height) for a projection whose `proj.y_axis.y` is `scale`.
    pub fn lens(&self, view: Mat4, scale: f32, focus: f32, aperture: f32) -> Mat4 {
        if !self.whole() || !(focus > 0.0) || !(aperture > 0.0) || !(scale.abs() > 0.0) {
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

    /// The way to the part of a sun this sample's shadow is cast from: `to_light` is the way to its middle, `spread` half
    /// the angle it is wide.
    pub fn sun(&self, to_light: Vec3, spread: f32) -> Vec3 {
        if !self.whole() || !(spread > 0.0) {
            return to_light;
        }
        (to_light + self.across(to_light) * spread.tan()).normalize_or_zero()
    }

    /// The part of a lamp at `position` this sample's shadow is cast from. A spot, `facing` the light's way back, is a disk; a bare
    /// lamp looks like one from every side.
    pub fn lamp(&self, position: Vec3, radius: f32, facing: Option<Vec3>) -> Vec3 {
        if !self.whole() || !(radius > 0.0) {
            return position;
        }
        position + radius * facing.map_or_else(|| self.ball(), |way| self.across(way))
    }

    /// The part of a soft box this sample's shadow is cast from, and how many times as much of the samples it gets as an even
    /// share: `position` is its middle, and the rest half its sides. Where it goes through a floor or a wall, `hidden` says what
    /// is behind that: it sends nothing there, so those samples go to the points across the middle.
    pub fn panel(&self, position: Vec3, half_width: Vec3, half_height: Vec3, hidden: impl Fn(Vec3) -> bool) -> (Vec3, f32) {
        if !self.active {
            return (position, 1.0);
        }
        let off = half_width * self.light[0] + half_height * self.light[1];
        match (hidden(position + off), hidden(position - off)) {
            (true, false) => (position - off, 2.0),
            (false, true) => (position + off, 2.0),
            _ => (position + off, 1.0),
        }
    }

    /// A point on the unit disk that faces `way`.
    fn across(&self, way: Vec3) -> Vec3 {
        let (side, up) = way.any_orthonormal_pair();
        let (u, v) = disk(self.light[0], self.light[1]);
        side * u + up * v
    }

    /// A point in the unit ball, thicker towards its skin (1/√(1−r²)), so that it lies evenly over a disk from every side. The lens's
    /// point is a third number: how much of the lens is nearer to its middle.
    fn ball(&self) -> Vec3 {
        let share = (self.lens[0] * self.lens[0] + self.lens[1] * self.lens[1]).min(1.0);
        let mut turn = share.sqrt() * std::f32::consts::FRAC_PI_2;
        for _ in 0..6 {
            let off = turn - turn.sin() * turn.cos() - share * std::f32::consts::FRAC_PI_2;
            turn = (turn - off / (2.0 * turn.sin().powi(2)).max(1e-3)).clamp(0.0, std::f32::consts::FRAC_PI_2);
        }
        let (z, around) = (self.light[0], self.light[1] * std::f32::consts::PI);
        let flat = (1.0 - z * z).max(0.0).sqrt();
        Vec3::new(flat * around.cos(), z, flat * around.sin()) * turn.sin()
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
        assert_eq!(s.sun(Vec3::Y, 0.1), Vec3::Y);
        assert_eq!(s.lamp(Vec3::ONE, 0.5, None), Vec3::ONE);
    }

    #[test]
    fn a_soft_box_sends_nothing_from_inside_a_wall() {
        let s = Sample3D { active: true, light: [0.5, -0.8], ..Default::default() };
        let (at, x, y) = (Vec3::new(0.0, 1.0, 0.0), Vec3::X, Vec3::Y * 2.0);
        assert_eq!(s.panel(at, x, y, |_| false), (Vec3::new(0.5, -0.6, 0.0), 1.0));
        // Under a floor at 0: across the middle, for both.
        assert_eq!(s.panel(at, x, y, |p| p.y < 0.0), (Vec3::new(-0.5, 2.6, 0.0), 2.0));
        // The other of the two stays, and counts twice.
        assert_eq!(s.panel(at, x, y, |p| p.y > 2.0), (Vec3::new(0.5, -0.6, 0.0), 2.0));
        assert_eq!(Sample3D::default().panel(at, x, y, |_| true), (at, 1.0));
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
    fn a_lamp_is_as_wide_from_every_side() {
        // The share of a disk within half its radius is a quarter.
        let mut within = [0.0f32; 3];
        const N: usize = 4096;
        for i in 0..N {
            let at = |step: f64| (0.5 + (i + 1) as f64 * step).fract() as f32;
            let lens = at(0.8191725134).sqrt();
            let s = Sample3D { active: true, light: [2.0 * at(0.6710436067) - 1.0, 2.0 * at(0.5497004779) - 1.0], lens: [lens, 0.0], ..Default::default() };
            let p = s.lamp(Vec3::ZERO, 1.0, None).to_array();
            assert!(Vec3::from_array(p).length() <= 1.0001);
            for (axis, count) in within.iter_mut().enumerate() {
                let (a, b) = (p[(axis + 1) % 3], p[(axis + 2) % 3]);
                *count += (a * a + b * b < 0.25) as u32 as f32 / N as f32;
            }
        }
        assert!(within.iter().all(|w| (w - 0.25).abs() < 0.02), "{within:?}");
    }

    #[test]
    fn soft_boxes_alone_move_nothing_else() {
        let s = Sample3D { active: true, boxes: true, jitter: [0.5, 0.25], lens: [1.0, 0.0], light: [0.5, -0.5], part: 0.25 };
        assert_eq!(s.jitter(Mat4::IDENTITY, 200, 100), Mat4::IDENTITY);
        assert_eq!(s.lens(Mat4::IDENTITY, 1.0, 4.0, 0.05), Mat4::IDENTITY);
        assert_eq!((s.sun(Vec3::Y, 0.1), s.lamp(Vec3::X, 1.0, None)), (Vec3::Y, Vec3::X));
        assert_eq!(s.panel(Vec3::ZERO, Vec3::X, Vec3::Z, |_| false), (Vec3::new(0.5, 0.0, -0.5), 1.0));
    }

    #[test]
    fn jitter_is_a_texel_shift() {
        let s = Sample3D { active: true, jitter: [0.5, 0.25], ..Default::default() };
        let p = s.jitter(Mat4::IDENTITY, 200, 100).project_point3(Vec3::ZERO);
        assert!((p.x - 0.005).abs() < 1e-6 && (p.y + 0.005).abs() < 1e-6);
    }
}
