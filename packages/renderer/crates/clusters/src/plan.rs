//! What there is to do, tile after tile and round after round. It knows nothing of who does it: threads here, or workers
//! that share no memory and are sent a `Raw` and send back a `Part`.

use crate::reduce::Sample;
use crate::tile::{Names, OWN, Part, Raw, Top};
use crate::tiles::{Tiling, join, shared, tiling};
use crate::{Cluster, Clusters, Mesh, NONE};

pub struct Plan<'a> {
    pub(crate) mesh: Mesh<'a>,
    round: usize,
    near: f32,
    tiling: Tiling,
    /// Of the rounds after the first.
    jobs: Vec<Vec<u32>>,
    tops: Vec<Top>,
    tris: Vec<[u32; 3]>,
    samples: Vec<Sample>,
    pub out: Clusters,
}

impl<'a> Plan<'a> {
    pub fn new(mesh: Mesh<'a>, threads: usize) -> Plan<'a> {
        let tiling = tiling(&mesh, threads);
        Plan { mesh, round: 0, near: tiling.near, tiling, jobs: Vec::new(), tops: Vec::new(), tris: Vec::new(), samples: Vec::new(), out: Clusters::default() }
    }

    pub fn tiles(&self) -> usize {
        if self.round == 0 { self.tiling.tiles } else { self.jobs.len() }
    }

    /// Whether this round's only tile goes on to the end.
    pub fn last(&self) -> bool {
        self.tiles() == 1
    }

    pub fn raw(&self, tile: usize) -> Raw {
        if self.round == 0 {
            return self.tiling.raw(&self.mesh, tile);
        }
        let tops = self.jobs[tile].iter().map(|t| &self.tops[*t as usize]);
        let mut raw = Raw::default();
        let mut names = Names::new(tops.clone().map(|t| t.count as usize * 3 + t.samples as usize).sum::<usize>());
        for t in tops {
            raw.tops.push(Top { first: raw.tris.len() as u32, first_sample: raw.samples.len() as u32, ..*t });
            raw.tris.extend(t.tris(&self.tris).iter().map(|t| t.map(|v| names.number(v))));
            raw.samples.extend(t.samples(&self.samples).iter().map(|s| Sample { at: names.number(s.at), ..*s }));
        }
        raw.take(&self.mesh, names.names);
        raw
    }

    /// Per tile, which places of its edge stay: others have them too, be it another tile, another part or the other side of a seam.
    pub fn shared(&self, edges: &[Vec<[u32; 3]>]) -> Vec<Vec<bool>> {
        if self.mesh.part {
            return edges.iter().map(|e| vec![true; e.len()]).collect();
        }
        shared(edges, self.near)
    }

    /// What came of all tiles, in their order. Whether there is another round.
    pub fn take(&mut self, parts: Vec<Part>) -> bool {
        let last = self.last();
        let (mut tops, mut tris, mut samples) = (Vec::new(), Vec::new(), Vec::new());
        for p in parts {
            let own = self.out.clusters.len() as u32;
            let (first, first_sample) = (tris.len() as u32, samples.len() as u32);
            tops.extend(p.tops.iter().map(|t| Top {
                id: if t.id & OWN != 0 { (t.id & !OWN) + own } else { t.id },
                first: t.first + first,
                first_sample: t.first_sample + first_sample,
                ..*t
            }));
            tris.extend_from_slice(&p.top_tris);
            samples.extend_from_slice(&p.top_samples);
            self.out.add(p);
        }
        (self.tops, self.tris, self.samples) = (tops, tris, samples);
        self.jobs = if last || self.tops.is_empty() { Vec::new() } else { join(&self.tops, self.round) };
        self.round += 1;
        self.tiling = Tiling::default();
        !self.jobs.is_empty()
    }
}

impl Clusters {
    fn add(&mut self, part: Part) {
        let (groups, vertices, triangles) = (self.groups.len() as u32, self.vertices.len() as u32, self.triangles.len() as u32 / 3);
        let group = |g: u32| if g == NONE { g } else { g + groups };
        for (id, parent) in part.parents {
            self.clusters[id as usize].parent = group(parent);
        }
        self.clusters.extend(part.clusters.into_iter().map(|c| Cluster {
            made: group(c.made),
            parent: group(c.parent),
            first_vertex: c.first_vertex + vertices,
            first_triangle: c.first_triangle + triangles,
            ..c
        }));
        self.groups.extend(part.groups);
        self.vertices.extend(part.vertices);
        self.triangles.extend(part.triangles);
    }
}
