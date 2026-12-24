//! A mesh's uvs in metres, so that a picture of a known size covers what it should on any mesh, whatever its uvs were
//! made for: each connected piece of the unwrapped surface (a chart) is scaled by how far a unit of u, and of v, goes
//! on it.

use crate::geometry::MeshData;
use glam::{Vec2, Vec3};
use std::collections::{HashMap, HashSet};

/// How far a tile may be stretched for a whole number of them to close around a shape: enough for any that is at least
/// a tile around, where a seam would be seen before the stretch.
const MOST_STRETCH: f32 = 0.5;

/// Rewrites `m.uvs` in the mesh's own units. With a `tile`, a chart that closes on itself (around a cylinder, a sphere,
/// a ring) is stretched a little so that a whole number of tiles goes around, and shows no seam. True where every
/// triangle has uvs to measure.
pub fn to_metres(m: &mut MeshData, tile: Option<[f32; 2]>) -> bool {
    let n = m.positions.len();
    if m.uvs.len() < n {
        return false;
    }
    let all: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..n as u32).collect());
    let mut charts = Charts::new(n);
    // Corners in the same place with the same uv are one, whatever their normals.
    let mut same: HashMap<[u32; 5], u32> = HashMap::with_capacity(n);
    let corner: Vec<u32> = (0..n)
        .map(|i| {
            let (p, uv) = (m.positions[i], m.uvs[i]);
            *same.entry([p[0], p[1], p[2], uv[0], uv[1]].map(|v| (v + 0.0).to_bits())).or_insert(i as u32)
        })
        .collect();
    // Triangles that share an edge are of one chart; two that only touch may be sides that meet at a corner.
    let mut edges: HashMap<(u32, u32), u32> = HashMap::with_capacity(all.len());
    for t in all.chunks_exact(3) {
        charts.join(t[0], t[1]);
        charts.join(t[0], t[2]);
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let (a, b) = (corner[t[a] as usize], corner[t[b] as usize]);
            let first = *edges.entry((a.min(b), a.max(b))).or_insert(t[0]);
            charts.join(t[0], first);
        }
    }

    let mut measured: HashMap<u32, Measure> = HashMap::new();
    let mut whole = true;
    for t in all.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| (Vec3::from(m.positions[i as usize]), Vec2::from(m.uvs[i as usize])));
        let (e1, e2) = (b.0 - a.0, c.0 - a.0);
        let (d1, d2) = (b.1 - a.1, c.1 - a.1);
        let area = e1.cross(e2).length();
        let det = d1.perp_dot(d2);
        if area <= f32::MIN_POSITIVE {
            continue;
        }
        if det.abs() <= f32::MIN_POSITIVE {
            whole = false;
            continue;
        }
        let along_u = (e1 * d2.y - e2 * d1.y) / det;
        let along_v = (e2 * d1.x - e1 * d2.x) / det;
        let chart = measured.entry(charts.of(t[0])).or_default();
        chart.scale += Vec2::new(along_u.length(), along_v.length()) * area;
        chart.area += area;
    }

    let mut members: HashMap<u32, Vec<u32>> = HashMap::new();
    for i in 0..n as u32 {
        members.entry(charts.of(i)).or_default().push(i);
    }
    for (chart, corners) in members {
        let Some(c) = measured.get(&chart) else { continue };
        let mut scale = c.scale / c.area;
        if let Some(tile) = tile {
            for axis in 0..2 {
                if let Some(turn) = closes(m, &corners, axis) {
                    let around = turn * scale[axis] / tile[axis];
                    let tiles = around.round();
                    if tiles >= 1.0 && (tiles / around - 1.0).abs() <= MOST_STRETCH {
                        scale[axis] *= tiles / around;
                    }
                }
            }
        }
        for i in corners {
            let uv = &mut m.uvs[i as usize];
            *uv = [uv[0] * scale.x, uv[1] * scale.y];
        }
    }
    whole
}

#[derive(Default)]
struct Measure {
    scale: Vec2,
    area: f32,
}

/// How much of a uv axis goes once around, when the chart's two ends along it lie on one another.
fn closes(m: &MeshData, corners: &[u32], axis: usize) -> Option<f32> {
    let at = |i: u32| m.uvs[i as usize];
    let (lo, hi) = corners.iter().fold((f32::MAX, f32::MIN), |(lo, hi), i| (lo.min(at(*i)[axis]), hi.max(at(*i)[axis])));
    let near = (hi - lo) * 1e-4;
    let end = |of: f32| corners.iter().filter(move |i| (at(**i)[axis] - of).abs() <= near);
    let size = corners.iter().map(|i| Vec3::from(m.positions[*i as usize]).abs().max_element()).fold(0.0, f32::max);
    // Two that are a rounding apart may fall in neighbouring cells, so one looks in those half a cell away too.
    let cell = |i: &u32, shift: Vec3| (Vec3::from(m.positions[*i as usize]) / size.max(1e-20) * 1e4 + shift).floor().as_ivec3();
    let start: HashSet<glam::IVec3> = end(lo).map(|i| cell(i, Vec3::ZERO)).collect();
    let meets = |i: &u32| (0..8).any(|k| start.contains(&cell(i, Vec3::new((k & 1) as f32, (k >> 1 & 1) as f32, (k >> 2) as f32) - 0.5)));
    (hi > lo && start.len() > 1 && end(hi).all(meets)).then_some(hi - lo)
}

/// Which corners belong together.
struct Charts(Vec<u32>);

impl Charts {
    fn new(n: usize) -> Charts {
        Charts((0..n as u32).collect())
    }

    fn of(&mut self, mut i: u32) -> u32 {
        while self.0[i as usize] != i {
            self.0[i as usize] = self.0[self.0[i as usize] as usize];
            i = self.0[i as usize];
        }
        i
    }

    fn join(&mut self, a: u32, b: u32) {
        let (a, b) = (self.of(a), self.of(b));
        self.0[a.max(b) as usize] = a.min(b);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::ShapeDesc;
    use ms_model::shapes::{Shape, Turn};

    fn mesh(shape: Shape) -> MeshData {
        MeshData::of_shape(&ShapeDesc { shape, place: None, part: String::new(), faces: Vec::new(), words: Vec::new() }).unwrap()
    }

    /// The uvs' reach over the corners whose normal points along `n`.
    fn reach(m: &MeshData, n: Vec3) -> Vec2 {
        let face = m.normals.iter().zip(&m.uvs).filter(|(k, _)| Vec3::from(**k).dot(n) > 0.99).map(|(_, uv)| Vec2::from(*uv));
        let (lo, hi) = face.fold((Vec2::MAX, Vec2::MIN), |(lo, hi), uv| (lo.min(uv), hi.max(uv)));
        hi - lo
    }

    #[test]
    fn each_side_of_a_box_is_as_long_as_it_is() {
        let mut m = mesh(Shape::Box { size: [2.0, 0.5, 3.0], corner_radius: 0.0, segments: [1; 3] });
        assert!(to_metres(&mut m, None));
        assert!(reach(&m, Vec3::Z).abs_diff_eq(Vec2::new(2.0, 0.5), 1e-4));
        assert!(reach(&m, Vec3::X).abs_diff_eq(Vec2::new(3.0, 0.5), 1e-4));
        assert!(reach(&m, Vec3::Y).abs_diff_eq(Vec2::new(2.0, 3.0), 1e-4));
    }

    #[test]
    fn a_whole_number_of_tiles_goes_around() {
        let can = || mesh(Shape::Cylinder { top: 1.0, bottom: 1.0, height: 2.0, segments: [64, 1], turn: Turn::FULL, capped: false });
        let around = |m: &MeshData| m.uvs.iter().fold(0.0f32, |a, uv| a.max(uv[0]));
        let mut m = can();
        to_metres(&mut m, None);
        assert!((around(&m) - std::f32::consts::TAU).abs() < 0.01, "{}", around(&m));
        let mut m = can();
        to_metres(&mut m, Some([1.0, 1.0]));
        assert!((around(&m) - 6.0).abs() < 1e-3, "{}", around(&m));
        let height = m.uvs.iter().fold(0.0f32, |a, uv| a.max(uv[1]));
        assert!((height - 2.0).abs() < 1e-3);
        // One tile that is much too large stays its size.
        let mut m = can();
        to_metres(&mut m, Some([20.0, 1.0]));
        assert!((around(&m) - std::f32::consts::TAU).abs() < 0.01);
    }

    /// The two ends of a turned shape come from an angle and that angle a turn on, which differ in their last places.
    #[test]
    fn a_turned_shape_closes() {
        let points = (0..=20).map(|i| [0.3 + 0.1 * (i as f64 * 0.7).sin(), i as f64 * 0.1]).collect();
        let mut m = mesh(Shape::Lathe { points, smooth: false, steps: 1, segments: 96, turn: Turn::FULL, capped: false });
        to_metres(&mut m, Some([0.35, 0.35]));
        let tiles = m.uvs.iter().fold(0.0f32, |a, uv| a.max(uv[0])) / 0.35;
        assert!((tiles - tiles.round()).abs() < 1e-3 && tiles > 1.0, "{tiles}");
    }

    #[test]
    fn a_mesh_without_uvs_says_so() {
        let mut m = MeshData { positions: vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], uvs: vec![[0.0; 2]; 3], ..Default::default() };
        assert!(!to_metres(&mut m, None));
    }
}
