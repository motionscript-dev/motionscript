//! How a mesh's uvs lie on it, measured once: what a unit of u and of v covers on its surface, so that a picture of a
//! known size covers that on any mesh, whatever its uvs were made for; where they close on themselves, so that a whole
//! number of tiles can go around; and which way u runs, for what is brushed. Each connected piece of the unwrapped
//! surface (a chart) has its own. The size of a tile isn't in it: the vertex shader applies that (`mesh/vertex.wgsl`).

use crate::geometry::MeshData;
use bytemuck::{Pod, Zeroable};
use glam::{IVec3, Vec2, Vec3};
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

/// A vertex's share, as `mesh/vertex.wgsl` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Pod, Zeroable)]
pub struct Lay {
    /// Metres in a unit of u, and of v; 0 where the mesh has no uvs to tell.
    pub scale: [f32; 2],
    /// How far u, and v, go around once where the chart closes on itself; 0 where it doesn't.
    pub turn: [f32; 2],
    /// The way u runs on the surface, in the mesh's own space, and in w which side of it v is on; 0 where there is none.
    pub tangent: [i16; 4],
}

/// More of the surface than this without uvs is worth a word.
const UNLAID: f32 = 0.1;

pub struct Laid {
    pub verts: Vec<Lay>,
    /// How much of the surface has no uvs that say where a picture lies.
    pub unlaid: f32,
}

impl Laid {
    pub fn flaw(&self) -> Option<String> {
        (self.unlaid > UNLAID).then(|| {
            let of = if self.unlaid > 0.999 { "all".to_string() } else { format!("{:.0}%", self.unlaid * 100.0) };
            format!("`maps.size` needs UVs to lay the pictures out by, and {of} of this mesh has none, or the same one everywhere: give it UVs, or add `projection: \"object\"` to `maps`, which needs none")
        })
    }
}

/// Measures `m`, whose triangles are sound ([`MeshData::sound`]). `unit`: how long a unit along each of its axes is.
pub fn measure(m: &MeshData, unit: Vec3) -> Laid {
    let n = m.positions.len();
    let mut verts = vec![Lay::default(); n];
    if m.uvs.len() < n || n == 0 {
        return Laid { verts, unlaid: 1.0 };
    }
    let all: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..n as u32).collect());
    let tris = all.as_chunks::<3>().0;
    let at = |i: u32| Vec3::from(m.positions[i as usize]);
    let uv = |i: u32| Vec2::from(m.uvs[i as usize]);

    // Corners in the same place with the same uv are one, whatever their normals.
    let mut same: Map<[u32; 5], u32> = Map::with_capacity_and_hasher(n, Default::default());
    let corner: Vec<u32> = (0..n as u32)
        .map(|i| {
            let (p, uv) = (m.positions[i as usize], m.uvs[i as usize]);
            *same.entry([p[0], p[1], p[2], uv[0], uv[1]].map(|v| (v + 0.0).to_bits())).or_insert(i)
        })
        .collect();
    drop(same);
    // Triangles that share an edge are of one chart; two that only touch may be sides that meet at a corner.
    let mut charts = Charts::new(n);
    let mut edges: Map<(u32, u32), u32> = Map::with_capacity_and_hasher(all.len() / 2 + 1, Default::default());
    let mut shared = vec![false; all.len()];
    for (k, t) in tris.iter().enumerate() {
        charts.join(t[0], t[1]);
        charts.join(t[0], t[2]);
        for j in 0..3 {
            let (a, b) = (corner[t[j] as usize], corner[t[(j + 1) % 3] as usize]);
            let here = (k * 3 + j) as u32;
            let first = *edges.entry((a.min(b), a.max(b))).or_insert(here);
            if first != here {
                shared[first as usize] = true;
                shared[here as usize] = true;
                charts.join(t[0], all[first as usize]);
            }
        }
    }
    drop(edges);

    // What a unit of u and of v covers on each triangle, and which way u runs.
    let mut measured: Vec<Measured> = Vec::with_capacity(tris.len());
    let mut tangents = vec![Vec3::ZERO; n];
    let mut sides = vec![0f32; n];
    let (mut area_of_all, mut area_without) = (0f64, 0f64);
    for t in tris {
        let (p, q) = (t.map(at), t.map(uv));
        let (e1, e2) = (p[1] - p[0], p[2] - p[0]);
        let (d1, d2) = (q[1] - q[0], q[2] - q[0]);
        let area = (e1 * unit).cross(e2 * unit).length();
        if !(area > f32::MIN_POSITIVE) {
            continue;
        }
        area_of_all += area as f64;
        let det = d1.perp_dot(d2);
        let along_u = (e1 * d2.y - e2 * d1.y) / det;
        let along_v = (e2 * d1.x - e1 * d2.x) / det;
        let scale = Vec2::new((along_u * unit).length(), (along_v * unit).length());
        if det.abs() <= f32::MIN_POSITIVE || !scale.is_finite() {
            area_without += area as f64;
            continue;
        }
        measured.push(Measured { chart: charts.of(t[0]), scale, area });
        let way = along_u.normalize_or_zero() * area;
        let side = e1.cross(e2).dot(along_u.cross(along_v)).signum() * area;
        for i in t {
            tangents[*i as usize] += way;
            sides[*i as usize] += side;
        }
    }
    if measured.is_empty() {
        return Laid { verts, unlaid: 1.0 };
    }

    let everywhere = middle_scale(&mut measured.clone());
    // By chart, and as they came within one: nothing here may hang on the order a map is walked in.
    measured.sort_by_key(|t| t.chart);
    let scales: Map<u32, Vec2> = measured.chunk_by_mut(|a, b| a.chart == b.chart).map(|c| (c[0].chart, middle_scale(c))).collect();
    let turns = turns(m, tris, &shared, &mut charts, &corner);
    let tangents = smoothed(m, &tangents);
    for i in 0..n as u32 {
        let chart = charts.of(i);
        let t = tangents[i as usize];
        verts[i as usize] = Lay {
            scale: scales.get(&chart).copied().unwrap_or(everywhere).to_array(),
            turn: turns.get(&chart).copied().unwrap_or_default().to_array(),
            tangent: if t == Vec3::ZERO { [0; 4] } else { t.extend(if sides[i as usize] < 0.0 { -1.0 } else { 1.0 }).to_array().map(|v| (v * 32767.0).round() as i16) },
        };
    }
    Laid { verts, unlaid: (area_without / area_of_all.max(f64::MIN_POSITIVE)) as f32 }
}

#[derive(Clone, Copy)]
struct Measured {
    chart: u32,
    scale: Vec2,
    area: f32,
}

/// The mean over the middle half of the area on each axis: slivers and torn triangles are at its ends.
fn middle_scale(tris: &mut [Measured]) -> Vec2 {
    let total: f64 = tris.iter().map(|t| t.area as f64).sum();
    let mut middle = |axis: usize| {
        tris.sort_unstable_by(|a, b| a.scale[axis].total_cmp(&b.scale[axis]));
        let (from, to) = (total * 0.25, total * 0.75);
        let (mut sum, mut below) = (0f64, 0f64);
        for t in tris.iter() {
            let above = below + t.area as f64;
            sum += (above.min(to) - below.max(from)).max(0.0) * t.scale[axis] as f64;
            below = above;
        }
        (sum / (to - from)) as f32
    };
    Vec2::new(middle(0), middle(1))
}

/// How far each chart's uvs go around once: two of its open edges that lie on one another, a constant step of u or of v
/// apart. Where a shape comes to a point each triangle has a uv of its own there, so the step is the other end's.
fn turns(m: &MeshData, tris: &[[u32; 3]], shared: &[bool], charts: &mut Charts, corner: &[u32]) -> Map<u32, Vec2> {
    let uv = |i: u32| Vec2::from(m.uvs[i as usize]);
    let open: Vec<[u32; 2]> = (0..tris.len() * 3).filter(|h| !shared[*h]).map(|h| [tris[h / 3][h % 3], tris[h / 3][(h % 3 + 1) % 3]]).collect();
    let reach = open.iter().flatten().map(|i| Vec3::from(m.positions[*i as usize]).abs().max_element()).fold(0.0, f32::max);
    let mut places = Places::new(reach * 1e-5);
    let mut place: Map<u32, u32> = Map::default();
    let mut extent: Map<u32, (Vec2, Vec2)> = Map::default();
    let mut seen: Set<(u32, u32, u32)> = Set::default();
    let mut uvs_at: Map<(u32, u32), u32> = Map::default();
    for i in open.iter().flatten() {
        let chart = charts.of(*i);
        let p = *place.entry(*i).or_insert_with(|| places.of(Vec3::from(m.positions[*i as usize])));
        if seen.insert((chart, p, corner[*i as usize])) {
            *uvs_at.entry((chart, p)).or_default() += 1;
        }
        let e = extent.entry(chart).or_insert((uv(*i), uv(*i)));
        *e = (e.0.min(uv(*i)), e.1.max(uv(*i)));
    }
    let mut lying: Map<(u32, u32, u32), [u32; 2]> = Map::default();
    // Per chart and axis: steps, and how long the seam they were found on is.
    let mut steps: Map<(u32, usize), Vec<(f32, f32)>> = Map::default();
    for [a, b] in &open {
        let (pa, pb) = (place[a], place[b]);
        if pa == pb {
            continue;
        }
        let chart = charts.of(*a);
        let [a, b] = if pa < pb { [*a, *b] } else { [*b, *a] };
        let (pa, pb) = (pa.min(pb), pa.max(pb));
        let first = *lying.entry((chart, pa, pb)).or_insert([a, b]);
        if first == [a, b] {
            continue;
        }
        let ends = [uv(a) - uv(first[0]), uv(b) - uv(first[1])];
        let (lo, hi) = extent[&chart];
        let near = (hi - lo) * 1e-3;
        let alike = |a: Vec2, b: Vec2| (a - b).abs().cmple(near).all();
        let step = match uvs_at[&(chart, pa)].cmp(&uvs_at[&(chart, pb)]) {
            _ if alike(ends[0], ends[1]) => ends[0],
            std::cmp::Ordering::Less => ends[0],
            std::cmp::Ordering::Greater => ends[1],
            std::cmp::Ordering::Equal => continue,
        }
        .abs();
        let length = Vec3::from(m.positions[a as usize]).distance(Vec3::from(m.positions[b as usize]));
        for axis in 0..2 {
            if step[axis] > near[axis] && step[1 - axis] <= near[1 - axis] {
                steps.entry((chart, axis)).or_default().push((step[axis], length));
            }
        }
    }
    let mut out: Map<u32, Vec2> = Map::default();
    for ((chart, axis), mut found) in steps {
        found.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
        let longest = found.chunk_by(|a, b| b.0 - a.0 <= a.0 * 1e-3).map(|g| (g[g.len() / 2].0, g.iter().map(|s| s.1).sum::<f32>())).max_by(|a, b| a.1.total_cmp(&b.1));
        out.entry(chart).or_default()[axis] = longest.map_or(0.0, |s| s.0);
    }
    out
}

/// Each vertex's tangent on its normal's plane, alike for the vertices of one smooth place whose uvs run the same way: a
/// seam in the uvs isn't one in the brushing.
fn smoothed(m: &MeshData, summed: &[Vec3]) -> Vec<Vec3> {
    /// A point more triangles come to than this has no one direction.
    const MOST: usize = 24;
    let normal = |i: usize| m.normals.get(i).map_or(Vec3::ZERO, |n| Vec3::from(*n).normalize_or_zero());
    let flat = |i: usize, t: Vec3| (t - normal(i) * normal(i).dot(t)).normalize_or_zero();
    let reach = m.positions.iter().map(|p| Vec3::from(*p).abs().max_element()).fold(0.0, f32::max);
    let cell = |p: &[f32; 3]| (Vec3::from(*p) / (reach * 1e-5).max(f32::MIN_POSITIVE)).round().as_ivec3();
    let mut first: Map<IVec3, u32> = Map::with_capacity_and_hasher(summed.len(), Default::default());
    // Vertices in one place, each linked to the one before it.
    let mut before = vec![u32::MAX; summed.len()];
    for (i, p) in m.positions.iter().enumerate() {
        before[i] = first.insert(cell(p), i as u32).unwrap_or(u32::MAX);
    }
    let own: Vec<Vec3> = (0..summed.len()).map(|i| flat(i, summed[i])).collect();
    let mut out = own.clone();
    let mut here: Vec<usize> = Vec::new();
    for last in first.values() {
        here.clear();
        let mut i = *last;
        while i != u32::MAX && here.len() <= MOST {
            here.push(i as usize);
            i = before[i as usize];
        }
        if here.len() < 2 || here.len() > MOST {
            continue;
        }
        // In the vertices' own order, whatever the map's.
        here.sort_unstable();
        for &i in &here {
            let alike = here.iter().filter(|&&j| normal(i).dot(normal(j)) > 0.9 && own[i].dot(own[j]) > 0.8);
            out[i] = flat(i, alike.map(|&j| summed[j]).sum());
        }
    }
    out
}

/// Points that lie within `near` of one another as one.
struct Places {
    near: f32,
    cells: Map<IVec3, Vec<(Vec3, u32)>>,
    count: u32,
}

impl Places {
    fn new(near: f32) -> Places {
        Places { near: near.max(f32::MIN_POSITIVE), cells: Map::default(), count: 0 }
    }

    fn of(&mut self, p: Vec3) -> u32 {
        let cell = |p: Vec3| (p / (self.near * 4.0)).floor().as_ivec3();
        let (lo, hi) = (cell(p - self.near), cell(p + self.near));
        for x in lo.x..=hi.x {
            for y in lo.y..=hi.y {
                for z in lo.z..=hi.z {
                    let found = self.cells.get(&IVec3::new(x, y, z)).and_then(|c| c.iter().find(|(q, _)| q.distance_squared(p) <= self.near * self.near));
                    if let Some((_, id)) = found {
                        return *id;
                    }
                }
            }
        }
        self.count += 1;
        let at = cell(p);
        self.cells.entry(at).or_default().push((p, self.count));
        self.count
    }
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

type Map<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;
type Set<K> = HashSet<K, BuildHasherDefault<Quick>>;

/// A mesh has millions of corners, and nobody picks them to collide.
#[derive(Default)]
struct Quick(u64);

impl Hasher for Quick {
    fn finish(&self) -> u64 {
        self.0 ^ self.0 >> 32
    }

    fn write(&mut self, bytes: &[u8]) {
        bytes.chunks(8).for_each(|c| self.write_u64(c.iter().rev().fold(0, |all, b| all << 8 | *b as u64)));
    }

    fn write_u32(&mut self, v: u32) {
        self.write_u64(v as u64);
    }

    fn write_i32(&mut self, v: i32) {
        self.write_u64(v as u32 as u64);
    }

    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(23) ^ v).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }

    fn write_usize(&mut self, v: usize) {
        self.write_u64(v as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::ShapeDesc;
    use ms_model::shapes::{Shape, Turn};
    use std::f32::consts::TAU;

    fn mesh(shape: Shape) -> MeshData {
        MeshData::of_shape(&ShapeDesc { shape, place: None, part: String::new(), faces: Vec::new(), words: Vec::new() }).unwrap()
    }

    /// A 2 x 2 m board of 8 x 8 quads whose uvs run 0 to 1.
    fn board() -> MeshData {
        let row = |i: usize| i as f32 / 8.0;
        let mut m = MeshData { normals: vec![[0.0, 0.0, 1.0]; 81], ..Default::default() };
        for i in 0..81 {
            let uv = [row(i % 9), row(i / 9)];
            m.uvs.push(uv);
            m.positions.push([uv[0] * 2.0 - 1.0, uv[1] * 2.0 - 1.0, 0.0]);
        }
        m.indices = Some((0..64u32).flat_map(|q| { let a = q / 8 * 9 + q % 8; [a, a + 1, a + 10, a, a + 10, a + 9] }).collect());
        m
    }

    fn laid(mut m: MeshData) -> Laid {
        m.sound();
        measure(&m, Vec3::ONE)
    }

    fn close(a: Vec2, b: Vec2, by: f32) -> bool {
        ((a - b) / b).abs().max_element() <= by
    }

    #[test]
    fn each_side_of_a_box_is_as_long_as_it_is() {
        let m = mesh(Shape::Box { size: [2.0, 0.5, 3.0], corner_radius: 0.0, segments: [1; 3] });
        let l = measure(&m, Vec3::ONE);
        for (n, size) in [(Vec3::Z, Vec2::new(2.0, 0.5)), (Vec3::X, Vec2::new(3.0, 0.5)), (Vec3::Y, Vec2::new(2.0, 3.0))] {
            for (i, v) in l.verts.iter().enumerate().filter(|(i, _)| Vec3::from(m.normals[*i]) == n) {
                assert!(close(Vec2::from(v.scale), size, 1e-4), "{n} {i} {v:?}");
                assert_eq!(v.turn, [0.0; 2]);
            }
        }
        assert_eq!(l.flaw(), None);
    }

    #[test]
    fn a_unit_of_its_own_counts() {
        let l = measure(&mesh(Shape::Box { size: [200.0, 50.0, 300.0], corner_radius: 0.0, segments: [1; 3] }), Vec3::splat(0.01));
        assert!(l.verts.iter().all(|v| v.scale[0] <= 3.001));
    }

    /// The cases of a file that isn't sound, each within 5% of the same board without them.
    #[test]
    fn a_few_bad_triangles_do_not_lead() {
        let clean = Vec2::new(2.0, 2.0);
        let sliver = |by: f32| move |m: &mut MeshData| m.uvs[40] = [m.uvs[39][0] + by, m.uvs[39][1]];
        type Break = Box<dyn Fn(&mut MeshData)>;
        let cases: Vec<(&str, Break)> = vec![
            ("sound", Box::new(|_| ())),
            ("a sliver of 1e-3", Box::new(sliver(1e-3))),
            ("a sliver of 1e-5", Box::new(sliver(1e-5))),
            ("a sliver of 1e-7", Box::new(sliver(1e-7))),
            ("a corner that isn't a number", Box::new(|m| m.positions[40] = [f32::NAN, 0.0, 0.0])),
            ("a corner without end", Box::new(|m| m.positions[40] = [f32::INFINITY, 0.0, 0.0])),
            ("a uv that isn't a number", Box::new(|m| m.uvs[40] = [f32::NAN, 0.5])),
            ("an index past the end", Box::new(|m| m.indices.as_mut().unwrap()[7] = 999)),
            ("an index too many", Box::new(|m| m.indices.as_mut().unwrap().push(3))),
            ("mirrored", Box::new(|m| m.uvs.iter_mut().for_each(|uv| uv[0] = 1.0 - uv[0]))),
        ];
        for (what, damage) in cases {
            let mut m = board();
            damage(&mut m);
            let l = laid(m);
            assert!(close(Vec2::from(l.verts[0].scale), clean, 0.05), "{what}: {:?}", l.verts[0]);
            assert_eq!(l.flaw(), None, "{what}");
        }
    }

    #[test]
    fn a_mesh_without_uvs_says_so() {
        for uvs in [vec![[0.0; 2]; 81], Vec::new(), vec![[0.3, 0.7]; 81]] {
            let l = laid(MeshData { uvs, ..board() });
            assert!(l.flaw().unwrap().contains("all of this mesh"));
            assert_eq!(l.verts[0], Lay::default());
        }
        // Part of one, too; and that part is laid out as the rest is.
        let mut m = board();
        m.uvs[45..].fill([0.0; 2]);
        let l = laid(m);
        assert!(l.flaw().unwrap().contains('%'));
        assert!(l.verts[80].scale[0] > 1.0);
    }

    /// Every built-in shape that goes around, whatever its uvs do where it comes to a point.
    #[test]
    fn a_closed_shape_knows_how_far_around_it_goes() {
        let segments = [48, 24];
        let rows: Vec<(&str, Shape, usize)> = vec![
            ("cylinder", Shape::Cylinder { top: 1.0, bottom: 1.0, height: 2.0, segments: [64, 1], turn: Turn::FULL, capped: false }, 0),
            ("cone, one step", Shape::Cylinder { top: 0.0, bottom: 1.0, height: 2.0, segments: [64, 1], turn: Turn::FULL, capped: false }, 0),
            ("cone, four steps", Shape::Cylinder { top: 0.0, bottom: 1.0, height: 2.0, segments: [64, 4], turn: Turn::FULL, capped: false }, 0),
            ("sphere", Shape::Sphere { radius: [1.0; 3], segments, turn: Turn::FULL, latitude: Turn { start: 0.0, sweep: 180.0 }, capped: false }, 0),
            ("capsule", Shape::Capsule { radius: 0.5, height: 1.0, segments: [48, 8] }, 0),
            ("torus", Shape::Torus { radius: 1.0, thickness: 0.3, segments, turn: Turn::FULL, capped: false }, 0),
            ("torus, along its tube", Shape::Torus { radius: 1.0, thickness: 0.3, segments, turn: Turn::FULL, capped: false }, 1),
            ("lathe", Shape::Lathe { points: (0..=20).map(|i| [0.3 + 0.1 * (i as f64 * 0.7).sin(), i as f64 * 0.1]).collect(), smooth: false, steps: 1, segments: 96, turn: Turn::FULL, capped: false }, 0),
        ];
        for (what, shape, axis) in rows {
            let l = laid(mesh(shape));
            assert!(l.verts.iter().any(|v| (v.turn[axis] - 1.0).abs() < 1e-4), "{what}: {:?}", l.verts[0]);
        }
        let open = laid(mesh(Shape::Cylinder { top: 1.0, bottom: 1.0, height: 2.0, segments: [64, 1], turn: Turn { start: 0.0, sweep: 200.0 }, capped: false }));
        assert!(open.verts.iter().all(|v| v.turn == [0.0; 2]));
        let can = laid(mesh(Shape::Cylinder { top: 1.0, bottom: 1.0, height: 2.0, segments: [64, 1], turn: Turn::FULL, capped: false }));
        assert!(close(Vec2::from(can.verts[0].scale), Vec2::new(TAU, 2.0), 0.01));
    }

    /// The streaks of a brushed shape turn with it: neighbours point nearly the same way.
    #[test]
    fn tangents_are_smooth_on_a_curved_shape() {
        let m = mesh(Shape::Torus { radius: 1.0, thickness: 0.3, segments: [48, 24], turn: Turn::FULL, capped: false });
        let l = measure(&m, Vec3::ONE);
        let way = |i: u32| Vec3::from_slice(&l.verts[i as usize].tangent.map(|v| v as f32 / 32767.0)[..3]);
        for t in m.indices.as_ref().unwrap().chunks_exact(3) {
            assert!(way(t[0]).dot(way(t[1])) > 0.96 && way(t[0]).dot(way(t[2])) > 0.96);
        }
        // Both sides of the seam agree, though their uvs are a turn apart.
        for (i, p) in m.positions.iter().enumerate() {
            for (j, q) in m.positions.iter().enumerate().skip(i + 1) {
                if Vec3::from(*p).distance(Vec3::from(*q)) < 1e-5 {
                    assert!(way(i as u32).dot(way(j as u32)) > 0.9999);
                }
            }
        }
        assert!(l.verts.iter().all(|v| v.tangent[3].abs() == 32767));
    }
}
