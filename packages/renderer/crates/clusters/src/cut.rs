//! Which clusters a view draws: what the GPU works out per cluster, here for tests and for reference.

use crate::{Cluster, Clusters, Group, NONE};

/// Where from, and how many pixels a length of one is at a distance of one.
#[derive(Clone, Copy)]
pub struct Eye {
    pub at: [f32; 3],
    pub scale: f32,
}

impl Eye {
    /// An error in pixels, at most, wherever it is in its group.
    pub fn sees(&self, g: &Group) -> f32 {
        let d: f32 = (0..3).map(|k| (g.sphere[k] - self.at[k]) * (g.sphere[k] - self.at[k])).sum::<f32>().sqrt() - g.sphere[3];
        if g.error == 0.0 { 0.0 } else { g.error * self.scale / d.max(1e-6 * g.sphere[3]).max(f32::MIN_POSITIVE) }
    }
}

/// The clusters whose error is `pixels` at most where that of their parents is more.
pub fn cut(c: &Clusters, eye: Eye, pixels: f32) -> Vec<u32> {
    let fine: Vec<bool> = c.groups.iter().map(|g| eye.sees(g) <= pixels).collect();
    (0..c.clusters.len() as u32)
        .filter(|i| {
            let c = &c.clusters[*i as usize];
            (c.made == NONE || fine[c.made as usize]) && !(c.parent != NONE && fine[c.parent as usize])
        })
        .collect()
}

/// Whether an eye there sees none of its triangles from the front.
pub fn faces_away(c: &Cluster, eye: [f32; 3]) -> bool {
    let d = [0, 1, 2].map(|k| c.sphere[k] - eye[k]);
    let long = d.iter().map(|v| v * v).sum::<f32>().sqrt();
    let along: f32 = (0..3).map(|k| d[k] * c.cone[k] as f32 / 127.0).sum();
    c.cone[3] < 127 && along >= c.cone[3] as f32 / 127.0 * long + c.sphere[3]
}
