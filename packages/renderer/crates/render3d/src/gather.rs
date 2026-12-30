//! Equal objects drawn one by one, a wall of bricks or a crowd, gathered into one draw with a copy for each.

use std::collections::HashMap;

use glam::{Mat3, Mat4};

use crate::material::{Blend, MaterialDesc, MaterialKind};
use crate::scene::{Casts, Draw, DrawKind, GeometryDesc};

/// How many there are before it is worth it. Where two faces lie in one plane the later one shows, and few enough to have been put
/// there one by one keep their turn.
const MANY: usize = 32;

/// What two draws have in common that look the same: the scope they are in, their geometry, material and shadows, and their turn.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Alike {
    scope: u32,
    geometry: u32,
    material: u32,
    cast: Casts,
    receive: bool,
    turn: u32,
}

/// The materials of a stream by their words, and which draws are alike.
#[derive(Default)]
pub(crate) struct Gather<'a> {
    materials: Vec<(&'a [u32], MaterialDesc)>,
    alike: HashMap<Alike, Vec<usize>>,
}

/// Among how many of the last materials one is looked for.
const LATELY: usize = 16;

impl<'a> Gather<'a> {
    /// The material whose words `words` begins with, which one it is and how many words it takes, if it was read before.
    pub(crate) fn material(&self, words: &[u32]) -> Option<(u32, usize, &MaterialDesc)> {
        let from = self.materials.len().saturating_sub(LATELY);
        self.materials[from..].iter().enumerate().rev().find(|(_, (w, _))| words.starts_with(w)).map(|(k, (w, m))| ((from + k) as u32, w.len(), m))
    }

    pub(crate) fn learn(&mut self, words: &'a [u32], material: &MaterialDesc) -> u32 {
        self.materials.push((words, material.clone()));
        self.materials.len() as u32 - 1
    }

    /// Notes the draw at `at`, made of `material`, where it may go with others like it.
    pub(crate) fn note(&mut self, at: usize, d: &Draw, scope: u32, material: u32) {
        let GeometryDesc::Ref(geometry) = d.geometry else { return };
        if d.kind != DrawKind::Mesh || !d.parts.is_empty() || !d.instances.is_empty() || d.list.is_some() || !plain(&d.materials[0]) || Mat3::from_mat4(d.world).determinant() <= 0.0 {
            return;
        }
        let key = Alike { scope, geometry, material, cast: d.cast_shadow, receive: d.receive_shadow, turn: d.render_order.to_bits() };
        self.alike.entry(key).or_default().push(at);
    }

    /// Makes one draw of each lot, at the place of its first.
    pub(crate) fn gather(self, draws: &mut Vec<Draw>) {
        let mut gone = vec![false; draws.len()];
        for lot in self.alike.into_values().filter(|l| l.len() >= MANY) {
            let worlds: Vec<Mat4> = lot.iter().map(|k| draws[*k].world).collect();
            lot[1..].iter().for_each(|k| gone[*k] = true);
            let d = &mut draws[lot[0]];
            (d.world, d.instances, d.gathered) = (Mat4::IDENTITY, worlds, true);
        }
        let mut gone = gone.into_iter();
        draws.retain(|_| !gone.next().unwrap_or(false));
    }
}

/// Whether it looks the same on each of many as on each alone: it hides what is behind it, lets no light through, and has nothing
/// that goes by which copy it is on or where that stands.
fn plain(m: &MaterialDesc) -> bool {
    matches!(m.kind, MaterialKind::Lit | MaterialKind::Toon)
        && m.surface.is_none()
        && m.visible
        && !m.transparent
        && !m.wireframe
        && m.blend == Blend::Normal
        && m.depth_test
        && m.depth_write
        && m.emission.max_element() <= 0.0
        && m.mirror.amount <= 0.0
        && m.layers.is_empty()
        && !m.glassy()
        && !m.scatters(false)
}
