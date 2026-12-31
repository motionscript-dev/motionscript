//! The lamps past the first sixteen lights, and the grid that says which of them reach a place (`mesh/lamps.wgsl`).

use super::lights::{casts, strength};
use super::*;

/// How many there are at most.
pub(super) const MOST_LAMPS: usize = 256 - MAX_LIGHTS;
/// How many of those that cast by themselves stay among the first: more than get a shadow map, as one may have nothing to show.
const CASTING: usize = 2 * MAX_SHADOWS;
/// Cells of the grid at most.
const CELLS: usize = 4096;
/// Of a lamp in the grid, and of the grid itself, in the stack buffer.
const LAMP_VEC4S: usize = 4;
const HEAD_VEC4S: usize = 2;
/// Lamps a number of a cell tells of: a float holds as many bits exactly.
const BITS: usize = 20;
/// A lamp without a `distance` ends where its light is so much of white: a sixteenth of a step of a picture's 256.
const LEAST: f32 = 1.0 / 4096.0;

/// Whether a light is a lamp or a spot and nothing more, which is all the grid holds.
fn plain(l: &Light) -> bool {
    matches!(l.kind, LightKind::Point | LightKind::Spot) && l.script.is_none() && l.shade.is_none()
}

/// Takes the lamps out of `lights` that are lit from the grid, where there are more lights than a frame has places. All that a lamp
/// in the grid can't be stays: other lights, those with a script, those that may get a shadow map, and the one a shader may mean by
/// the main one. `studio`: how many panels want a place too.
pub(super) fn split(lights: &mut Vec<Light>, shadows: bool, studio: usize, issues: &mut Vec<String>) -> Vec<Light> {
    if lights.iter().filter(|l| l.kind != LightKind::Ambient).count() <= MAX_LIGHTS {
        return Vec::new();
    }
    let others = lights.iter().filter(|l| l.kind != LightKind::Ambient && !plain(l)).count();
    let mut room = MAX_LIGHTS.saturating_sub(others + studio);
    let mut stays: Vec<bool> = lights.iter().map(|l| !plain(l)).collect();
    let mut lamps: Vec<usize> = (0..lights.len()).filter(|i| plain(&lights[*i])).collect();
    lamps.sort_by(|a, b| strength(&lights[*b]).total_cmp(&strength(&lights[*a])));
    let main = [true, false].map(|whole| lamps.iter().copied().find(|i| lights[*i].only.is_none() == whole));
    let casting = |asked: bool| {
        let lights = &*lights;
        lamps.iter().copied().filter(move |i| shadows && casts(&lights[*i]) && (lights[*i].shadow == Casts::Asked) == asked)
    };
    let wanted: Vec<usize> = main.into_iter().flatten().chain(casting(true)).chain(casting(false).take(CASTING)).collect();
    let mut left = lamps.iter().filter(|i| lights[**i].color.max_element() > 0.0).count();
    let needed = wanted.len();
    // Then whatever the grid has no room for.
    for (k, i) in wanted.into_iter().chain(lamps.iter().copied()).enumerate() {
        if room > 0 && !stays[i] && (k < needed || left > MOST_LAMPS) {
            stays[i] = true;
            room -= 1;
            left -= (lights[i].color.max_element() > 0.0) as usize;
        }
    }
    let mut stays = stays.into_iter();
    let (first, mut lamps): (Vec<Light>, Vec<Light>) = std::mem::take(lights).into_iter().partition(|_| stays.next().unwrap());
    *lights = first;
    lamps.retain(|l| l.color.max_element() > 0.0);
    if lamps.len() > MOST_LAMPS {
        let over = lamps.len() - MOST_LAMPS;
        issues.push(format!("a scene takes {} lights beside its ambient ones, at most {MAX_LIGHTS} of them other than lamps and spots, and this one has {over} too many: the last lamps are left out", MAX_LIGHTS + MOST_LAMPS));
        lamps.truncate(MOST_LAMPS);
    }
    lamps
}

/// How far a lamp's light goes. `exposure`: what the picture multiplies it by.
fn reach(l: &Light, exposure: f32) -> f32 {
    if l.distance > 0.0 { l.distance } else { (l.color.max_element() * exposure * std::f32::consts::FRAC_1_PI / LEAST).sqrt() }
}

/// The lamps and their grid as `mesh/lamps.wgsl` reads them. The outermost cells go on without end, so there is no outside. `list`:
/// which list of objects a lamp is for.
pub(super) fn grid(lamps: &[Light], exposure: f32, list: impl Fn(&Light) -> u32) -> Vec<[f32; 4]> {
    let reaches: Vec<f32> = lamps.iter().map(|l| reach(l, exposure)).collect();
    // One that reaches far over all others would make the cells of them all large.
    let mut sorted = reaches.clone();
    sorted.sort_by(f32::total_cmp);
    let usual = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
    let (mut lo, mut hi) = (Vec3::INFINITY, Vec3::NEG_INFINITY);
    for (l, r) in lamps.iter().zip(&reaches) {
        (lo, hi) = (lo.min(l.position - r.min(usual)), hi.max(l.position + r.min(usual)));
    }
    let size = (hi - lo).max(Vec3::splat(1e-3));
    let mut side = (size.x * size.y * size.z / CELLS as f32).cbrt().max(size.max_element() / CELLS as f32);
    let sides = |side: f32| (size / side).ceil().max(Vec3::ONE);
    while sides(side).element_product() > CELLS as f32 {
        side *= 1.05;
    }
    let dims = sides(side).to_array().map(|d| d as usize);
    let vec4s = lamps.len().div_ceil(4 * BITS);
    let mut out = Vec::with_capacity(HEAD_VEC4S + LAMP_VEC4S * lamps.len() + vec4s * dims[0] * dims[1] * dims[2]);
    out.push(v4(lo, 1.0 / side));
    out.push([dims[0] as f32, dims[1] as f32, dims[2] as f32, lamps.len() as f32]);
    for (l, r) in lamps.iter().zip(&reaches) {
        let u = LightU::lamp(l);
        out.push(v4(l.position, list(l) as f32));
        out.push(v4(l.color, l.distance));
        out.push([u.direction[0], u.direction[1], u.direction[2], u.params[1]]);
        out.push([u.params[2], u.params[3], if l.distance > 0.0 { 0.0 } else { *r }, u.info[0]]);
    }
    let mut bits = vec![0u32; 4 * vec4s * dims[0] * dims[1] * dims[2]];
    // How far a cell is from `p` along one side, nothing where it goes on that way without end.
    let away = |k: usize, count: usize, p: f32| {
        let near = if k == 0 { 0.0 } else { (k as f32 * side - p).max(0.0) };
        let far = if k + 1 == count { 0.0 } else { (p - (k + 1) as f32 * side).max(0.0) };
        near.max(far)
    };
    for (i, (l, r)) in lamps.iter().zip(&reaches).enumerate() {
        let p = l.position - lo;
        // A little more, as the shader rounds its own way.
        let r = r * 1.001 + side * 1e-3;
        let (word, bit) = (i / BITS, 1 << (i % BITS));
        for z in 0..dims[2] {
            let left = r * r - away(z, dims[2], p.z).powi(2);
            for y in 0..dims[1] {
                let left = left - away(y, dims[1], p.y).powi(2);
                if left < 0.0 {
                    continue;
                }
                let half = left.sqrt();
                let column = |x: f32| (x / side).floor().clamp(0.0, (dims[0] - 1) as f32) as usize;
                for x in column(p.x - half)..=column(p.x + half) {
                    bits[4 * vec4s * (x + dims[0] * (y + dims[1] * z)) + word] |= bit;
                }
            }
        }
    }
    out.extend(bits.chunks_exact(4).map(|c| [c[0] as f32, c[1] as f32, c[2] as f32, c[3] as f32]));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lamp(position: Vec3, color: f32, distance: f32) -> Light {
        Light { kind: LightKind::Point, color: Vec3::splat(color), measured: 1.0, ground: Vec3::ZERO, position, target: Vec3::ZERO, distance, angle: std::f32::consts::PI, penumbra: 0.0, shadow: Casts::No, size: 0.0, half_width: Vec3::ZERO, half_height: Vec3::ZERO, script: None, shade: None, share: 1.0, only: None }
    }

    /// Those of the cell `p` is in, as the shader finds them.
    fn near(grid: &[[f32; 4]], p: Vec3) -> Vec<usize> {
        let (lo, dims) = (grid[0], grid[1]);
        let c: [usize; 3] = std::array::from_fn(|a| ((p[a] - lo[a]) * lo[3]).clamp(0.0, dims[a] - 1.0) as usize);
        let n = dims[3] as usize;
        let vec4s = n.div_ceil(80);
        let at = 2 + 4 * n + vec4s * (c[0] + dims[0] as usize * (c[1] + dims[1] as usize * c[2]));
        (0..n).filter(|i| grid[at + i / 80][i % 80 / 20] as u32 >> (i % 20) & 1 != 0).collect()
    }

    fn random(k: u32) -> f32 {
        (((k as f32 + 0.5) * 12.9898).sin() * 43758.547).rem_euclid(1.0)
    }

    #[test]
    fn a_cell_has_all_that_reach_it() {
        for (count, distance, spread) in [(1, 3.0, 10.0), (240, 4.0, 60.0), (240, 0.0, 60.0), (97, 2.0, 0.0), (33, 500.0, 5.0)] {
            let at = |k: u32| Vec3::new(random(k), random(k + 1000) * 0.1, random(k + 2000)) * spread;
            let lamps: Vec<Light> = (0..count).map(|k| lamp(at(k), if k % 7 == 0 { 40.0 } else { 0.01 }, distance * (0.5 + random(k + 3000)))).collect();
            let grid = grid(&lamps, 1.0, |_| 0);
            assert!(grid[1][0] * grid[1][1] * grid[1][2] <= CELLS as f32);
            let mut most = 0;
            for k in 0..4000 {
                let p = (Vec3::new(random(k + 5000), random(k + 9100), random(k + 13300)) * 1.6 - 0.3) * spread.max(1.0);
                let there = near(&grid, p);
                most = most.max(there.len());
                for (i, l) in lamps.iter().enumerate() {
                    assert!(p.distance(l.position) > reach(l, 1.0) || there.contains(&i), "lamp {i} of {count} is missing at {p}");
                }
            }
            assert!(distance != 4.0 || most < 60, "{most} in one cell");
        }
    }

    #[test]
    fn what_needs_a_place_of_its_own_keeps_it() {
        let mut lights: Vec<Light> = (0..300).map(|k| lamp(Vec3::X * k as f32, if k == 200 { 9.0 } else { 1.0 }, 1.0)).collect();
        lights[70].shadow = Casts::Asked;
        lights[90].kind = LightKind::Directional;
        lights[100].kind = LightKind::Ambient;
        lights[110].color = Vec3::ZERO;
        let mut issues = Vec::new();
        let lamps = split(&mut lights, true, 1, &mut issues);
        assert_eq!(lights.iter().map(|l| l.position.x as u32).collect::<Vec<_>>(), (0..12).chain([70, 90, 100, 200]).collect::<Vec<_>>());
        assert_eq!((lamps.len(), lamps[0].position.x, issues.len()), (MOST_LAMPS, 12.0, 1));
        let mut all: Vec<Light> = (0..256).map(|k| lamp(Vec3::X * k as f32, 1.0, 1.0)).collect();
        assert_eq!((split(&mut all, true, 0, &mut Vec::new()).len(), all.len()), (MOST_LAMPS, MAX_LIGHTS));
        let mut few: Vec<Light> = (0..16).map(|k| lamp(Vec3::X * k as f32, 1.0, 1.0)).collect();
        assert!(split(&mut few, true, 1, &mut issues).is_empty() && few.len() == 16);
        let mut casting: Vec<Light> = (0..40).map(|k| Light { shadow: Casts::Default, ..lamp(Vec3::X, k as f32 + 1.0, 1.0) }).collect();
        assert_eq!((split(&mut casting, true, 0, &mut issues).len(), casting.len()), (32, 8));
    }
}
