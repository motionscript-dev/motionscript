//! What each of a frame's views sees of what it draws. A copy is left out of a view only where all of the box around it is
//! beside or behind that view; of a light's map also where no view could see a shadow of it.

use super::*;
use copies::Pixels;
use draws::Placed;

/// Copies one after another that a view draws.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Run {
    pub(super) first: u32,
    pub(super) count: u32,
}

/// Which view a pass draws copies for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum View {
    Picture,
    Wide,
    Mirror,
    /// A shadow map, by place.
    Shadow(usize),
}

impl View {
    pub(super) fn index(self) -> usize {
        match self {
            View::Picture => 0,
            View::Wide => 1,
            View::Mirror => 2,
            View::Shadow(k) => 3 + k,
        }
    }
}

/// How many copies of a draw are looked at to tell how much of the picture they cover.
const TELLING: u32 = 4096;

/// How many views a frame with so many maps has at most.
fn views(maps: usize) -> usize {
    View::Shadow(maps).index()
}

/// As bits, the views that aren't a light's.
const EYES: u32 = 0b111;

/// The planes around what a view shows, which is on the positive side of all of them. The first is the eye's, the last the far end of
/// a light's map.
#[derive(Clone, Copy)]
pub(super) struct Sides([Vec4; 6], [Lanes; 2]);

/// Four planes at once: their normals' parts, how long each part is, and where they stand.
#[derive(Clone, Copy)]
struct Lanes {
    n: [Vec4; 3],
    long: [Vec4; 3],
    d: Vec4,
}

impl Lanes {
    fn new(planes: [Vec4; 4]) -> Lanes {
        let rows = Mat4::from_cols_array_2d(&planes.map(|p| p.to_array())).transpose();
        let n = [rows.x_axis, rows.y_axis, rows.z_axis];
        Lanes { n, long: n.map(Vec4::abs), d: rows.w_axis }
    }

    fn miss(&self, m: Vec3, h: Vec3) -> bool {
        let ([a, b, c], [u, v, w]) = (self.n, self.long);
        (a * m.x + b * m.y + c * m.z + self.d + (u * h.x + v * h.y + w * h.z)).cmplt(Vec4::ZERO).any()
    }
}

impl Sides {
    /// `map`: a light's, in which what is farther than it reaches is not. What is nearer than it begins still casts.
    pub(super) fn of(view_proj: Mat4, map: bool) -> Sides {
        let r = view_proj.transpose();
        let all @ [a, b, c, d, e, f] = [r.w_axis, r.w_axis + r.x_axis, r.w_axis - r.x_axis, r.w_axis + r.y_axis, r.w_axis - r.y_axis, if map { r.w_axis - r.z_axis } else { Vec4::W }];
        Sides(all, [Lanes::new([a, b, c, d]), Lanes::new([e, f, e, f])])
    }

    /// The same, and no farther than `end`.
    fn up_to(self, end: Vec4) -> Sides {
        let Sides([a, b, c, d, e, _], _) = self;
        Sides([a, b, c, d, e, end], [Lanes::new([a, b, c, d]), Lanes::new([e, end, e, end])])
    }

    /// Whether no part of a box is between them. A box that isn't finite is never missed.
    pub(super) fn miss(&self, middle: Vec3, half: Vec3) -> bool {
        self.1.iter().any(|l| l.miss(middle, half))
    }

    /// How deep in the view the nearest of a box is.
    pub(super) fn nearest(&self, middle: Vec3, half: Vec3) -> f32 {
        self.0[0].dot(middle.extend(1.0)) - self.0[0].truncate().abs().dot(half)
    }
}

/// Which way a light's shadows fall.
#[derive(Clone, Copy)]
pub(super) enum Shines {
    /// Alike everywhere, a sun's.
    Along(Vec3),
    /// Away from a lamp there. Its shadows blur by at most this much of how far off they fall.
    From(Vec3, f32),
    /// From all over a panel: what its map holds says too little of where they fall.
    Around,
}

impl Shines {
    pub(super) fn of(map: &shadows::Layer) -> Shines {
        let rows = map.view_proj.transpose();
        if map.panel {
            return Shines::Around;
        }
        if rows.w_axis.truncate() == Vec3::ZERO {
            return Shines::Along(rows.z_axis.truncate().normalize_or_zero());
        }
        // Where all lines through its map meet.
        let at = map.view_proj.inverse().z_axis;
        Shines::From(at.truncate() / at.w, (map.uniform.reach[2] + 32.0) * map.uniform.reach[3])
    }
}

/// A light's map, and what of the shadows in it can be seen.
pub(super) struct Map<'a> {
    /// How many texels a metre is, one metre off where its light is a lamp.
    pub(super) texels: f32,
    /// All that the frame is seen through.
    pub(super) views: &'a [Sides],
    /// Nothing is lower, for a shadow to fall on.
    pub(super) lowest: f32,
    pub(super) shines: Shines,
}

impl Map<'_> {
    /// `size`: how many texels it is across.
    pub(super) fn new(view_proj: Mat4, size: u32, views: &[Sides], lowest: f32, shines: Shines) -> Map<'_> {
        Map { texels: view_proj.transpose().y_axis.truncate().length() * size as f32 * 0.5, views, lowest, shines }
    }

    /// Whether no view sees a shadow of anything within `half` of `at`, of which none falls past `end`: a lawn is mostly beside and
    /// behind the eye.
    fn shades_nothing(&self, end: Vec4, at: Vec3, half: Vec3) -> bool {
        // Which way its shadows fall, in a cone about `way`.
        let (way, off, cone) = match self.shines {
            Shines::Along(way) => (way, 0.0, (1.0, 0.0)),
            Shines::From(lamp, _) => {
                let (way, off) = ((at - lamp).normalize_or_zero(), at.distance(lamp));
                let wide = half.length() / off;
                // The lamp is among them.
                if !(wide < 0.9) {
                    return false;
                }
                (way, off, ((1.0 - wide * wide).sqrt(), wide))
            }
            Shines::Around => return false,
        };
        // The most of the way along `n` that any of them goes.
        let along = |n: Vec3| {
            let (long, cos) = (n.length(), n.dot(way));
            if cos >= long * cone.0 { long } else { cos * cone.0 + (long * long - cos * cos).max(0.0).sqrt() * cone.1 }
        };
        // As far as its map goes, or as the lowest thing it can fall on.
        let leaves = -along(end.truncate());
        let to_end = if leaves > 0.0 { (end.dot(at.extend(1.0)) + end.truncate().abs().dot(half)) / leaves } else { f32::INFINITY };
        let down = -along(Vec3::Y);
        let to_ground = if down > 1e-3 { (at.y + half.y - self.lowest) / down } else { f32::INFINITY };
        let falls = to_end.min(to_ground).max(0.0);
        let blur = match self.shines {
            Shines::From(_, share) => (off + half.length() + falls) * share,
            // It blurs by no more than it falls, and a filter's few texels.
            _ => falls + 16.0 / self.texels.max(1e-9),
        };
        if !falls.is_finite() {
            return false;
        }
        self.views.iter().all(|v| {
            v.0.iter().any(|p| {
                let n = p.truncate();
                p.dot(at.extend(1.0)) + n.abs().dot(half) + along(n).max(0.0) * falls + n.length() * blur < 0.0
            })
        })
    }
}

/// One of the views a frame is drawn through.
pub(super) struct Sight<'a> {
    pub(super) of: View,
    pub(super) view_proj: Mat4,
    pub(super) sides: Sides,
    /// Where a picture ends before all that could be in it.
    end: Option<Vec4>,
    /// How large copies are in it, which says how many of a set are left far off.
    pub(super) pixels: Pixels,
    pub(super) map: Option<Map<'a>>,
}

impl<'a> Sight<'a> {
    pub(super) fn new(of: View, view_proj: Mat4, pixels: Pixels, map: Option<Map<'a>>) -> Sight<'a> {
        Sight { of, view_proj, sides: Sides::of(view_proj, map.is_some()), end: None, pixels, map }
    }

    fn up_to(mut self, end: Option<Vec4>) -> Sight<'a> {
        self.end = end;
        self.sides = self.sides_in(Mat4::IDENTITY);
        self
    }

    /// Its sides in the space that `world` takes to the scene's.
    pub(super) fn sides_in(&self, world: Mat4) -> Sides {
        let sides = Sides::of(self.view_proj * world, self.map.is_some());
        self.end.map_or(sides, |end| sides.up_to(world.transpose() * end))
    }

    /// Whether this is a light's map, and no view sees a shadow of anything within `half` of `middle`.
    pub(super) fn shades_nothing(&self, middle: Vec3, half: Vec3) -> bool {
        self.map.as_ref().is_some_and(|m| m.shades_nothing(self.sides.0[5], middle, half))
    }
}

/// What a frame is drawn through.
pub(super) struct Views<'a> {
    pub(super) eye: &'a Eye,
    /// What of the eye's picture is drawn: all of it, or the few pixels a host asks about.
    pub(super) picture: Mat4,
    /// Nothing that is all deeper shows in it.
    pub(super) shown: f32,
    pub(super) wide: Option<&'a FrameU>,
    pub(super) mirror: Option<&'a FrameU>,
    pub(super) maps: &'a [shadows::Layer],
    /// How many texels a map is across.
    pub(super) size: u32,
    /// Nothing is lower, for a shadow to fall on.
    pub(super) lowest: f32,
    /// Nor deeper in the picture, for one to show.
    pub(super) deepest: f32,
    /// How many pixels the picture is high.
    pub(super) height: u32,
}

/// Up to how many triangles more a run draws rather than end: a call of its own costs a page about as much.
const RESTART: u64 = 2048;

/// How long a GPU shades a pixel, by how long it takes over a triangle without a fragment (0.15 ns, measured on piles, rows, lawns
/// and forests at a few million triangles each): of a surface that no light casts shadows on, and of one with shadows.
const SHADING: [f32; 2] = [0.4, 2.5];

/// How many times that an author's shader takes, or one that reads noise, pictures or layers. A forest's took sixteen.
const COSTLY: f32 = 4.0;

/// Which copies of what was placed each view sees.
#[derive(Default)]
pub(super) struct Culled {
    runs: Vec<Run>,
    /// From where to where in `runs` each view's are, draw after draw. Nothing where all are drawn.
    spans: Vec<Option<(u32, u32)>>,
    views: usize,
}

impl Culled {
    /// `placed`: the boxes around the copies of each draw, where they are known, and how many triangles one copy is. `views`: how many
    /// a frame has.
    fn new<'a>(placed: impl ExactSizeIterator<Item = (Option<&'a [(Vec3, Vec3)]>, u32)>, sights: &[Sight], views: usize) -> Culled {
        let mut out = Culled { runs: Vec::new(), spans: vec![None; placed.len() * views], views };
        let mut seen: Vec<u32> = Vec::new();
        for (i, (boxes, triangles)) in placed.enumerate() {
            let Some(boxes) = boxes else { continue };
            // Of small ones a few are drawn along anyway, so they are asked about together.
            let triangles = triangles.max(1) as u64;
            let together = (RESTART / 8 / triangles).clamp(1, 64) as usize;
            seen.clear();
            seen.extend(boxes.chunks(together).map(|b| {
                let (lo, hi) = b[1..].iter().fold(b[0], |a, b| (a.0.min(b.0), a.1.max(b.1)));
                let (middle, half) = ((lo + hi) * 0.5, (hi - lo) * 0.5);
                // What rounding may be off by, far from the origin.
                let half = half + (middle.abs() + half) * 1e-6;
                let mut by = 0;
                for s in sights {
                    // What a view sees is where some of its shadow begins.
                    let unseen = s.sides.miss(middle, half) || by & EYES == 0 && s.shades_nothing(middle, half);
                    by |= (!unseen as u32) << s.of.index();
                }
                by
            }));
            for s in sights {
                let from = out.runs.len();
                for (k, _) in seen.iter().enumerate().filter(|(_, by)| *by & 1 << s.of.index() != 0) {
                    let first = (k * together) as u32;
                    let end = (first + together as u32).min(boxes.len() as u32);
                    match out.runs[from..].last_mut() {
                        Some(run) if (first - run.first - run.count) as u64 * triangles <= RESTART => run.count = end - run.first,
                        _ => out.runs.push(Run { first, count: end - first }),
                    }
                }
                out.spans[i * views + s.of.index()] = Some((from as u32, out.runs.len() as u32));
            }
        }
        out
    }

    /// The runs of a draw's copies `view` sees, by its place among the placed. Nothing where all of them are to be drawn.
    pub(super) fn runs(&self, placed: usize, view: View) -> Option<&[Run]> {
        let (from, to) = (*self.spans.get(placed * self.views + view.index())?)?;
        Some(&self.runs[from as usize..to as usize])
    }
}

/// What is in the picture, before anything hides anything: how many pixels are shaded, what they cost together in triangles, and the
/// box around them all.
struct Spread {
    view_proj: Mat4,
    size: Vec2,
    shaded: f32,
    cost: f32,
    from: Vec2,
    to: Vec2,
}

impl Spread {
    fn new(view_proj: Mat4, size: Vec2) -> Spread {
        Spread { view_proj, size, shaded: 0.0, cost: 0.0, from: size, to: Vec2::ZERO }
    }

    /// Within a box, `area` square metres of `triangles` that aren't turned away.
    fn add(&mut self, (lo, hi): (Vec3, Vec3), area: f32, triangles: f32, costs: f32) {
        let rows = self.view_proj.transpose();
        let (middle, half) = ((lo + hi) * 0.5, (hi - lo) * 0.5);
        let [across, up, depth] = [rows.x_axis, rows.y_axis, rows.w_axis].map(|r| r.truncate().abs().dot(half));
        let clip = self.view_proj * middle.extend(1.0);
        // One that reaches the eye tells nothing.
        if !(clip.w - depth > 1e-4) {
            return;
        }
        let at = (Vec2::new(clip.x, -clip.y) / clip.w * 0.5 + 0.5) * self.size;
        let by = Vec2::new(across, up) / clip.w * 0.5 * self.size;
        let (from, to) = ((at - by).clamp(Vec2::ZERO, self.size), (at + by).clamp(Vec2::ZERO, self.size));
        let shown = (to - from).element_product() / (by * 2.0).element_product();
        if !(shown > 0.0) {
            return;
        }
        let metre = rows.y_axis.truncate().length() * self.size.y * 0.5 / clip.w;
        // Surfaces that face every way are seen at half their size, and every other triangle under a pixel shades one all the same.
        let shaded = (area * 0.5 * metre * metre + triangles * 0.5) * shown.min(1.0);
        self.shaded += shaded;
        self.cost += shaded * costs;
        (self.from, self.to) = (self.from.min(from), self.to.max(to));
    }

    /// What is spent on pixels that end up hidden, about: of surfaces over each other in no order, all but the logarithm of how many
    /// are.
    fn hidden(&self) -> f32 {
        let around = (self.to - self.from).max(Vec2::ZERO).element_product();
        if self.shaded > around && around > 0.0 { around * (self.shaded / around).ln() * self.cost / self.shaded } else { 0.0 }
    }
}

impl Renderer3D {
    /// Whether laying down depth before light saves more than it costs, which is to draw every triangle twice.
    pub(super) fn depth_first(&self, draws: &Draws, placed: &[Placed], eye: &Eye, shadows: bool, (width, height): (u32, u32)) -> bool {
        let mut spread = Spread::new(eye.proj * eye.view, Vec2::new(width as f32, height as f32));
        let mut drawn = 0.0;
        for it in draws.firm() {
            let Some(p) = it.placed.map(|p| &placed[p]) else { continue };
            let all = [Run { first: 0, count: it.instances }];
            let runs = draws.seen(it.field, it.placed, View::Picture).unwrap_or(&all);
            let g = &self.geoms[&it.geom];
            let (triangles, share) = ((it.range.1 / 3) as f32, it.range.1 as f32 / g.count.max(1) as f32);
            let front = if it.pipe.cull == 0 { 1.0 } else { 0.5 };
            let costs = SHADING[(shadows && it.pipe.shadows) as usize] * if it.user.is_some() || it.pipe.mapped || it.pipe.noisy || it.pipe.stacked { COSTLY } else { 1.0 };
            let mut add = |within, copies: f32, size: f32| spread.add(within, g.area * share * front * copies * size, triangles * front * copies, costs);
            if let Some(f) = it.field.map(|f| &draws.fields[f]) {
                self.set_of(f).into_iter().flat_map(|set| f.covers(set, runs)).for_each(|(b, copies, size)| add(b, copies as f32, size));
            } else if let Some(boxes) = &p.boxes {
                // Of very many, some tell enough.
                let every = (runs.iter().map(|r| r.count).sum::<u32>() / TELLING).max(1);
                for k in runs.iter().flat_map(|r| r.first..r.first + r.count).step_by(every as usize).map(|k| k as usize) {
                    add(boxes[k], every as f32, Mat3::from_mat4(p.instances[k]).determinant().abs().cbrt().powi(2));
                }
            }
            drawn += triangles * runs.iter().map(|r| r.count).sum::<u32>() as f32;
        }
        spread.hidden() > drawn
    }

    /// Which copies each of the frame's views draws.
    pub(super) fn cull(&self, draws: &mut Draws, placed: &[Placed], v: &Views) {
        let of = |f: &FrameU| Mat4::from_cols_array_2d(&f.proj) * Mat4::from_cols_array_2d(&f.view);
        let lines = v.height as f32;
        let pixels = Pixels::new(v.eye.view, v.eye.proj, (!v.eye.ortho).then(|| v.eye.position()), lines);
        let end = |deep: f32| deep.is_finite().then(|| v.eye.view.transpose().z_axis + Vec4::new(0.0, 0.0, 0.0, deep));
        let mut sights = vec![Sight::new(View::Picture, v.picture, pixels, None).up_to(end(v.shown))];
        // As the picture counts pixels, not as the wide view does: it draws the same copies.
        sights.extend(v.wide.map(|w| Sight::new(View::Wide, of(w), Pixels::of(w, lines / w.wide[3]), None)));
        sights.extend(v.mirror.map(|m| Sight::new(View::Mirror, of(m), Pixels::of(m, lines), None)));
        let mut views: Vec<Sides> = sights.iter().map(|s| s.sides).collect();
        if let Some(end) = end(v.deepest) {
            views[0] = views[0].up_to(end);
        }
        // What the picture shows casts its shadow, and nothing else does: a map goes by the picture's pixels.
        sights.extend(v.maps.iter().enumerate().map(|(k, map)| {
            Sight::new(View::Shadow(k), map.view_proj, pixels, Some(Map::new(map.view_proj, v.size >> map.halved as u32, &views, v.lowest, Shines::of(map))))
        }));
        let count = self::views(v.maps.len());
        for f in &mut draws.fields {
            self.cull_field(f, &sights, count);
        }
        draws.culled = Culled::new(placed.iter().map(|p| (p.boxes.as_ref().map(|b| &b[..]), self.geoms[&p.geom].count / 3)), &sights, count);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_planes_at_once_say_what_each_does() {
        let sides = [Sides::of(perspective_reversed(0.9, 1.6, 0.01, f32::INFINITY) * Mat4::from_rotation_y(0.4), false), Sides::of(Mat4::orthographic_rh(-9.0, 9.0, -9.0, 9.0, 0.0, 30.0), true)];
        let at = |i: u32, k: f32| (i as f32 * k).sin() * 20.0;
        let mut missed = 0;
        for (i, s) in (0..4000).flat_map(|i| sides.iter().map(move |s| (i, s))) {
            let (middle, half) = (Vec3::new(at(i, 1.3), at(i, 2.7), at(i, 0.9)), Vec3::new(at(i, 3.1), at(i, 0.7), at(i, 5.3)).abs() * 0.2);
            let each = s.0.map(|p| p.dot(middle.extend(1.0)) + p.truncate().abs().dot(half));
            // Rounded otherwise, they may differ on a box that only just touches.
            if each.iter().all(|d| d.abs() > 1e-3) {
                assert_eq!(s.miss(middle, half), each.iter().any(|d| *d < 0.0));
                missed += s.miss(middle, half) as u32;
            }
        }
        assert!((1000..7000).contains(&missed), "{missed}");
        assert!(sides.iter().all(|s| !s.miss(Vec3::splat(f32::NAN), Vec3::ONE)));
    }

    const EYE: Mat4 = Mat4::IDENTITY;

    /// What a view from the origin along -z sees of `boxes`, and what a sun's map from `sun` does, straight down where that is above.
    fn culled(boxes: &[(Vec3, Vec3)], triangles: u32, sun: Vec3, lowest: f32) -> Culled {
        let view_proj = perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY) * EYE;
        let pixels = Pixels::new(EYE, view_proj, Some(Vec3::ZERO), 1080.0);
        let light = Mat4::orthographic_rh(-100.0, 100.0, -100.0, 100.0, 0.0, 400.0) * Mat4::look_at_rh(sun, Vec3::ZERO, Vec3::Z);
        let views = [Sides::of(view_proj, false)];
        let shines = Shines::Along(light.transpose().z_axis.truncate().normalize());
        let sights = [Sight::new(View::Picture, view_proj, pixels, None), Sight::new(View::Shadow(0), light, pixels, Some(Map::new(light, 4096, &views, lowest, shines)))];
        Culled::new([(None, triangles), (Some(boxes), triangles)].into_iter(), &sights, super::views(1))
    }

    fn cube(x: f32, y: f32, z: f32) -> (Vec3, Vec3) {
        (Vec3::new(x, y, z) - 0.5, Vec3::new(x, y, z) + 0.5)
    }

    #[test]
    fn a_view_leaves_out_what_it_cannot_show() {
        // Ahead, behind, far aside, half in, ahead, and one that is nowhere.
        let boxes = [cube(0.0, 0.0, -10.0), cube(0.0, 0.0, 10.0), cube(50.0, 0.0, -10.0), cube(3.2, 0.0, -10.0), cube(0.0, 0.0, -90.0), (Vec3::NAN, Vec3::NAN)];
        let seen = |triangles: u32| culled(&boxes, triangles, Vec3::new(0.0, 100.0, 0.0), -1.0).runs(1, View::Picture).unwrap().iter().map(|r| (r.first, r.count)).collect::<Vec<_>>();
        assert_eq!(seen(5000), [(0, 1), (3, 3)]);
        // Two of a few triangles are drawn along rather than for two calls.
        assert_eq!(seen(12), [(0, 6)]);
        assert_eq!(seen(RESTART as u32 / 2), [(0, 6)]);
        assert_eq!(seen(RESTART as u32 / 2 + 1), [(0, 1), (3, 3)]);
        // Nothing is known of the first draw, and there is neither a mirror nor a second map.
        let all = culled(&boxes, 12, Vec3::new(0.0, 100.0, 0.0), -1.0);
        assert!(all.runs(0, View::Picture).is_none() && all.runs(1, View::Mirror).is_none() && all.runs(9, View::Picture).is_none());
        assert_eq!(culled(&boxes[1..3], 5000, Vec3::new(0.0, 100.0, 0.0), -1.0).runs(1, View::Picture), Some(&[][..]));
    }

    #[test]
    fn small_copies_are_asked_about_together() {
        // A row from far left to far right, of which the middle is in the picture.
        let boxes: Vec<_> = (0..2000).map(|k| cube((k as f32 - 1000.0) * 0.1, 0.0, -10.0)).collect();
        let runs = |triangles: u32| culled(&boxes, triangles, Vec3::new(0.0, 100.0, 0.0), -1.0).runs(1, View::Picture).unwrap().to_vec();
        let ([each], [few]) = (&runs(5000)[..], &runs(12)[..]) else { panic!() };
        assert!((70..80).contains(&each.count), "{each:?}");
        assert!(few.first <= each.first && few.first + few.count >= each.first + each.count && few.count < each.count + 42, "{few:?}");
    }

    #[test]
    fn what_is_out_of_the_picture_still_casts_into_it() {
        // Above the picture, behind the eye, and farther behind it.
        let boxes = [cube(0.0, 30.0, -10.0), cube(0.0, 0.0, 8.0), cube(0.0, 0.0, 90.0)];
        let cast = |sun: Vec3, lowest: f32| culled(&boxes, 5000, sun, lowest).runs(1, View::Shadow(0)).unwrap().iter().flat_map(|r| r.first..r.first + r.count).collect::<Vec<_>>();
        let above = Vec3::new(0.0, 200.0, 1.0);
        assert_eq!(cast(above, -5.0), [0]);
        // From low behind the eye they all fall before it, but for the one that comes down to the ground first.
        let low = Vec3::new(0.0, 30.0, 200.0);
        assert_eq!(cast(low, -5.0), [0, 1]);
        assert_eq!(cast(low, -50.0), [0, 1, 2]);
    }

    #[test]
    fn what_shades_only_what_fog_hides_casts_nothing() {
        let (proj, light) = (perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY), Mat4::orthographic_rh(-100.0, 100.0, -100.0, 100.0, 0.0, 400.0) * Mat4::look_at_rh(Vec3::new(0.0, 200.0, 1.0), Vec3::ZERO, Vec3::Z));
        let end = Vec4::new(0.0, 0.0, 1.0, 50.0);
        let up_to = [Sides::of(proj, false).up_to(end)];
        let map = Map::new(light, 4096, &up_to, -5.0, Shines::Along(Vec3::NEG_Y));
        let (end, half) = (Sides::of(light, true).0[5], Vec3::splat(0.5));
        assert!(!map.shades_nothing(end, Vec3::new(0.0, 0.0, -20.0), half));
        assert!(map.shades_nothing(end, Vec3::new(0.0, 0.0, -90.0), half));
        // Nor is it in the picture, whichever space it is asked about in.
        let pixels = Pixels::new(EYE, proj, Some(Vec3::ZERO), 1080.0);
        let sight = Sight::new(View::Picture, proj, pixels, None).up_to(Some(up_to[0].0[5]));
        let moved = sight.sides_in(Mat4::from_translation(Vec3::new(0.0, 0.0, -40.0)));
        assert_eq!([-20.0, -50.2, -90.0].map(|z| sight.sides.miss(Vec3::new(0.0, 0.0, z), half)), [false, false, true]);
        assert_eq!([0.0, -10.2, -50.0].map(|z| moved.miss(Vec3::new(0.0, 0.0, z), half)), [false, false, true]);
    }

    #[test]
    fn only_what_lies_over_itself_hides_much() {
        let spread = |boxes: &[(Vec3, Vec3)], area: f32, triangles: f32| {
            let mut out = Spread::new(perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY), Vec2::splat(1000.0));
            boxes.iter().for_each(|b| out.add(*b, area, triangles, 1.0));
            out
        };
        // A square metre 10 off is 162 pixels across; the sides of a cube that face the eye, seen aslant, are half their size.
        let one = spread(&[cube(0.0, 0.0, -10.5)], 3.0, 6.0);
        assert!((one.shaded - 1.5 * 154.0 * 154.0).abs() < 400.0, "{}", one.shaded);
        let row: Vec<_> = (-2..3).map(|k| cube(k as f32, 0.0, -10.5)).collect();
        let deep: Vec<_> = (0..50).map(|k| cube(0.0, 0.0, -10.5 - k as f32 * 0.1)).collect();
        assert!(spread(&row, 1.5, 6.0).hidden() == 0.0 && spread(&deep, 1.5, 6.0).hidden() > 50_000.0);
        // Out of the picture, around the eye, and too fine to be told by their size.
        assert_eq!(spread(&[cube(90.0, 0.0, -10.0), cube(0.0, 0.0, 0.0)], 3.0, 6.0).hidden(), 0.0);
        assert!(spread(&row, 1.5, 100_000.0).hidden() > 50_000.0);
    }

    #[test]
    fn a_lamp_is_where_the_lines_through_its_map_meet() {
        let lamp = Vec3::new(3.0, 4.0, -5.0);
        let view_proj = Mat4::perspective_rh(1.0, 1.0, 0.1, 40.0) * Mat4::look_at_rh(lamp, Vec3::ZERO, Vec3::Y);
        let uniform = ShadowLayerU { reach: [0.0, 0.0, 28.0, 0.001], ..Zeroable::zeroed() };
        let Shines::From(at, share) = Shines::of(&shadows::Layer { view_proj, uniform, light: 0, panel: false, halved: false }) else { panic!() };
        assert!(at.distance(lamp) < 1e-3 && (share - 0.06).abs() < 1e-6);
    }
}
