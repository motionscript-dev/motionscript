//! Colours and turns as three.js has them.

use super::*;

pub fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

pub(crate) fn linear_rgb(c: Vec4) -> Vec3 {
    Vec3::new(srgb_to_linear(c.x), srgb_to_linear(c.y), srgb_to_linear(c.z))
}

/// three's `Quaternion.setFromEuler`: order "ABC" composes qA·qB·qC.
/// `turned` for many one after another: most of a crowd is turned alike about one axis or two, and those are worked out once.
#[derive(Default)]
pub(super) struct Turning {
    by: Vec3,
    x: Quat,
    y: Quat,
    xy: Quat,
    z: Quat,
}

impl Turning {
    pub(super) fn by(&mut self, by: Vec3) -> Quat {
        let d = std::f32::consts::PI / 180.0;
        let (x, y) = (by.x != self.by.x, by.y != self.by.y);
        if x {
            self.x = Quat::from_rotation_x(by.x * d);
        }
        if y {
            self.y = Quat::from_rotation_y(by.y * d);
        }
        if x || y {
            self.xy = self.x * self.y;
        }
        if by.z != self.by.z {
            self.z = Quat::from_rotation_z(by.z * d);
        }
        self.by = by;
        self.xy * self.z
    }
}

/// By degrees about x, y and z.
pub(super) fn turned(by: Vec3, order: u32) -> Quat {
    let d = std::f32::consts::PI / 180.0;
    euler_quat(by.x * d, by.y * d, by.z * d, order)
}

pub fn euler_quat(x: f32, y: f32, z: f32, order: u32) -> Quat {
    let (qx, qy, qz) = (Quat::from_rotation_x(x), Quat::from_rotation_y(y), Quat::from_rotation_z(z));
    match order {
        1 => qy * qx * qz, // YXZ
        2 => qz * qx * qy, // ZXY
        3 => qz * qy * qx, // ZYX
        4 => qy * qz * qx, // YZX
        5 => qx * qz * qy, // XZY
        _ => qx * qy * qz, // XYZ
    }
}

/// three's `Matrix4.lookAt(eye, target, up)` rotation (+Z points from
/// target to eye).
pub fn look_rotation(eye: Vec3, target: Vec3, up: Vec3) -> Quat {
    let mut z = eye - target;
    if z.length_squared() == 0.0 {
        z.z = 1.0;
    }
    z = z.normalize();
    let mut x = up.cross(z);
    if x.length_squared() == 0.0 {
        if up.z.abs() == 1.0 {
            z.x += 0.0001;
        } else {
            z.z += 0.0001;
        }
        z = z.normalize();
        x = up.cross(z);
    }
    x = x.normalize();
    let y = z.cross(x);
    Quat::from_mat3(&Mat3::from_cols(x, y, z)).normalize()
}

/// How much of what a matt surface sees a `width` x `height` rectangle is, square on and `away` from it: its light there
/// is this times the rectangle's own.
pub fn rectangle_share(width: f32, height: f32, away: f32) -> f32 {
    let (x, y) = (width * 0.5 / away.max(1e-6), height * 0.5 / away.max(1e-6));
    let (sx, sy) = ((1.0 + x * x).sqrt(), (1.0 + y * y).sqrt());
    std::f32::consts::FRAC_2_PI * (x / sx * (y / sx).atan() + y / sy * (x / sy).atan())
}

pub(super) fn rotation_of(m: &Mat4) -> Quat {
    let c = |v: Vec4| {
        let v = v.truncate();
        let l = v.length();
        if l > 0.0 { v / l } else { v }
    };
    Quat::from_mat3(&Mat3::from_cols(c(m.x_axis), c(m.y_axis), c(m.z_axis))).normalize()
}
