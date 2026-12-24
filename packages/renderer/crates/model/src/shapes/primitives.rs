//! Today's primitives, with the renderer's vertex order, UVs and winding, and with what they left open closed after.

use super::curve::{Curve, carry};
use super::{Source, Turn, face, outline};
use crate::math::*;

fn grid(m: &mut Source, base: u32, columns: u32, rows: u32) {
    for y in 0..rows {
        for x in 0..columns {
            let a = base + x + (columns + 1) * y;
            let b = a + columns + 1;
            m.tri(a, b, a + 1);
            m.tri(b, b + 1, a + 1);
        }
    }
}

pub fn cuboid(size: D3, segments: [u32; 3]) -> Source {
    let mut m = Source::default();
    // Axes u, v, w, the signs of u and v, the side of w, and the face.
    for (u, v, w, su, sv, side, f) in [
        (2, 1, 0, -1.0, -1.0, 1.0, face::RIGHT),
        (2, 1, 0, 1.0, -1.0, -1.0, face::LEFT),
        (0, 2, 1, 1.0, 1.0, 1.0, face::TOP),
        (0, 2, 1, 1.0, -1.0, -1.0, face::BOTTOM),
        (0, 1, 2, 1.0, -1.0, 1.0, face::FRONT),
        (0, 1, 2, -1.0, -1.0, -1.0, face::BACK),
    ] {
        m.face(f);
        let (gx, gy) = (segments[u], segments[v]);
        let base = m.positions.len() as u32;
        let mut n = [0.0; 3];
        n[w] = side;
        for iy in 0..=gy {
            for ix in 0..=gx {
                let (s, t) = (ix as f64 / gx as f64, iy as f64 / gy as f64);
                let mut p = [0.0; 3];
                p[u] = (s - 0.5) * size[u] * su;
                p[v] = (t - 0.5) * size[v] * sv;
                p[w] = size[w] / 2.0 * side;
                m.push(p, n, [s, 1.0 - t]);
            }
        }
        grid(&mut m, base, gx, gy);
    }
    m
}

/// Six flat faces, twelve quarter cylinders and eight corners of a ball. Its uvs lie as `cuboid`'s: a rounding takes
/// those of the side it faces most, a triangle at a time, so that none is stretched between two.
pub fn rounded_box(size: D3, radius: f64, segments: [u32; 3]) -> Source {
    let half = size.map(|s| s / 2.0);
    let widest = half[0].max(half[1]).max(half[2]);
    let radius = radius.min(half[0]).min(half[1]).min(half[2]);
    let inner = half.map(|h| h - radius);
    let arc = ((radius / widest * 40.0 + 0.5).floor() as u32).clamp(3, 16);
    let mut m = Source::default();
    // The axes of u and v on the sides across x, y and z, and which way u or v runs on the near and the far one.
    let uv = |p: D3, axis: usize, far: bool| {
        let at = |k: usize, along: bool| 0.5 + p[k] / size[k] * if along { 1.0 } else { -1.0 };
        match axis {
            0 => [at(2, !far), at(1, true)],
            1 => [at(0, true), at(2, !far)],
            _ => [at(0, far), at(1, true)],
        }
    };
    let mut patch = |f: u8, us: u32, vs: u32, at: &dyn Fn(f64, f64) -> (D3, D3)| {
        m.face(f);
        let corners: Vec<(D3, D3)> = (0..=vs).flat_map(|v| (0..=us).map(move |u| (u, v))).map(|(u, v)| at(u as f64 / us as f64, v as f64 / vs as f64)).collect();
        // What each corner became on each side.
        let mut made = vec![[None; 6]; corners.len()];
        for v in 0..vs {
            for u in 0..us {
                let a = (v * (us + 1) + u) as usize;
                let below = a + us as usize + 1;
                for t in [[a, below, a + 1], [a + 1, below, below + 1]] {
                    let [(p, k), (q, l), (r, n)] = t.map(|i| corners[i]);
                    let out = cross(sub(q, p), sub(r, p));
                    if len(out) < 1e-10 * widest * widest {
                        continue;
                    }
                    let faces = add(add(k, l), n);
                    let most = faces.map(f64::abs);
                    let axis = if most[0] >= most[1] && most[0] >= most[2] { 0 } else if most[1] >= most[2] { 1 } else { 2 };
                    let far = faces[axis] >= 0.0;
                    let [p, q, r] = t.map(|i| {
                        let (at, n) = corners[i];
                        *made[i][axis * 2 + far as usize].get_or_insert_with(|| m.push(at, n, uv(at, axis, far)))
                    });
                    if dot(out, k) >= 0.0 { m.tri(p, q, r) } else { m.tri(p, r, q) }
                }
            }
        }
    };
    let mix = |r: f64, t: f64| -r + 2.0 * r * t;
    let faces = [face::LEFT, face::RIGHT, face::BOTTOM, face::TOP, face::BACK, face::FRONT];
    for axis in 0..3 {
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        for (k, sign) in [-1.0, 1.0].into_iter().enumerate() {
            patch(faces[axis * 2 + k], segments[u], segments[v], &|a, b| {
                let (mut p, mut n) = ([0.0; 3], [0.0; 3]);
                p[axis] = sign * half[axis];
                p[u] = mix(inner[u], a);
                p[v] = mix(inner[v], b);
                n[axis] = sign;
                (p, n)
            });
        }
    }
    let quarter = |t: f64| sin_cos_deg(t * 90.0);
    for axis in 0..3 {
        let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
        for sa in [-1.0, 1.0] {
            for sb in [-1.0, 1.0] {
                patch(face::ROUND, arc, segments[axis], &|t, s| {
                    let (sin, cos) = quarter(t);
                    let (mut p, mut n) = ([0.0; 3], [0.0; 3]);
                    (n[a], n[b]) = (sa * cos, sb * sin);
                    p[a] = sa * inner[a] + radius * n[a];
                    p[b] = sb * inner[b] + radius * n[b];
                    p[axis] = mix(inner[axis], s);
                    (p, n)
                });
            }
        }
    }
    for i in 0..8 {
        let sign = [i & 4, i & 2, i & 1].map(|b| if b == 0 { -1.0 } else { 1.0 });
        patch(face::ROUND, arc, arc, &|u, v| {
            let ((sp, cp), (sa, ca)) = (quarter(u), quarter(v));
            let n = [sign[0] * sp * ca, sign[1] * cp, sign[2] * sp * sa];
            ([0, 1, 2].map(|k| sign[k] * inner[k] + radius * n[k]), n)
        });
    }
    m
}

/// Closes a turned profile, given as distance from the axis and height: discs where its ends stand off the axis, if
/// asked for, and the two sides of a partial turn. `place` puts a profile point at an angle.
fn close_turned(m: &mut Source, profile: &[D2], (start, sweep): (f64, f64), columns: u32, discs: bool, place: &dyn Fn(D2, f64) -> D3) -> Result<(), String> {
    let mut loop_: Vec<D2> = Vec::with_capacity(profile.len() + 2);
    let far = profile.iter().map(|p| p[0].abs() + p[1].abs()).fold(0.0, f64::max);
    let eps = far * 1e-9;
    let (first, last) = (profile[0], profile[profile.len() - 1]);
    let is_loop = dist2(first, last) <= eps;
    let axis = if is_loop { vec![] } else { vec![[0.0, last[1]], [0.0, first[1]]] };
    for p in profile.iter().copied().chain(axis) {
        if loop_.last().is_none_or(|l| dist2(*l, p) > eps) {
            loop_.push(p);
        }
    }
    while loop_.len() > 1 && dist2(loop_[0], loop_[loop_.len() - 1]) <= eps {
        loop_.pop();
    }
    if loop_.len() < 3 {
        return Ok(());
    }
    let counter = outline::area(&loop_) > 0.0;
    if discs && !is_loop {
        for (p, up) in [(first, !counter), (last, counter)] {
            if p[0] <= eps {
                continue;
            }
            let at = place([0.0, p[1]], start);
            let above = place([0.0, p[1] + far], start);
            let mut points = vec![at];
            points.extend((0..=columns).map(|i| place(p, start + sweep * i as f64 / columns as f64)));
            let uvs: Vec<D2> = (0..points.len()).map(|i| if i == 0 { [0.5, 0.5] } else {
                let (s, c) = sin_cos(start + sweep * (i - 1) as f64 / columns as f64);
                [c * 0.5 + 0.5, s * 0.5 + 0.5]
            }).collect();
            let tris: Vec<[u32; 3]> = (1..=columns).map(|i| [0, i, i + 1]).collect();
            m.flat(if up { face::TOP } else { face::BOTTOM }, &points, &uvs, &tris, mul(sub(above, at), if up { 1.0 } else { -1.0 }));
        }
    }
    if sweep.abs() < TAU {
        if !counter {
            loop_.reverse();
        }
        let sides = outline::enclosed(loop_.clone())?;
        let out = loop_.iter().copied().fold([0.0, 0.0], |a, b| if b[0] > a[0] { b } else { a });
        for (f, angle, way) in [(face::START, start, -1.0), (face::END, start + sweep, 1.0)] {
            let ahead = sub(place(out, angle + 1e-3 * sweep.signum()), place(out, angle));
            for (rings, tris) in &sides {
                let flat: Vec<D2> = rings.iter().flatten().copied().collect();
                let points: Vec<D3> = flat.iter().map(|p| place(*p, angle)).collect();
                m.flat(f, &points, &flat, tris, mul(ahead, way));
            }
        }
    }
    Ok(())
}

pub fn sphere(radius: D3, [ws, hs]: [u32; 2], turn: Turn, latitude: Turn, capped: bool) -> Result<Source, String> {
    let (phi, phi_len) = turn.rad();
    let theta = latitude.start * (PI / 180.0);
    let theta_end = if latitude.start + latitude.sweep >= 180.0 { PI } else { (latitude.start + latitude.sweep) * (PI / 180.0) };
    let polar = |iy: u32| match iy {
        0 => theta,
        _ if iy == hs => theta_end,
        _ => theta + (theta_end - theta) * iy as f64 / hs as f64,
    };
    // The poles exactly, or their triangles would not close.
    let ring = |a: f64| if a >= PI { (0.0, -1.0) } else { sin_cos(a) };
    let place = |[r, y]: D2, a: f64| {
        let (s, c) = sin_cos(a);
        [-radius[0] * c * r, radius[1] * y, radius[2] * s * r]
    };
    let mut m = Source::default();
    m.face(face::SIDE);
    for iy in 0..=hs {
        let v = iy as f64 / hs as f64;
        let off = if iy == 0 && theta == 0.0 { 0.5 } else if iy == hs && theta_end == PI { -0.5 } else { 0.0 } / ws as f64;
        let (sin, cos) = ring(polar(iy));
        for ix in 0..=ws {
            let u = ix as f64 / ws as f64;
            let p = place([sin, cos], phi + u * phi_len);
            m.push(p, unit([0, 1, 2].map(|k| p[k] / (radius[k] * radius[k]))), [u + off, 1.0 - v]);
        }
    }
    for iy in 0..hs {
        for x in 0..ws {
            let b = iy * (ws + 1) + x;
            let (a, c) = (b + 1, b + ws + 1);
            if iy != 0 || theta > 0.0 {
                m.tri(a, b, c + 1);
            }
            if iy != hs - 1 || theta_end < PI {
                m.tri(b, c, c + 1);
            }
        }
    }
    if capped {
        let profile: Vec<D2> = (0..=hs).map(|i| ring(polar(i)).into()).collect();
        close_turned(&mut m, &profile, (phi, phi_len), ws, true, &place)?;
    }
    Ok(m)
}

pub fn cylinder(top: f64, bottom: f64, height: f64, [radial, rows]: [u32; 2], turn: Turn, capped: bool) -> Result<Source, String> {
    let (start, sweep) = turn.rad();
    let half = height / 2.0;
    let slope = (bottom - top) / height;
    let place = |[r, y]: D2, a: f64| {
        let (s, c) = sin_cos(a);
        [r * s, y, r * c]
    };
    let row = |v: f64| [v * (bottom - top) + top, half - v * height];
    let mut m = Source::default();
    m.face(face::SIDE);
    for y in 0..=rows {
        let v = y as f64 / rows as f64;
        for x in 0..=radial {
            let u = x as f64 / radial as f64;
            let a = start + u * sweep;
            m.push(place(row(v), a), unit(place([1.0, slope], a)), [u, 1.0 - v]);
        }
    }
    for x in 0..radial {
        for y in 0..rows {
            let a = y * (radial + 1) + x;
            let b = a + radial + 1;
            if top > 0.0 || y != 0 {
                m.tri(a, b, a + 1);
            }
            if bottom > 0.0 || y != rows - 1 {
                m.tri(b, b + 1, a + 1);
            }
        }
    }
    if capped {
        for (r, sign, f) in [(top, 1.0, face::TOP), (bottom, -1.0, face::BOTTOM)] {
            if r <= 0.0 {
                continue;
            }
            m.face(f);
            let center = m.positions.len() as u32;
            for _ in 0..radial {
                m.push([0.0, half * sign, 0.0], [0.0, sign, 0.0], [0.5, 0.5]);
            }
            for x in 0..=radial {
                let a = start + x as f64 / radial as f64 * sweep;
                let (s, c) = sin_cos(a);
                m.push(place([r, half * sign], a), [0.0, sign, 0.0], [c * 0.5 + 0.5, s * 0.5 * sign + 0.5]);
            }
            for x in 0..radial {
                let i = center + radial + x;
                if sign > 0.0 { m.tri(i, i + 1, center + x) } else { m.tri(i + 1, i, center + x) }
            }
        }
        if !turn.is_full() {
            let profile: Vec<D2> = (0..=rows).rev().map(|y| row(y as f64 / rows as f64)).collect();
            close_turned(&mut m, &profile, (start, sweep), radial, false, &place)?;
        }
    }
    Ok(m)
}

pub fn torus(radius: f64, tube: f64, [rs, ts]: [u32; 2], turn: Turn, capped: bool) -> Result<Source, String> {
    let (start, arc) = turn.rad();
    let place = |[r, z]: D2, a: f64| {
        let (s, c) = sin_cos(a);
        [r * c, r * s, z]
    };
    let mut m = Source::default();
    m.face(face::SIDE);
    let mut profile = Vec::new();
    for j in 0..=rs {
        let v = j as f64 / rs as f64;
        let (s, c) = sin_cos(v * TAU);
        profile.push([radius + tube * c, tube * s]);
        for i in 0..=ts {
            let u = i as f64 / ts as f64;
            let a = start + u * arc;
            m.push(place(profile[j as usize], a), place([c, s], a), [u, v]);
        }
    }
    for j in 1..=rs {
        for i in 1..=ts {
            let a = (ts + 1) * j + i - 1;
            let b = (ts + 1) * (j - 1) + i - 1;
            m.tri(a, b, a + 1);
            m.tri(b, b + 1, a + 1);
        }
    }
    if capped && !turn.is_full() {
        close_turned(&mut m, &profile, (start, arc), ts, false, &place)?;
    }
    Ok(m)
}

pub fn torus_knot(radius: f64, tube: f64, [ts, rs]: [u32; 2], [p, q]: D2) -> Source {
    let curve = |u: f64| {
        let ((su, cu), (sq, cq)) = (sin_cos(u), sin_cos(q / p * u));
        [radius * (2.0 + cq) * 0.5 * cu, radius * (2.0 + cq) * su * 0.5, radius * sq * 0.5]
    };
    let mut m = Source::default();
    m.face(face::SIDE);
    for i in 0..=ts {
        let u = i as f64 / ts as f64;
        let a = (i % ts) as f64 / ts as f64 * p * TAU;
        let (p1, p2) = (curve(a), curve(a + 0.01));
        let t = sub(p2, p1);
        let b = cross(t, add(p2, p1));
        let n = unit(cross(b, t));
        let b = unit(b);
        for j in 0..=rs {
            let v = j as f64 / rs as f64;
            let (s, c) = sin_cos(v * TAU);
            let out = add(mul(n, -c), mul(b, s));
            m.push(add(p1, mul(out, tube)), out, [u, v]);
        }
    }
    for j in 0..ts {
        for i in 0..rs {
            let a = (rs + 1) * j + i;
            let b = a + rs + 1;
            m.tri(a, b, a + 1);
            m.tri(b, b + 1, a + 1);
        }
    }
    m
}

pub fn circle(radius: f64, n: u32, turn: Turn) -> Source {
    let (start, sweep) = turn.rad();
    let mut m = Source::default();
    m.face(face::FRONT);
    m.push([0.0; 3], [0.0, 0.0, 1.0], [0.5, 0.5]);
    for i in 0..=n {
        let (s, c) = sin_cos(start + i as f64 / n as f64 * sweep);
        m.push([radius * c, radius * s, 0.0], [0.0, 0.0, 1.0], [(c + 1.0) / 2.0, (s + 1.0) / 2.0]);
    }
    (1..=n).for_each(|i| m.tri(i, i + 1, 0));
    m
}

pub fn ring(inner: f64, outer: f64, [ts, ps]: [u32; 2], turn: Turn) -> Source {
    let (start, sweep) = turn.rad();
    let mut m = Source::default();
    m.face(face::FRONT);
    for j in 0..=ps {
        let r = inner + (outer - inner) * j as f64 / ps as f64;
        for i in 0..=ts {
            let (s, c) = sin_cos(start + i as f64 / ts as f64 * sweep);
            m.push([r * c, r * s, 0.0], [0.0, 0.0, 1.0], [(r * c / outer + 1.0) / 2.0, (r * s / outer + 1.0) / 2.0]);
        }
    }
    grid(&mut m, 0, ts, ps);
    m
}

pub fn plane(size: D2, [gx, gy]: [u32; 2]) -> Source {
    let mut m = Source::default();
    m.face(face::FRONT);
    for iy in 0..=gy {
        for ix in 0..=gx {
            let (u, v) = (ix as f64 / gx as f64, iy as f64 / gy as f64);
            m.push([(u - 0.5) * size[0], (0.5 - v) * size[1], 0.0], [0.0, 0.0, 1.0], [u, 1.0 - v]);
        }
    }
    grid(&mut m, 0, gx, gy);
    m
}

pub fn capsule(radius: f64, height: f64, [radial, cap]: [u32; 2]) -> Source {
    let half = height / 2.0;
    let arc = FRAC_PI_2 * radius;
    let total = 2.0 * arc + height;
    let rows = cap * 2 + 1;
    let mut m = Source::default();
    m.face(face::SIDE);
    for iy in 0..=rows {
        // Height, distance from the axis, the normal's height, and how far along the outline.
        let (y, r, ny, along) = if iy <= cap {
            let s = iy as f64 / cap as f64;
            let (sin, cos) = sin_cos_deg(s * 90.0);
            (-half - radius * cos, sin, -cos, s * arc)
        } else {
            let s = (iy - cap - 1) as f64 / cap as f64;
            let (sin, cos) = sin_cos_deg(s * 90.0);
            (half + radius * sin, cos, sin, arc + height + s * arc)
        };
        let off = if iy == 0 { 0.5 } else if iy == rows { -0.5 } else { 0.0 } / radial as f64;
        for ix in 0..=radial {
            let u = ix as f64 / radial as f64;
            let (s, c) = sin_cos(u * TAU);
            m.push([-radius * r * c, y, radius * r * s], [-r * c, ny, r * s], [u + off, along / total]);
        }
    }
    for iy in 0..rows {
        for x in 0..radial {
            let a = iy * (radial + 1) + x;
            let b = a + radial + 1;
            m.tri(a, a + 1, b);
            m.tri(a + 1, b + 1, b);
        }
    }
    m
}

pub fn polyhedron(shape: u32, radius: f64, detail: u32) -> Source {
    let t = (1.0 + 5f64.sqrt()) / 2.0;
    let r = 1.0 / t;
    let (verts, idx): (Vec<f64>, Vec<u32>) = match shape {
        0 => (vec![1., 1., 1., -1., -1., 1., -1., 1., -1., 1., -1., -1.], vec![2, 1, 0, 0, 3, 2, 1, 3, 0, 2, 3, 1]),
        1 => (
            vec![1., 0., 0., -1., 0., 0., 0., 1., 0., 0., -1., 0., 0., 0., 1., 0., 0., -1.],
            vec![0, 2, 4, 0, 4, 3, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 3, 1, 3, 4, 1, 4, 2],
        ),
        3 => (
            vec![
                -1., -1., -1., -1., -1., 1., -1., 1., -1., -1., 1., 1., 1., -1., -1., 1., -1., 1., 1., 1., -1., 1., 1., 1., 0., -r, -t, 0., -r,
                t, 0., r, -t, 0., r, t, -r, -t, 0., -r, t, 0., r, -t, 0., r, t, 0., -t, 0., -r, t, 0., -r, -t, 0., r, t, 0., r,
            ],
            vec![
                3, 11, 7, 3, 7, 15, 3, 15, 13, 7, 19, 17, 7, 17, 6, 7, 6, 15, 17, 4, 8, 17, 8, 10, 17, 10, 6, 8, 0, 16, 8, 16, 2, 8, 2, 10, 0,
                12, 1, 0, 1, 18, 0, 18, 16, 6, 10, 2, 6, 2, 13, 6, 13, 15, 2, 16, 18, 2, 18, 3, 2, 3, 13, 18, 1, 9, 18, 9, 11, 18, 11, 3, 4,
                14, 12, 4, 12, 0, 4, 0, 8, 11, 9, 5, 11, 5, 19, 11, 19, 7, 19, 5, 14, 19, 14, 4, 19, 4, 17, 1, 12, 14, 1, 14, 5, 1, 5, 9,
            ],
        ),
        _ => (
            vec![
                -1., t, 0., 1., t, 0., -1., -t, 0., 1., -t, 0., 0., -1., t, 0., 1., t, 0., -1., -t, 0., 1., -t, t, 0., -1., t, 0., 1., -t, 0.,
                -1., -t, 0., 1.,
            ],
            vec![
                0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3,
                6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
            ],
        ),
    };
    let vert = |i: u32| [0, 1, 2].map(|k| verts[i as usize * 3 + k]);
    let cols = detail as usize + 1;
    let mut buf: Vec<D3> = Vec::new();
    for f in idx.chunks_exact(3) {
        let (a, b, c) = (vert(f[0]), vert(f[1]), vert(f[2]));
        let v: Vec<Vec<D3>> = (0..=cols)
            .map(|i| {
                let (aj, bj) = (lerp(a, c, i as f64 / cols as f64), lerp(b, c, i as f64 / cols as f64));
                let rows = cols - i;
                (0..=rows).map(|j| if rows == 0 { aj } else { lerp(aj, bj, j as f64 / rows as f64) }).collect()
            })
            .collect();
        for i in 0..cols {
            for j in 0..2 * (cols - i) - 1 {
                let k = j / 2;
                buf.extend(if j % 2 == 0 { [v[i][k + 1], v[i + 1][k], v[i][k]] } else { [v[i][k + 1], v[i + 1][k + 1], v[i + 1][k]] });
            }
        }
    }
    let azimuth = |v: D3| atan2(v[2], -v[0]) / 2.0 / PI + 0.5;
    let mut m = Source::default();
    m.face(face::SIDE);
    for tri in buf.chunks_exact(3) {
        let p = [0, 1, 2].map(|k| unit(tri[k]));
        let middle = azimuth(mul(add(add(p[0], p[1]), p[2]), 1.0 / 3.0));
        let mut uv = p.map(|v| [azimuth(v), 1.0 - (atan2(-v[1], (v[0] * v[0] + v[2] * v[2]).sqrt()) / PI + 0.5)]);
        for (u, v) in uv.iter_mut().zip(p) {
            if middle < 0.5 && u[0] == 1.0 {
                u[0] = 0.0;
            }
            if v[0].abs() < 1e-12 && v[2].abs() < 1e-12 {
                u[0] = middle;
            }
        }
        if uv.iter().any(|u| u[0] > 0.9) && uv.iter().any(|u| u[0] < 0.1) {
            uv.iter_mut().filter(|u| u[0] < 0.2).for_each(|u| u[0] += 1.0);
        }
        let flat = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        let ids = [0, 1, 2].map(|k| m.push(mul(p[k], radius), if detail == 0 { flat } else { p[k] }, uv[k]));
        m.tri(ids[0], ids[1], ids[2]);
    }
    m
}

/// How far a lathe's profile may bend at a point and still look round there. A profile drawn with few points bends far at
/// each; what must stay sharp unasked is a right angle.
const SMOOTH: f64 = 75.0;

pub fn lathe(given: &[D2], segments: u32, turn: Turn, capped: bool) -> Result<Source, String> {
    let (start, sweep) = turn.rad();
    let place = |[r, y]: D2, a: f64| {
        let (s, c) = sin_cos(a);
        [r * s, y, r * c]
    };
    let mut points = given.to_vec();
    points.dedup_by(|a, b| dist2(*a, *b) < 1e-12);
    let n = points.len();
    let sharp = given_twice(given, &points);
    // A profile that runs down on the outside turns today's surface inside out.
    let inside_out = {
        let mut around = points.clone();
        around.extend([[0.0, points[n - 1][1]], [0.0, points[0][1]]]);
        outline::area(&around) < 0.0
    } != (sweep < 0.0);
    // As long as the edge, so a longer one counts for more where two are averaged.
    let normal = |j: usize| [points[j + 1][1] - points[j][1], points[j][0] - points[j + 1][0], 0.0];
    // The rows: a point's normal, and at a sharp corner the point again with the next one's.
    let mut rows: Vec<(usize, D3)> = Vec::new();
    let is_loop = dist2(points[0], points[n - 1]) < 1e-12;
    for j in 0..n {
        let before = if j > 0 { Some(normal(j - 1)) } else if is_loop { Some(normal(n - 2)) } else { None };
        let after = if j + 1 < n { Some(normal(j)) } else if is_loop { Some(normal(0)) } else { None };
        let (a, b) = (before.or(after).unwrap(), after.or(before).unwrap());
        if !sharp[j] && dot(unit(a), unit(b)) >= cos_deg(SMOOTH) {
            rows.push((j, unit(add(a, b))));
            continue;
        }
        if j > 0 {
            rows.push((j, unit(a)));
        }
        if j + 1 < n {
            rows.push((j, unit(b)));
        }
    }
    let mut m = Source::default();
    // By length, so that a picture isn't squeezed where points are close.
    let mut along = vec![0.0; n];
    (1..n).for_each(|j| along[j] = along[j - 1] + dist2(points[j - 1], points[j]));
    for i in 0..=segments {
        let u = i as f64 / segments as f64;
        let a = start + u * sweep;
        for &(j, n0) in &rows {
            m.push(place(points[j], a), place([n0[0], n0[1]], a), [u, along[j] / along[n - 1]]);
        }
    }
    let per = rows.len() as u32;
    // A flat end that goes on to the axis, up to a sharp corner, is a face of its own as one that is closed later is.
    let (low, high) = points.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p[1]), b.max(p[1])));
    let eps = 1e-9 * points.iter().fold(0.0, |m: f64, p| m.max(p[0].abs()).max(p[1].abs()));
    let end = |run: &mut dyn Iterator<Item = u32>| {
        let at = |j: u32| points[rows[j as usize].0];
        let mut run = run.peekable();
        let first = at(*run.peek()?);
        let face = if first[1] <= low + eps { face::BOTTOM } else { face::TOP };
        if is_loop || first[0] > eps || face == face::TOP && first[1] < high - eps {
            return None;
        }
        let level: Vec<u32> = run.take_while(|j| (at(*j)[1] - first[1]).abs() <= eps).collect();
        let last = *level.last()?;
        let sharp = level.len() > 2 && rows[last as usize].0 == rows[level[level.len() - 2] as usize].0;
        sharp.then_some((face, last))
    };
    let (start_face, end_face) = (end(&mut (0..per)), end(&mut (0..per).rev()));
    let (from, to) = (start_face.map_or(0, |f| f.1), end_face.map_or(per - 1, |f| f.1));
    for (face, rs) in [(Some(face::SIDE), from..to), (start_face.map(|f| f.0), 0..from), (end_face.map(|f| f.0), to..per - 1)] {
        let Some(face) = face.filter(|_| !rs.is_empty()) else { continue };
        m.face(face);
        for i in 0..segments {
            for j in rs.clone() {
                if rows[j as usize].0 == rows[j as usize + 1].0 {
                    continue;
                }
                let a = j + i * per;
                let b = a + per;
                m.tri(a, b, a + 1);
                m.tri(b + 1, a + 1, b);
            }
        }
    }
    if inside_out {
        m.turn_over();
    }
    if capped {
        close_turned(&mut m, &points, (start, sweep), segments, true, &place)?;
    }
    Ok(m)
}

/// Which of `points`, a line without its repeats, were given more than once in a row.
fn given_twice(given: &[D2], points: &[D2]) -> Vec<bool> {
    let mut at = given.iter().peekable();
    points.iter().map(|p| {
        let mut times = 0;
        while at.next_if(|g| dist2(**g, *p) < 1e-12).is_some() {
            times += 1;
        }
        times > 1
    }).collect()
}

pub fn tube(points: &[D3], closed: bool, radius: f64, [segs, radial]: [u32; 2], even: bool, capped: bool) -> Source {
    let curve = Curve::new(points.to_vec(), closed);
    let at = |i: u32| i as f64 / segs as f64;
    let tangents: Vec<D3> = (0..=segs).map(|i| if even { curve.tangent(at(i)) } else { curve.way(at(i)) }).collect();
    let t0 = tangents[0];
    let a = t0.map(f64::abs);
    let least = if a[2] <= a[0] && a[2] <= a[1] { 2 } else if a[1] <= a[0] { 1 } else { 0 };
    let mut axis = [0.0; 3];
    axis[least] = 1.0;
    let normals = carry(&tangents, cross(t0, unit(cross(t0, axis))), closed);
    let mut m = Source::default();
    m.face(face::SIDE);
    for i in 0..=segs {
        let k = if closed && i == segs { 0 } else { i };
        let (p, n, t) = (if even { curve.at(at(k)) } else { curve.point(at(k)) }, normals[k as usize], tangents[k as usize]);
        let b = cross(t, n);
        for j in 0..=radial {
            let v = j as f64 / radial as f64;
            let (s, c) = sin_cos(v * TAU);
            let out = unit(add(mul(n, -c), mul(b, s)));
            m.push(add(p, mul(out, radius)), out, [at(i), v]);
        }
    }
    for j in 0..segs {
        for i in 0..radial {
            let a = (radial + 1) * j + i;
            let b = a + radial + 1;
            m.tri(a, b, a + 1);
            m.tri(b, b + 1, a + 1);
        }
    }
    if capped && !closed {
        for (f, row, way) in [(face::START, 0, -1.0), (face::END, segs, 1.0)] {
            let from = (row * (radial + 1)) as usize;
            let points = m.positions[from..from + radial as usize].to_vec();
            let uvs: Vec<D2> = (0..radial).map(|j| sin_cos(j as f64 / radial as f64 * TAU)).map(|(s, c)| [c * 0.5 + 0.5, s * 0.5 + 0.5]).collect();
            let tris: Vec<[u32; 3]> = (1..radial - 1).map(|j| [0, j, j + 1]).collect();
            m.flat(f, &points, &uvs, &tris, mul(tangents[row as usize], way));
        }
    }
    m
}
