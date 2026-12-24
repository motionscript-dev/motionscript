//! Steps that work on a finished surface: edges, faces and form. `docs/design.md` says how.

#[cfg(feature = "boolean")]
mod bevel;
#[cfg(feature = "boolean")]
mod deform;
#[cfg(feature = "boolean")]
pub(crate) mod displace;
#[cfg(feature = "boolean")]
mod near;
#[cfg(feature = "boolean")]
mod offset;
#[cfg(feature = "boolean")]
mod refine;
#[cfg(feature = "boolean")]
pub mod simplify;
#[cfg(feature = "boolean")]
mod subdivide;
#[cfg(feature = "boolean")]
pub mod net;
pub mod surface;
#[cfg(feature = "boolean")]
pub mod wear;

use crate::fields::{Fields, Is, LEAST};
use crate::math::*;

/// Which edges, by the way they turn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Turns {
    All,
    Convex,
    Concave,
}

/// Names of parts as the recipe has them.
#[derive(Clone, Debug, PartialEq)]
pub enum Detail {
    /// `profile` is 0 for flat and 1 for round. Of the edges that turn by more than `angle` degrees, those at a part in
    /// `on`, or with one side in each of `between`.
    Bevel { width: f64, segments: u32, profile: f64, angle: f64, turns: Turns, on: Vec<String>, between: Option<[String; 2]> },
    /// `depth` goes in, and out below 0.
    Inset { width: f64, depth: f64, on: Vec<String>, facing: Option<D3> },
    Shell { thickness: f64, open: Vec<String> },
    /// The surface lies at the share `side` of the thickness, from the back.
    Solidify { thickness: f64, side: f64 },
    Subdivide { levels: u32, smooth: bool, sharp: f64 },
    Bend { axis: usize, towards: usize, angle: f64, span: [Option<f64>; 2] },
    Twist { axis: usize, angle: f64, span: [Option<f64>; 2] },
    Taper { axis: usize, factor: D2, span: [Option<f64>; 2] },
    Displace(Displace),
    Simplify { triangles: Option<u32>, error: Option<f64> },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Noise {
    Value,
    Ridged,
    Cellular,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Displace {
    pub noise: Noise,
    pub size: f64,
    pub amount: f64,
    pub seed: u32,
    pub octaves: u32,
    /// How long an edge may be.
    pub detail: f64,
    pub on: Vec<String>,
    pub above: Option<f64>,
    pub below: Option<f64>,
    /// In degrees: 0 faces up.
    pub slope: Option<D2>,
    /// Over what length a mask fades.
    pub fade: f64,
}

pub const DETAILS: [&str; 10] = ["bevel", "inset", "shell", "solidify", "subdivide", "bend", "twist", "taper", "displace", "simplify"];
const AXES: [&str; 3] = ["x", "y", "z"];

pub fn read(op: &str, f: &mut Fields) -> Detail {
    let span = |f: &mut Fields| {
        let s = ["from", "to"].map(|k| f.maybe(k, Is::Any));
        if let [Some(a), Some(b)] = s
            && b - a < 1e-6
        {
            f.fail(format!("`to` must be above `from`, but they are {b} and {a}"));
        }
        s
    };
    match op {
        "bevel" => {
            let width = f.number("width", None, Is::Size);
            let segments = f.count("segments", Some(3), 1, 16);
            let profile = f.number("profile", Some(1.0), Is::Within(0.0, 1.0));
            let angle = f.number("angle", Some(30.0), Is::Within(3.0, 170.0));
            let turns = [Turns::All, Turns::Convex, Turns::Concave][f.choice("edges", &["all", "convex", "concave"], Some(0))];
            let on = f.names("on");
            let between = f.names("between");
            if !between.is_empty() && (between.len() != 2 || !on.is_empty()) {
                f.fail("`between` takes the names of two parts, and doesn't go with `on`".into());
            }
            Detail::Bevel { width, segments, profile, angle, turns, on, between: between.try_into().ok() }
        }
        "inset" => {
            let width = f.number("width", None, Is::Size);
            let depth = f.number("depth", None, Is::Any);
            let on = f.names("on");
            let facing = f.get("facing").is_some().then(|| f.vector("facing", None, Is::Any));
            if facing.is_some_and(|d| len(d) < 1e-6) {
                f.fail("`facing` must point somewhere, such as [0, 0, 1]".into());
            }
            Detail::Inset { width, depth, on, facing }
        }
        "shell" => Detail::Shell { thickness: f.number("thickness", None, Is::Size), open: f.names("open") },
        "solidify" => {
            let thickness = f.number("thickness", None, Is::Size);
            let side = [0.5, 0.0, 1.0][f.choice("side", &["middle", "front", "back"], Some(0))];
            Detail::Solidify { thickness, side }
        }
        "subdivide" => {
            let levels = f.count("levels", Some(1), 0, 6);
            let smooth = f.flag("smooth", true);
            Detail::Subdivide { levels, smooth, sharp: f.number("sharp", Some(180.0), Is::Within(0.0, 180.0)) }
        }
        "bend" => {
            let axis = f.choice("axis", &AXES, Some(1));
            let towards = f.choice("towards", &AXES, Some(if axis == 0 { 1 } else { 0 }));
            if towards == axis {
                f.fail("`towards` must be another axis than `axis`, the one it runs along".into());
            }
            Detail::Bend { axis, towards: if towards == axis { (axis + 1) % 3 } else { towards }, angle: f.number("angle", None, Is::Within(-3600.0, 3600.0)), span: span(f) }
        }
        "twist" => Detail::Twist { axis: f.choice("axis", &AXES, Some(1)), angle: f.number("angle", None, Is::Within(-36000.0, 36000.0)), span: span(f) },
        "taper" => {
            let axis = f.choice("axis", &AXES, Some(1));
            // A point would leave triangles without an area.
            let factor: D2 = f.spread("factor", None, Is::Within(0.0, 1000.0));
            Detail::Taper { axis, factor: factor.map(|v| v.max(0.001)), span: span(f) }
        }
        "displace" => {
            let noise = [Noise::Value, Noise::Ridged, Noise::Cellular][f.choice("noise", &["value", "ridged", "cellular"], Some(0))];
            let size = f.number("size", None, Is::Length);
            let amount = f.number("amount", None, Is::Any);
            let seed = f.count("seed", Some(0), 0, 1_000_000);
            let octaves = f.count("octaves", Some(4), 1, 8);
            let detail = f.number("detail", Some(size / 6.0), Is::Length);
            let on = f.names("on");
            let (above, below) = (f.maybe("above", Is::Any), f.maybe("below", Is::Any));
            let slope: Option<D2> = f.get("slope").is_some().then(|| f.vector("slope", None, Is::Within(0.0, 180.0)));
            if slope.is_some_and(|s| s[0] >= s[1]) {
                f.fail("`slope` is from and to in degrees, where 0 faces up and 90 is a wall; the second must be larger".into());
            }
            let fade = f.number("fade", Some(size / 2.0), Is::Size);
            Detail::Displace(Displace { noise, size, amount, seed, octaves, detail, on, above, below, slope, fade })
        }
        _ => {
            let (triangles, error) = (f.get("triangles").is_some().then(|| f.count("triangles", None, 4, 8_000_000)), f.maybe("error", Is::Length));
            if triangles.is_none() && error.is_none() {
                f.fail("it needs `triangles`, how many to keep at most, or `error`, how far the surface may move, or both".into());
            }
            Detail::Simplify { triangles, error }
        }
    }
}

impl Detail {
    /// Whether an amount of 0 leaves the thing as it is, so that a slider can reach its end.
    pub fn changes_nothing(&self) -> bool {
        match self {
            Detail::Bevel { width: v, .. } | Detail::Inset { depth: v, .. } | Detail::Bend { angle: v, .. } | Detail::Twist { angle: v, .. } | Detail::Displace(Displace { amount: v, .. }) => v.abs() < LEAST,
            Detail::Subdivide { levels, .. } => *levels == 0,
            _ => false,
        }
    }

    /// Whether walls of 0 leave nothing of it.
    pub fn leaves_nothing(&self) -> bool {
        matches!(self, Detail::Shell { thickness, .. } | Detail::Solidify { thickness, .. } if *thickness == 0.0)
    }

    /// Names of parts that something inside must have, and the fields they are in.
    pub fn parts(&self) -> impl Iterator<Item = (&'static str, &String)> {
        let (field, names): (_, &[String]) = match self {
            Detail::Bevel { between: Some(b), .. } => ("between", b),
            Detail::Bevel { on, .. } | Detail::Inset { on, .. } | Detail::Displace(Displace { on, .. }) => ("on", on),
            Detail::Shell { open, .. } => ("open", open),
            _ => ("", &[]),
        };
        names.iter().map(move |n| (field, n))
    }

    /// Whether it does the same to a thing wherever that stands, so copies need it once.
    pub fn is_local(&self) -> bool {
        match self {
            Detail::Bevel { .. } | Detail::Shell { .. } | Detail::Solidify { .. } | Detail::Subdivide { .. } => true,
            Detail::Inset { facing, .. } => facing.is_none(),
            _ => false,
        }
    }

    /// Whether it can work around the thing itself, so that far from the origin it is as exact.
    pub fn is_near(&self) -> bool {
        self.is_local() || matches!(self, Detail::Inset { .. })
    }

    /// Whether it goes by where the whole begins and ends.
    pub fn is_from_end_to_end(&self) -> bool {
        matches!(self, Detail::Bend { .. } | Detail::Twist { .. } | Detail::Taper { .. })
    }

    /// Whether it takes a surface that isn't closed.
    pub fn takes_open(&self) -> bool {
        !matches!(self, Detail::Bevel { .. } | Detail::Inset { .. } | Detail::Shell { .. })
    }

    /// The faces it makes, which `faces` can name parts for.
    pub fn faces(&self) -> &'static [&'static str] {
        match self {
            Detail::Bevel { .. } => &["bevel"],
            Detail::Inset { .. } => &["inset", "rim"],
            Detail::Shell { .. } => &["inside"],
            Detail::Solidify { .. } => &["back", "rim"],
            _ => &[],
        }
    }

    /// About how many triangles it makes out of `n`, as far as the recipe tells.
    pub fn triangles(&self, n: u64) -> u64 {
        match self {
            Detail::Subdivide { levels, smooth, .. } => n.saturating_mul(1 << (2 * levels)).saturating_mul(if *smooth { 3 } else { 2 }) / 2,
            _ => n,
        }
    }
}

#[cfg(feature = "boolean")]
pub use apply::{Job, Scope, apply};

#[cfg(feature = "boolean")]
mod apply {
    use super::surface::Surface;
    use super::*;
    use crate::boolean::Limits;
    use crate::model::Report;

    /// What a detail step knows about where it works.
    pub struct Scope<'a> {
        /// Names of parts, by number.
        pub parts: &'a [String],
        /// Around the whole of what the step takes, in its space.
        pub bounds: Bounds,
        /// From the surface's space to that one. It only turns and moves.
        pub frame: Affine,
        /// The grid's step.
        pub unit: f64,
        /// Per face it makes, the part.
        pub faces: &'a [(u8, u32)],
    }

    pub struct Job<'a> {
        pub scope: Scope<'a>,
        pub report: &'a mut Report,
        /// Shared with the rest of the model.
        pub limits: &'a mut Limits,
        pub notes: Vec<String>,
    }

    impl Job<'_> {
        /// Which parts these names are.
        pub fn parts(&self, names: &[String]) -> Vec<u32> {
            names.iter().filter_map(|n| self.scope.parts.iter().position(|p| p == n)).map(|p| p as u32).collect()
        }

        pub fn face(&self, face: u8) -> Option<u32> {
            self.scope.faces.iter().find(|f| f.0 == face).map(|f| f.1)
        }

        /// For a step that takes about so much work (as `Limits` counts it) and so many bytes per triangle.
        pub fn take(&mut self, tris: u64, work: u64, room: u64) -> Result<(), String> {
            let fits = self.limits.take(tris, work, room);
            fits.then_some(()).ok_or_else(|| format!("it is too much for {tris} triangles, counting the steps before this one; use fewer `segments` or a larger `detail`"))
        }

        /// For work that only shows as it goes.
        pub fn spend(&mut self, work: u64) -> Result<(), String> {
            self.limits.take(1, work, 0).then_some(()).ok_or_else(|| "it is too much, counting the steps before this one; use fewer `segments` or a larger `detail`".into())
        }

        /// Where something is, for a note: its part, if it has one, and the point.
        pub fn place(&self, p: D3, part: Option<u32>) -> String {
            let on = part.and_then(|p| self.scope.parts.get(p as usize)).map_or(String::new(), |p| format!("on `{p}` "));
            // Next to the size of the thing a tiny number is 0.
            let least = 1e-4 * self.scope.bounds.size();
            let [x, y, z] = self.scope.frame.point(p).map(|v| if v.abs() < least { 0.0 } else { rough(v) });
            format!("{on}near [{x}, {y}, {z}]")
        }

        pub fn note(&mut self, text: String) {
            if !self.notes.contains(&text) {
                self.notes.push(text);
            }
        }
    }

    pub fn apply(how: &Detail, s: Surface, job: &mut Job) -> Result<Surface, String> {
        // Measured, for the largest things that are allowed. Booleans count what they do besides.
        let tris = s.body.tris.len() as u64;
        match how {
            Detail::Bevel { .. } => job.take(tris, 40, 550)?,
            Detail::Inset { .. } => job.take(tris, 100, 1100)?,
            Detail::Solidify { .. } => job.take(tris, 50, 500)?,
            Detail::Subdivide { levels, .. } => job.take(tris << (2 * levels), 20, 430)?,
            Detail::Simplify { .. } => job.take(tris, 650, 930)?,
            // Once it is known how many triangles there will be, or for each try.
            Detail::Shell { .. } | Detail::Bend { .. } | Detail::Twist { .. } | Detail::Taper { .. } | Detail::Displace(_) => {}
        }
        match how {
            Detail::Bevel { .. } => bevel::bevel(how, s, job),
            Detail::Inset { width, depth, on, facing } => offset::inset(s, *width, *depth, on, *facing, job),
            Detail::Shell { thickness, open } => offset::shell(s, *thickness, open, job),
            Detail::Solidify { thickness, side } => offset::solidify(s, *thickness, *side, job),
            Detail::Subdivide { levels, smooth, sharp } => subdivide::subdivide(s, *levels, *smooth, *sharp),
            Detail::Bend { .. } | Detail::Twist { .. } | Detail::Taper { .. } => deform::deform(how, s, job),
            Detail::Displace(d) => displace::displace(s, d, job),
            Detail::Simplify { triangles, error } => simplify::simplify(s, *triangles, *error, job),
        }
    }
}
