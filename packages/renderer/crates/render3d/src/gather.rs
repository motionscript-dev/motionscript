//! Equal objects drawn one by one, a wall of bricks or a crowd, gathered into one draw with a copy for each.

use foldhash::{HashMap, HashSet};

use glam::{Mat3, Mat4};

use crate::material::{Blend, MaterialDesc, MaterialKind};
use crate::scene::{Casts, Draw, DrawKind, GeometryDesc, Light, PostDesc};

/// How many there are before it is worth it. Where two faces lie in one plane the later one shows, and few enough to have been put
/// there one by one keep their turn.
const MANY: usize = 32;

/// What two draws have in common that look the same: their geometry, material and shadows, and their turn.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Alike {
    geometry: u32,
    material: u32,
    cast: Casts,
    receive: bool,
    turn: u32,
    /// What moves otherwise is smeared otherwise.
    motion: u32,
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
    pub(crate) fn note(&mut self, at: usize, d: &Draw, material: u32) {
        let GeometryDesc::Ref(geometry) = d.geometry else { return };
        if d.kind != DrawKind::Mesh || !d.parts.is_empty() || !d.instances.is_empty() || d.list.is_some() || !plain(&d.materials[0]) || Mat3::from_mat4(d.world).determinant() <= 0.0 {
            return;
        }
        let key = Alike { geometry, material, cast: d.cast_shadow, receive: d.receive_shadow, turn: d.render_order.to_bits(), motion: d.motion };
        self.alike.entry(key).or_default().push(at);
    }

    /// Makes one draw of each lot, at the place of its first.
    pub(crate) fn gather(self, draws: &mut Vec<Draw>, lights: &[Light], post: &[PostDesc]) {
        let mut gone = vec![false; draws.len()];
        let outlined = post.iter().filter_map(|p| if let PostDesc::Outline(o) = p { o.only.as_ref() } else { None });
        let some: Vec<_> = lights.iter().filter_map(|l| l.only.as_ref()).chain(outlined).collect();
        // Those a light or an outline is for don't go with the others.
        let apart = |lot: Vec<usize>, draws: &[Draw]| {
            if some.is_empty() {
                return vec![lot];
            }
            let mut by: HashMap<Vec<bool>, Vec<usize>> = HashMap::default();
            lot.into_iter().for_each(|k| by.entry(some.iter().map(|only| only.binary_search(&draws[k].made.0).is_ok()).collect()).or_default().push(k));
            by.into_values().collect()
        };
        let lots: Vec<Vec<usize>> = self.alike.into_values().filter(|l| l.len() >= MANY).flat_map(|lot| apart(lot, draws)).filter(|l| l.len() >= MANY).collect();
        for lot in lots {
            let worlds: Vec<Mat4> = lot.iter().map(|k| draws[*k].world).collect();
            let members = lot.iter().map(|k| (draws[*k].made.0, draws[*k].order)).collect();
            lot[1..].iter().for_each(|k| gone[*k] = true);
            let d = &mut draws[lot[0]];
            (d.world, d.instances, d.members) = (Mat4::IDENTITY, worlds, members);
        }
        let mut gone = gone.into_iter();
        draws.retain(|_| !gone.next().unwrap_or(false));
    }
}

impl Draw {
    pub(crate) fn gathered(&self) -> bool {
        !self.members.is_empty()
    }
}

/// Has each gathered draw whose op is one of `ops`, or any where that is `None`, stand by itself again: to be told from the others.
pub(crate) fn part(draws: &mut Vec<Draw>, ops: Option<&HashSet<u32>>) {
    let mut alone = Vec::new();
    draws.retain_mut(|d| {
        let wanted = |m: &(u32, u32)| ops.is_none_or(|ops| ops.contains(&m.0));
        if !d.members.iter().any(wanted) {
            return true;
        }
        let all: Vec<_> = std::mem::take(&mut d.members).into_iter().zip(std::mem::take(&mut d.instances)).collect();
        let (out, left): (Vec<_>, Vec<_>) = all.into_iter().partition(|(m, _)| wanted(m));
        alone.extend(out.into_iter().map(|((op, order), world)| Draw { world, order, made: (op, 0), ..d.clone() }));
        let Some(((op, order), _)) = left.first().copied() else { return false };
        (d.made, d.order) = ((op, 0), order);
        (d.members, d.instances) = left.into_iter().unzip();
        true
    });
    draws.append(&mut alone);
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

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec3;

    #[test]
    fn those_asked_for_stand_by_themselves_again() {
        let one = |k: u32| Draw {
            motion: 0,
            kind: DrawKind::Mesh,
            geometry: GeometryDesc::Ref(9),
            materials: vec![MaterialDesc::default()],
            parts: Vec::new(),
            world: Mat4::from_translation(Vec3::X * k as f32),
            unit: Vec3::ONE,
            instances: Vec::new(),
            instance_colors: Vec::new(),
            list: None,
            members: Vec::new(),
            cast_shadow: Casts::Default,
            receive_shadow: true,
            render_order: 0.0,
            order: k,
            made: (k, 0),
            particles: None,
            size: Vec3::ONE,
            indirect: None,
            deform: None,
            model: None,
            copies: None,
            unseen: false,
        };
        let mut gather = Gather::default();
        let mut draws: Vec<Draw> = (0..40).map(one).collect();
        draws.iter().enumerate().for_each(|(k, d)| gather.note(k, d, 0));
        gather.gather(&mut draws, &[], &[]);
        assert_eq!((draws.len(), draws[0].instances.len()), (1, 40));
        part(&mut draws, Some(&HashSet::from_iter([0, 7, 99])));
        let there = |d: &Draw| (d.made.0, d.order, d.members.len(), d.world.w_axis.x);
        assert_eq!(draws.iter().map(there).collect::<Vec<_>>(), [(1, 1, 38, 0.0), (0, 0, 0, 0.0), (7, 7, 0, 7.0)]);
        assert_eq!(draws[0].instances[5].w_axis.x, 6.0);
        part(&mut draws, None);
        assert_eq!((draws.len(), draws.iter().all(|d| !d.gathered() && d.world.w_axis.x == d.order as f32)), (40, true));
    }
}
