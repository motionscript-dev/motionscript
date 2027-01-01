#[path = "../examples/meshes/mod.rs"]
mod meshes;
#[path = "../examples/meshes/near.rs"]
mod near;

use meshes::Made;
use ms_clusters::pack::{Bend, CHUNK, Head, SLACK, coarse, key, pack};
use ms_clusters::{Clusters, Eye, Mesh, NONE, build, cut, faces_away};
use std::collections::{HashMap, HashSet};

fn place(p: [f32; 3]) -> [u32; 3] {
    p.map(|v| (v + 0.0).to_bits())
}

/// From near to far, on two sides.
fn eyes(m: &Made) -> Vec<Eye> {
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    m.positions.iter().for_each(|p| (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]))));
    let size = (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f32::max);
    let near = |s: f32| Eye { at: [0, 1, 2].map(|k| (lo[k] + hi[k]) * 0.5 + size * s * [0.7, 0.4, -0.6][k]), scale: 1500.0 };
    let far = (0..40).map(|i| 0.4 * 1.2f32.powi(i) * if i % 3 == 0 { -1.0 } else { 1.0 });
    std::iter::once(0.0).chain(far).map(near).collect()
}

fn drawn(c: &Clusters, eye: Eye) -> Vec<[u32; 3]> {
    cut(c, eye, 1.0).iter().flat_map(|i| c.corners(*i as usize)).collect()
}

#[test]
fn the_same_bytes_on_any_number_of_threads() {
    let m = meshes::land(400_000);
    let one = build(&m.mesh(), 1);
    assert!(one.clusters.iter().any(|c| c.level > 8));
    for threads in [2, 5] {
        assert!(build(&m.mesh(), threads) == one);
    }
}

#[test]
fn the_first_level_is_the_mesh() {
    for m in [meshes::statue(), meshes::hard()] {
        let c = build(&m.mesh(), 4);
        // Vertices that are the same in all they have count as one.
        let look = |v: u32| {
            let v = v as usize;
            (place(m.positions[v]), place(m.normals[v]), m.uvs.get(v).map(|u| u.map(f32::to_bits)))
        };
        let turned = |t: [u32; 3]| {
            let t = t.map(look);
            let first = (0..3).min_by_key(|k| t[*k]).unwrap();
            [t[first], t[(first + 1) % 3], t[(first + 2) % 3]]
        };
        let mut own: Vec<_> = (0..c.clusters.len()).filter(|i| c.clusters[*i].level == 0).flat_map(|i| c.corners(i)).map(turned).collect();
        let mut mesh: Vec<_> = m.indices.chunks_exact(3).map(|t| turned([t[0], t[1], t[2]])).filter(|t| t[0].0 != t[1].0 && t[1].0 != t[2].0 && t[2].0 != t[0].0).collect();
        own.sort();
        mesh.sort();
        assert!(own == mesh);
    }
}

#[test]
fn no_view_of_a_closed_mesh_has_a_crack() {
    // Several tiles of one, and one with seams, poles and thin sheets side by side.
    for m in [meshes::rock(300_000), meshes::statue(), meshes::hard_of("ball"), meshes::hard_of("plates")] {
        let c = build(&m.mesh(), 4);
        let mut counts = HashSet::new();
        for eye in eyes(&m) {
            let tris = drawn(&c, eye);
            counts.insert(tris.len());
            let mut sides: HashMap<_, i32> = HashMap::new();
            for t in &tris {
                let p = t.map(|v| place(m.positions[v as usize]));
                for k in 0..3 {
                    let (a, b) = (p[k], p[(k + 1) % 3]);
                    *sides.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
                }
            }
            assert!(!tris.is_empty() && sides.values().all(|n| *n == 0), "{} edges have no other side, of {} triangles", sides.values().filter(|n| **n != 0).count(), tris.len());
        }
        assert!(counts.len() > 3);
    }
}

#[test]
fn a_seam_that_is_closed_but_for_rounding_stays_closed() {
    // A tube, its last column of vertices where the first is, but for the last bits.
    for (across, down) in [(400, 60), (1500, 300)] {
        let mut m = Made::default();
        for j in 0..=down {
            for i in 0..=across {
                let a = if i == across { 1e-7 } else { i as f32 / across as f32 * std::f32::consts::TAU };
                m.positions.push([a.cos(), j as f32 * 0.01 + 0.1 * (a * 3.0).sin(), a.sin()]);
                m.normals.push([a.cos(), 0.0, a.sin()]);
            }
        }
        let at = |i: u32, j: u32| j * (across + 1) + i;
        m.indices = (0..down).flat_map(|j| (0..across).flat_map(move |i| [at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)])).collect();
        assert!(place(m.positions[0]) != place(m.positions[across as usize]));
        let c = build(&m.mesh(), 4);
        for eye in eyes(&m) {
            let (mut first, mut last) = (HashSet::new(), HashSet::new());
            for t in drawn(&c, eye) {
                for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                    let edge = (a.min(b) / (across + 1), a.max(b) / (across + 1));
                    match (a % (across + 1), b % (across + 1)) {
                        (0, 0) => first.insert(edge),
                        (a, b) if a == across && b == across => last.insert(edge),
                        _ => false,
                    };
                }
            }
            assert!(first == last && !first.is_empty());
        }
    }
}

#[test]
fn an_error_never_looks_smaller_than_one_below_it() {
    for m in [meshes::land(400_000), meshes::hard()] {
        let c = build(&m.mesh(), 4);
        for l in c.clusters.iter().filter(|c| c.parent != NONE) {
            let up = c.groups[l.parent as usize];
            let (sphere, error) = if l.made == NONE { (l.sphere, 0.0) } else { (c.groups[l.made as usize].sphere, c.groups[l.made as usize].error) };
            assert!(up.error > error || up.error == 0.0);
            let far = (0..3).map(|k| (up.sphere[k] as f64 - sphere[k] as f64).powi(2)).sum::<f64>().sqrt() + sphere[3] as f64;
            assert!(far <= up.sphere[3] as f64 * 1.000_001, "{far} {}", up.sphere[3]);
        }
        for (a, b) in eyes(&m).into_iter().map(|e| (cut(&c, e, 1.0), cut(&c, e, 4.0))) {
            assert!(b.len() <= a.len());
        }
    }
}

#[test]
fn a_view_is_no_farther_off_than_it_says() {
    for m in [meshes::land(100_000), meshes::statue(), meshes::rock(150_000), meshes::hard_of("ball"), meshes::hard_of("blades")] {
        let c = build(&m.mesh(), 4);
        for eye in eyes(&m) {
            let now = near::Surface::new(&m.positions, drawn(&c, eye).into_iter());
            for p in m.positions.iter().step_by(7) {
                let long = (0..3).map(|k| (p[k] - eye.at[k]).powi(2)).sum::<f32>().sqrt() as f64;
                let off = now.far(*p) * eye.scale as f64 / long.max(1e-6);
                assert!(off < 1.3, "{off} pixels");
            }
        }
    }
}

#[test]
fn what_faces_away_shows_nothing() {
    let m = meshes::rock(60_000);
    let c = build(&m.mesh(), 4);
    let mut hidden = 0;
    for eye in eyes(&m) {
        for (i, l) in c.clusters.iter().enumerate().filter(|c| faces_away(c.1, eye.at)) {
            hidden += l.triangles as usize;
            for t in c.corners(i) {
                let [a, b, d] = t.map(|v| m.positions[v as usize].map(|v| v as f64));
                let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| d[k] - a[k]));
                let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                assert!((0..3).map(|k| n[k] * (eye.at[k] as f64 - a[k])).sum::<f64>() <= 1e-12);
            }
        }
    }
    assert!(hidden > 100_000);
}

#[test]
fn it_takes_little_more_room_than_the_mesh() {
    for m in [meshes::land(400_000), meshes::statue(), meshes::rock(150_000), meshes::hard()] {
        let c = build(&m.mesh(), 4);
        let vertices = m.bytes() - m.indices.len() * 4;
        assert!(((c.bytes() + vertices) as f64) < 1.25 * m.bytes() as f64);
        assert!(c.clusters.iter().all(|c| (1..=64).contains(&c.triangles)));
    }
}

#[test]
fn odd_meshes() {
    let build = |positions: &[[f32; 3]], indices: &[u32]| build(&Mesh { positions, indices, ..Mesh::default() }, 2);
    assert_eq!(build(&[], &[]), Clusters::default());
    let p = [[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [f32::NAN, 0.0, 0.0]];
    assert_eq!(build(&p, &[0, 1, 2]).clusters.len(), 1);
    // One without size, one with no number, one past the end.
    assert_eq!(build(&p, &[0, 1, 1, 0, 1, 3, 0, 1, 9]).clusters.len(), 0);
    // The same triangle again and again, and a fan of many about one edge.
    assert_eq!(build(&p, &[0, 1, 2].repeat(500)).clusters.iter().filter(|c| c.level == 0).map(|c| c.triangles as usize).sum::<usize>(), 500);
    let fan: Vec<[f32; 3]> = [[0.0; 3], [0.0, 0.0, 1.0]].into_iter().chain((0..300).map(|i| [(i as f32).cos(), (i as f32).sin(), 0.5])).collect();
    build(&fan, &(2..302).flat_map(|i| [0, 1, i]).collect::<Vec<_>>());
    // Many apart from each other.
    let soup: Vec<[f32; 3]> = (0..9000).map(|i| [(i / 3) as f32 + (i % 3) as f32 * 0.3, (i % 3 % 2) as f32, 0.0]).collect();
    assert!(build(&soup, &(0..9000).collect::<Vec<_>>()).clusters.iter().all(|c| c.triangles > 0));
}

#[test]
fn what_a_view_draws_is_always_looked_at_and_has_room() {
    let m = meshes::statue();
    let made = build(&m.mesh(), 6);
    let list = pack(&m.mesh(), &made);
    let head = Head::read(&list).unwrap();
    assert_eq!(Head::len(&list[..Head::FIRST]), Some(head.mesh.start));
    assert_eq!(head.corners.end, list.len());
    assert_eq!(head.clusters as usize, head.chunks.len() * CHUNK);
    assert!(list[head.corners.clone()] == made.vertices);
    // Its first triangle names a cluster, but for those that fill up a chunk.
    let chunk_of: HashMap<u32, u32> = list[head.mesh.clone()].chunks_exact(10).take(head.clusters as usize).enumerate().filter(|(_, c)| c[9] >> 8 & 0xff > 0).map(|(i, c)| (c[8], (i / CHUNK) as u32)).collect();
    assert_eq!(chunk_of.len(), made.clusters.len());
    let [x, y, z, reach] = head.sphere;
    let most = head.most(Bend::NONE);
    let mut spared = false;
    for eye in eyes(&m) {
        let off = (0..3).map(|k| (eye.at[k] - [x, y, z][k]).powi(2)).sum::<f32>().sqrt();
        let worth = |far: f32| 0.25 / eye.scale * far.max(0.0);
        let (least, farthest) = (worth(off - reach) / SLACK, worth(off + reach) * SLACK);
        let looked: HashSet<u32> = head.chosen(least, farthest).collect();
        let cut = cut(&made, eye, 0.25);
        assert!(cut.iter().all(|c| looked.contains(&chunk_of[&made.clusters[*c as usize].first_triangle])));
        let drawn: u32 = cut.iter().map(|c| made.clusters[*c as usize].triangles as u32).sum();
        let [chunks, triangles, clusters] = most.of(least, farthest);
        assert!(looked.len() == chunks as usize && cut.len() <= clusters as usize && drawn > 0 && drawn <= triangles, "{drawn} of {triangles}");
        // Little more than there are at an error of the nearest all over.
        let all: u32 = made.clusters.iter().filter(|c| (c.made == ms_clusters::NONE || made.groups[c.made as usize].error <= least) && (c.parent == ms_clusters::NONE || made.groups[c.parent as usize].error > least)).map(|c| c.triangles as u32).sum();
        assert!(triangles >= all && triangles as f32 <= all as f32 * 1.05 + 2000.0, "{triangles} for {all}");
        spared |= looked.len() < head.chunks.len() / 2;
    }
    assert!(spared);
}

#[test]
fn a_list_that_says_what_cannot_be_is_refused() {
    let m = meshes::statue();
    let list = pack(&m.mesh(), &build(&m.mesh(), 6));
    let head = Head::len(&list).unwrap();
    assert!(Head::read(&list).is_some() && Head::read(&list[..head - 1]).is_none() && Head::read(&[]).is_none());
    // The head's counts.
    for at in [0, 1, 2, 3, 8, 9, 10, 12, 13, 14] {
        let mut wrong = list.clone();
        wrong[at] = u32::MAX - 7;
        assert!(Head::read(&wrong).is_none_or(|h| h.corners.end != list.len()), "{at}");
    }
}

#[test]
fn a_coarse_cut_is_closed_and_has_few_triangles() {
    let m = meshes::rock(300_000);
    let list = pack(&m.mesh(), &build(&m.mesh(), 4));
    let whole = m.indices.len();
    let sizes = [0.0, 0.003, 0.03, f32::MAX].map(|error| {
        let cut = coarse(&list, error).unwrap();
        let mut sides: HashMap<_, i32> = HashMap::new();
        for t in cut.chunks_exact(3) {
            let p = [t[0], t[1], t[2]].map(|v| place(m.positions[v as usize]));
            for k in 0..3 {
                let (a, b) = (p[k], p[(k + 1) % 3]);
                *sides.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
        assert!(sides.values().all(|n| *n == 0), "{error}");
        cut.len()
    });
    println!("{sizes:?} of {whole}");
    assert!(sizes.is_sorted_by(|a, b| a > b) && sizes[0] <= whole && sizes[2] * 20 < whole);
    assert!(coarse(&list[1..], 0.0).is_none());
}

#[test]
fn a_mesh_is_known_by_its_corners() {
    let m = meshes::hard();
    let of = key(&m.mesh());
    assert_eq!(key(&m.mesh()), of);
    let (mut moved, mut turned) = (m.positions.clone(), m.indices.clone());
    moved[7][1] += 1e-3;
    turned.swap(3, 4);
    assert_ne!(key(&Mesh { positions: &moved, ..m.mesh() }), of);
    assert_ne!(key(&Mesh { indices: &turned, ..m.mesh() }), of);
    assert_ne!(key(&Mesh { uvs: &[], ..m.mesh() }), of);
}

/// Triangles a view `far` off draws of a flat plate of 51,200, whose vertices have what `with` says of their place on it.
fn of_a_plate(far: f32, with: impl Fn(&mut Made, f32)) -> usize {
    let side = 161u32;
    let mut m = Made::default();
    for (x, y) in (0..side * side).map(|i| ((i % side) as f32 / 160.0 - 0.5, (i / side) as f32 / 160.0 - 0.5)) {
        m.positions.push([x, y, 0.0]);
        m.normals.push([0.0, 0.0, 1.0]);
        with(&mut m, x);
    }
    m.indices = (0..side - 1).flat_map(|j| (0..side - 1).map(move |i| j * side + i)).flat_map(|v| [v, v + 1, v + side, v + side, v + 1, v + side + 1]).collect();
    let c = build(&m.mesh(), 1);
    cut(&c, Eye { at: [0.0, 0.0, far], scale: 1500.0 }, 0.25).iter().map(|i| c.clusters[*i as usize].triangles as usize).sum()
}

/// No place is off however few triangles are left, but the light, the colour or a picture on it would be.
#[test]
fn what_a_flat_plate_shows_stays_while_it_is_seen() {
    let ripple = |turn: f32| move |m: &mut Made, x: f32| {
        let (s, c) = (turn * (x * 60.0).sin()).sin_cos();
        *m.normals.last_mut().unwrap() = [s, 0.0, c];
    };
    let stripes = |m: &mut Made, x: f32| m.colors.push([0.5 + 0.5 * (x * 60.0).sin(), 0.2, 0.2]);
    let picture = |by: f32| move |m: &mut Made, x: f32| {
        let y = m.positions.last().unwrap()[1];
        m.uvs.push([x * 3.0 + y + by * (x * 60.0).sin(), y]);
    };
    let (all, few) = (51_200, 2_500);
    assert!(of_a_plate(2.0, ripple(0.0)) < few);
    assert!(of_a_plate(2.0, picture(0.0)) < few);
    for (name, near, far) in [
        ("light", of_a_plate(2.0, ripple(0.3)), of_a_plate(1000.0, ripple(0.3))),
        ("colour", of_a_plate(2.0, stripes), of_a_plate(1000.0, stripes)),
    ] {
        assert!(near > all / 4 && far < few, "{name}: {near}, {far}");
    }
    let (near, far) = (of_a_plate(2.0, picture(0.03)), of_a_plate(1000.0, picture(0.03)));
    assert!(near > few && far < few, "a picture: {near}, {far}");
}

#[test]
fn a_model_file_says_the_version_of_its_clusters() {
    let m = meshes::statue();
    let made = pack(&m.mesh(), &build(&m.mesh(), 6));
    assert!(include_str!("../../../web/src/r3d/gltf.ts").contains(&format!("CLUSTERS_VERSION = {};", made[0] & 0xffff)));
}
