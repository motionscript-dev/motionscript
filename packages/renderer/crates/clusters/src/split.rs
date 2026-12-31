//! Things cut in halves by where they are, until few enough are left together.

#[derive(Clone, Copy, Default)]
pub struct At {
    pub p: [f32; 3],
    pub item: u32,
}

/// Puts `items` in an order where every run between two of `ends` holds at most `most` and lies close together. All but
/// the last few runs are full. `lean` moves the first cut off the middle.
pub fn split(items: &mut [At], most: usize, lean: f32, ends: &mut Vec<usize>) {
    let before = ends.last().copied().unwrap_or(0);
    cut(items, most, lean, before, ends);
}

fn cut(items: &mut [At], most: usize, lean: f32, before: usize, ends: &mut Vec<usize>) {
    let runs = items.len().div_ceil(most);
    if runs <= 1 {
        ends.push(before + items.len());
        return;
    }
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    for i in items.iter() {
        for k in 0..3 {
            lo[k] = lo[k].min(i.p[k]);
            hi[k] = hi[k].max(i.p[k]);
        }
    }
    let wide = [0, 1, 2].map(|k| hi[k] - lo[k]);
    let k = if wide[0] >= wide[1] && wide[0] >= wide[2] { 0 } else if wide[1] >= wide[2] { 1 } else { 2 };
    let left = ((runs as f32 * lean).round() as usize).clamp(1, runs - 1) * most;
    items.select_nth_unstable_by(left, |a, b| a.p[k].total_cmp(&b.p[k]).then(a.item.cmp(&b.item)));
    let (a, b) = items.split_at_mut(left);
    cut(a, most, 0.5, before, ends);
    cut(b, most, 0.5, before + left, ends);
}
