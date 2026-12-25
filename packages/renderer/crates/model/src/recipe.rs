//! The recipe: a JSON map of named steps, read strictly. An AI reads the errors, so each names its step and says what
//! to change. `docs/recipe.md` describes the format.

use crate::detail::{self, DETAILS, Detail};
use crate::fast::{FastMap, Fnv};
use crate::fields::{Fields, Is, Issue, LEAST, MOST_ISSUES, Reading, list, nearest};
use crate::json::{Json, parse};
use crate::math::*;
use crate::sculpt::{self, Sculpt};
use crate::shapes::curve::{Curve, ups_beside};
use crate::shapes::{Bevel, FACES, Outline, Section, Shape, Turn};

/// Part of every hash. Raise it when the same recipe gives another mesh.
pub const VERSION: u32 = 1;

const MOST_STEPS: usize = 5_000;
const DEEPEST: u32 = 100;
const MOST_COPIES: u32 = 100_000;
/// Shapes in the finished model, and their triangles before anything is cut, copies counted.
const MOST_SHAPES: u64 = 200_000;
const MOST_TRIANGLES: u64 = 8_000_000;
/// The same for one shape.
const MOST_IN_SHAPE: u64 = 2_000_000;

#[derive(Clone, Debug)]
pub struct Recipe {
    /// Each after the steps it uses. Steps the root doesn't reach are left out.
    pub steps: Vec<Step>,
    /// Of what the root makes, with the modeler's version. Steps' names don't count, nor how the JSON is written.
    pub hash: u128,
    /// Things that are allowed but look like mistakes.
    pub notes: Vec<Issue>,
    /// Within what distance to measure how the surface bends, for `Mesh::wear`.
    pub wear: Option<f64>,
    /// Shares of the triangles, for `Mesh::levels`.
    pub levels: Vec<f64>,
}

#[derive(Clone, Debug)]
pub struct Step {
    pub name: String,
    pub op: Op,
    /// From the step's own space to the space of the step that uses it.
    pub place: Affine,
    /// Whether a size or scale of 0 leaves nothing of it.
    pub nothing: bool,
    pub look: Look,
    /// Of this step and all it uses: the key to cache its result by.
    pub hash: u128,
}

/// What a step says about its surfaces. The step nearest to a surface wins.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Look {
    pub part: Option<String>,
    /// By number in `FACES`.
    pub faces: Vec<(u8, String)>,
    pub uv: Option<Uv>,
    /// Smooth over edges that turn by less than this many degrees. Without it, as the shape says.
    pub crease: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Map {
    /// The shape's own.
    Shape,
    Box,
    Plane,
    Cylinder,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Uv {
    pub map: Map,
    pub axis: usize,
    /// How much one tile covers.
    pub size: D2,
}

/// Steps are numbers into `Recipe::steps`.
#[derive(Clone, Debug)]
pub enum Op {
    Shape(Shape),
    Union(Vec<usize>),
    /// The first without the others.
    Subtract(Vec<usize>),
    Intersect(Vec<usize>),
    /// Side by side, never joined.
    Group(Vec<usize>),
    /// Joined where they touch, if `join`. With `restyle` this step's look replaces what the steps inside say.
    Copies { of: usize, at: Copies, join: bool, restyle: bool },
    /// Forms that flow into each other.
    Sculpt(Box<Sculpt>),
    /// Works on the finished surface.
    Detail { of: usize, how: Detail },
}

impl Op {
    pub fn uses(&self) -> &[usize] {
        match self {
            Op::Shape(_) | Op::Sculpt(_) => &[],
            Op::Union(c) | Op::Subtract(c) | Op::Intersect(c) | Op::Group(c) => c,
            Op::Copies { of, .. } | Op::Detail { of, .. } => std::slice::from_ref(of),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Copy {
    pub place: Affine,
    /// How many times which step is in `place`, so that copies which should lie flush still do on the grid.
    pub hop: (f64, D3),
}

impl Copy {
    fn at(place: Affine) -> Copy {
        Copy { place, hop: (0.0, [0.0; 3]) }
    }
}

/// How many copies, and the rule for where: a list would take 160 bytes each, in steps nothing uses as well.
#[derive(Clone, Debug)]
pub struct Copies {
    pub count: u32,
    rule: Rule,
}

#[derive(Clone, Debug)]
enum Rule {
    /// The second one, if there is one, goes there.
    Beside(Affine),
    Array(D3),
    /// Angles from one to the next.
    Radial { axis: usize, start: f64, gap: f64, rise: f64 },
    Along { points: Vec<D3>, smooth: bool, closed: bool, align: usize },
}

impl Copies {
    pub fn list(&self) -> Vec<Copy> {
        let each = |f: &dyn Fn(f64) -> Copy| (0..self.count).map(|i| f(i as f64)).collect();
        match &self.rule {
            Rule::Beside(a) => each(&|i| Copy::at(if i == 0.0 { Affine::HOME } else { *a })),
            Rule::Array(step) => each(&|i| Copy { place: Affine::at(mul(*step, i)), hop: (i, *step) }),
            Rule::Radial { axis, start, gap, rise } => each(&|i| {
                let (mut turn, mut move_) = ([0.0; 3], [0.0; 3]);
                turn[*axis] = start + gap * i;
                move_[*axis] = rise * i;
                Copy::at(Affine::at(move_).after(&Affine::turned(turn)))
            }),
            Rule::Along { points, smooth, closed, align } => along(points, self.count, *smooth, *closed, *align),
        }
    }
}

const SHAPES: [&str; 16] = [
    "box", "sphere", "cylinder", "cone", "torus", "torusKnot", "capsule", "polyhedron", "plane", "circle", "ring", "lathe", "tube", "extrude", "sweep", "loft",
];
const OPS: [&str; 10] = ["sculpt", "union", "subtract", "intersect", "group", "array", "radial", "along", "mirror", "copy"];
const AXES: [&str; 3] = ["x", "y", "z"];

impl Recipe {
    /// A message in words that suit what a step is made of: a sculpture has no `segments`.
    pub fn advise(&self, step: Option<usize>, message: String) -> String {
        const FEWER: &str = "fewer `segments`";
        if !message.contains(FEWER) {
            return message;
        }
        let mut next = vec![step.unwrap_or(self.steps.len() - 1)];
        let mut seen = vec![false; self.steps.len()];
        while let Some(i) = next.pop() {
            if matches!(self.steps[i].op, Op::Sculpt(_)) {
                let coarser = "a larger `detail` in the `sculpt`";
                return message.replace(&format!("{FEWER} or a larger `detail`"), coarser).replace(FEWER, coarser);
            }
            if !std::mem::replace(&mut seen[i], true) {
                next.extend(self.steps[i].op.uses());
            }
        }
        message
    }

    /// All that is wrong with it, not only the first thing.
    pub fn read(text: &str) -> Result<Recipe, Vec<Issue>> {
        let top = |message: &str| vec![Issue { step: None, message: message.into() }];
        let json = parse(text).map_err(|e| top(&e))?;
        let Json::Map(map) = &json else { return Err(top("a recipe is an object with `v`, `root` and `nodes`")) };
        let mut r = Reading { step: None, issues: Vec::new(), hash: Fnv::default() };
        let mut f = Fields::new(&mut r, "a recipe", "", map);
        match f.get("v") {
            Some(Json::Number(1.0)) => {}
            _ => f.fail("a recipe needs `\"v\": 1`, the version of its format".into()),
        }
        let root = f.name("root");
        if !f.has("root") {
            f.fail("a recipe needs `root`, the name of the step that is the finished model".into());
        }
        let steps: &[(String, Json)] = match f.get("nodes") {
            Some(Json::Map(m)) if !m.is_empty() && m.len() <= MOST_STEPS => m,
            Some(Json::Map(m)) if m.len() > MOST_STEPS => {
                f.fail(format!("a recipe takes up to {MOST_STEPS} steps, but this has {}; use `array`, `radial`, `along` or `copy` for parts that repeat", m.len()));
                &[]
            }
            _ => {
                f.fail("a recipe needs `nodes`, an object of named steps such as {\"wall\": {\"op\": \"box\", \"width\": 8, \"height\": 3, \"depth\": 0.3}}".into());
                &[]
            }
        };
        let wear = f.maybe("wear", Is::Length);
        let levels: Vec<f64> = match f.get("levels") {
            None => vec![],
            Some(Json::List(l)) => l.iter().map(|v| if let Json::Number(v) = v { *v } else { 0.0 }).collect(),
            Some(_) => vec![0.0],
        };
        let falls = levels.iter().zip([&1.0].into_iter().chain(&levels)).all(|(a, b)| *a > 0.0 && a < b);
        if !falls || levels.len() > 4 || f.has("levels") && levels.is_empty() {
            f.fail("`levels` must be a list of 1 to 4 shares of the triangles between 0 and 1, each smaller than the one before, such as [0.5, 0.2, 0.05]".into());
        }
        f.done();
        let mut issues = r.issues;
        if steps.is_empty() {
            return Err(issues);
        }
        let names: FastMap<&str, usize> = steps.iter().enumerate().map(|(i, (n, _))| (n.as_str(), i)).collect();
        let root = root.map(|r| names.get(r.as_str()).copied().ok_or(r));
        if let Some(Err(r)) = &root {
            let near = nearest(r, names_in_order(steps)).map_or(String::new(), |n| format!("; did you mean `{n}`?"));
            issues.push(Issue { step: None, message: format!("`root` is \"{r}\", but there is no such step{near}") });
        }
        let mut read = Vec::with_capacity(steps.len());
        for (name, json) in steps {
            let mut r = Reading { step: Some(name), issues: std::mem::take(&mut issues), hash: Fnv::default() };
            read.push(step(name, json, steps, &names, &mut r).map(|s| Step { hash: r.hash.0, ..s }));
            issues = r.issues;
            if issues.len() >= MOST_ISSUES {
                break;
            }
        }
        let root = match root {
            Some(Ok(root)) if issues.is_empty() => root,
            _ => return Err(issues),
        };
        let mut out = arrange(read.into_iter().flatten().collect(), root)?;
        if wear.is_some() || !levels.is_empty() {
            let mut h = Fnv::default();
            h.bytes(&out.hash.to_le_bytes());
            wear.iter().chain(&[-1.0]).chain(&levels).for_each(|v| h.number(*v));
            out.hash = h.0;
        }
        Ok(Recipe { wear, levels, ..out })
    }

    pub fn root(&self) -> &Step {
        &self.steps[self.steps.len() - 1]
    }

    /// Whether it needs more than the plain shapes: something in it is cut, joined or worked on.
    pub fn needs_modeler(&self) -> bool {
        self.wear.is_some() || !self.levels.is_empty() || self.steps.iter().any(|s| match &s.op {
            Op::Union(_) | Op::Subtract(_) | Op::Intersect(_) | Op::Sculpt(_) | Op::Detail { .. } => true,
            Op::Copies { join, at, .. } => *join && at.count > 1,
            Op::Shape(shape) => matches!(shape, Shape::Sweep { .. } | Shape::Loft { .. }),
            Op::Group(_) => false,
        })
    }
}

fn names_in_order(steps: &[(String, Json)]) -> impl Iterator<Item = &str> {
    steps.iter().map(|(n, _)| n.as_str())
}

/// Orders the steps, finds circles, and settles the hashes.
fn arrange(steps: Vec<Step>, root: usize) -> Result<Recipe, Vec<Issue>> {
    let fail = |i: usize, message: String| Err(vec![Issue { step: Some(steps[i].name.clone()), message }]);
    // Per step: 0 not seen, 1 open, 2 done, and how deep it goes.
    let mut state = vec![(0u8, 0u32); steps.len()];
    let mut order = Vec::new();
    let mut path = vec![(root, 0)];
    state[root].0 = 1;
    while let Some(top) = path.last_mut() {
        let (i, next) = *top;
        let Some(&c) = steps[i].op.uses().get(next) else {
            state[i] = (2, 1 + steps[i].op.uses().iter().map(|c| state[*c].1).max().unwrap_or(0));
            if state[i].1 > DEEPEST {
                return fail(i, format!("steps use each other more than {DEEPEST} deep here; combine more parts in one `union` or `subtract`, which take any number"));
            }
            order.push(i);
            path.pop();
            continue;
        };
        top.1 += 1;
        match state[c].0 {
            0 => {
                state[c].0 = 1;
                path.push((c, 0));
            }
            1 => {
                let from = path.iter().position(|p| p.0 == c).unwrap();
                let round: Vec<&str> = path[from..].iter().map(|p| steps[p.0].name.as_str()).chain([steps[c].name.as_str()]).collect();
                return fail(i, format!("it uses itself: {}", round.join(" uses ")));
            }
            _ => {}
        }
    }
    let notes = (0..steps.len())
        .filter(|i| state[*i].0 == 0)
        .take(MOST_ISSUES)
        .map(|i| Issue { step: Some(steps[i].name.clone()), message: format!("nothing leads from the root `{}` to this step, so it isn't in the model", steps[root].name) })
        .collect();
    let mut place = vec![0; steps.len()];
    order.iter().enumerate().for_each(|(n, i)| place[*i] = n);
    let mut taken: Vec<Option<Step>> = steps.into_iter().map(Some).collect();
    let mut out: Vec<Step> = Vec::with_capacity(order.len());
    let mut counts: Vec<[u64; 2]> = Vec::new();
    for i in order {
        let mut s = taken[i].take().unwrap();
        match &mut s.op {
            Op::Shape(_) | Op::Sculpt(_) => {}
            Op::Union(c) | Op::Subtract(c) | Op::Intersect(c) | Op::Group(c) => c.iter_mut().for_each(|c| *c = place[*c]),
            Op::Copies { of, .. } | Op::Detail { of, .. } => *of = place[*of],
        }
        let mut hash = Fnv(s.hash);
        hash.word(VERSION);
        s.op.uses().iter().for_each(|c| hash.bytes(&out[*c].hash.to_le_bytes()));
        s.hash = hash.0;
        let mut count = match &s.op {
            Op::Shape(shape) => [1, shape.triangles()],
            // Known once it is made. What copies come to is checked then.
            Op::Sculpt(_) => [1, 0],
            op => op.uses().iter().fold([0u64; 2], |n, c| [0, 1].map(|k| n[k].saturating_add(counts[*c][k]))),
        };
        if let Op::Copies { at, .. } = &s.op {
            count = count.map(|c| c.saturating_mul(at.count as u64));
        }
        if s.nothing {
            count = [0; 2];
        }
        if let Op::Detail { how, .. } = &s.op {
            count[1] = how.triangles(count[1]);
        }
        let most = if matches!(s.op, Op::Shape(_)) { MOST_IN_SHAPE } else { MOST_TRIANGLES };
        for (what, n, most, instead) in [("shapes", count[0], MOST_SHAPES, "copies"), ("triangles", count[1], most, "`segments` or copies")] {
            if n > most {
                return Err(vec![Issue { step: Some(s.name), message: format!("this makes {n} {what}, and the most is {most}; use fewer {instead}") }]);
            }
        }
        counts.push(count);
        out.push(s);
    }
    let mut hash = Fnv::default();
    hash.word(VERSION);
    hash.bytes(&out[out.len() - 1].hash.to_le_bytes());
    Ok(Recipe { steps: out, hash: hash.0, notes, wear: None, levels: Vec::new() })
}

fn step(name: &str, json: &Json, all: &[(String, Json)], names: &FastMap<&str, usize>, r: &mut Reading) -> Option<Step> {
    let Json::Map(map) = json else {
        r.fail(format!("a step must be an object such as {{\"op\": \"sphere\", \"radius\": 1}}, but it is {}", json.kind()));
        return None;
    };
    let mut f = Fields::new(r, "a step", "", map);
    let op = match f.get("op") {
        Some(Json::Text(t)) => t.as_str(),
        _ => {
            f.fail(format!("a step needs `op`, which is one of {}, {} and {}", list(&SHAPES), list(&OPS), list(&DETAILS)));
            return None;
        }
    };
    if !SHAPES.contains(&op) && !OPS.contains(&op) && !DETAILS.contains(&op) {
        let near = nearest(op, SHAPES.into_iter().chain(OPS).chain(DETAILS));
        f.fail(match near {
            Some(n) => format!("there is no op \"{op}\"; did you mean \"{n}\"?"),
            None => format!("there is no op \"{op}\"; use one of {}, {} and {}", list(&SHAPES), list(&OPS), list(&DETAILS)),
        });
        return None;
    }
    f.r.hash.text(op);
    let article = if op.starts_with(['a', 'e', 'i', 'o', 'u']) && op != "union" { "an" } else { "a" };
    let mut f = Fields::new(r, &format!("{article} {op}"), "", map);
    f.get("op");
    let steps = Steps { all, names };
    let op = if SHAPES.contains(&op) {
        Op::Shape(shape(op, &mut f))
    } else if DETAILS.contains(&op) {
        Op::Detail { of: steps.one(&mut f, "of"), how: detail::read(op, &mut f) }
    } else {
        combine(op, &mut f, &steps)
    };
    let place = placing(&mut f);
    let nothing = place.is_none() || match &op {
        Op::Shape(s) => s.is_nothing(),
        Op::Sculpt(s) => s.is_nothing(),
        Op::Detail { how, .. } => how.leaves_nothing(),
        _ => false,
    };
    let part = f.name("part");
    let faces = match &op {
        // Its names still count where a later step asks for them.
        Op::Shape(_) if nothing => faces(&mut f, || (0..FACES.len() as u8).collect()),
        Op::Shape(s) => faces(&mut f, || s.faces()),
        Op::Detail { how, .. } if !how.faces().is_empty() => faces(&mut f, || FACES.iter().enumerate().filter(|n| how.faces().contains(n.1)).map(|n| n.0 as u8).collect()),
        _ => vec![],
    };
    let op = match op {
        Op::Detail { of, how } if how.changes_nothing() => Op::Copies { of, at: Copies { count: 1, rule: Rule::Beside(Affine::HOME) }, join: true, restyle: false },
        op => op,
    };
    let uv = uv(&mut f);
    let crease = f.get("crease").is_some().then(|| f.number("crease", None, Is::Within(0.0, 180.0)));
    f.done();
    Some(Step { name: name.into(), op, place: place.unwrap_or(Affine::HOME), nothing, look: Look { part, faces, uv, crease }, hash: 0 })
}

/// `position`, `rotation`, `scale` and `mirror`: first scaled and mirrored, then turned, then moved. None if a scale of
/// 0 leaves nothing.
pub(crate) fn placing(f: &mut Fields) -> Option<Affine> {
    let at = f.vector("position", Some([0.0; 3]), Is::Any);
    let turn = f.vector("rotation", Some([0.0; 3]), Is::Within(-36000.0, 36000.0));
    let mut scale: D3 = f.spread("scale", Some(1.0), Is::Within(-1000.0, 1000.0));
    if f.get("mirror").is_some() {
        scale[f.choice("mirror", &AXES, None)] *= -1.0;
    }
    let flat = scale.iter().any(|s| s.abs() < LEAST);
    (!flat).then(|| Affine::at(at).after(&Affine::turned(turn)).after(&Affine::scaled(scale)))
}

fn faces(f: &mut Fields, has: impl FnOnce() -> Vec<u8>) -> Vec<(u8, String)> {
    let map = match f.get("faces") {
        None => return vec![],
        Some(Json::Map(m)) => m,
        Some(other) => {
            f.fail(format!("`faces` must be an object that names parts by face, such as {{\"top\": \"roof\"}}, but it is {}", other.kind()));
            return vec![];
        }
    };
    // A shape with mistakes in it can't be asked.
    if !f.r.issues.is_empty() {
        return vec![];
    }
    let has = has();
    let names: Vec<&str> = has.iter().map(|i| FACES[*i as usize]).collect();
    let mut out: Vec<(u8, String)> = Vec::new();
    for (face, part) in map {
        match (FACES.iter().position(|n| n == face).filter(|n| has.contains(&(*n as u8))), part) {
            (None, _) => f.fail(format!("this shape has no face \"{face}\"; it has {}", list(&names))),
            (Some(n), Json::Text(t)) if !t.is_empty() && t.len() <= 100 => {
                let at = out.iter().take_while(|o| o.0 < n as u8).count();
                out.insert(at, (n as u8, t.clone()));
            }
            (Some(_), other) => f.fail(format!("the part of face \"{face}\" must be a name in double quotes, but it is {}", other.kind())),
        }
    }
    out.iter().for_each(|(n, p)| {
        f.r.hash.word(*n as u32);
        f.r.hash.text(p);
    });
    out
}

fn uv(f: &mut Fields) -> Option<Uv> {
    const MAPS: [&str; 4] = ["shape", "box", "plane", "cylinder"];
    let given = f.get("uv")?;
    let word;
    let map = match given {
        Json::Text(_) => {
            word = vec![("map".to_string(), given.clone())];
            &word
        }
        Json::Map(m) => m,
        other => {
            f.fail(format!("`uv` must be \"shape\", \"box\", \"plane\" or \"cylinder\", or an object with `map`, `axis` and `size`, but it is {}", other.kind()));
            return None;
        }
    };
    let mut g = Fields::new(f.r, "a uv", "`uv`: ", map);
    let map = [Map::Shape, Map::Box, Map::Plane, Map::Cylinder][g.choice("map", &MAPS, None)];
    let axis = if matches!(map, Map::Plane | Map::Cylinder) { g.choice("axis", &AXES, Some(if map == Map::Plane { 2 } else { 1 })) } else { 0 };
    let size = if map == Map::Shape { [1.0; 2] } else { g.spread("size", Some(1.0), Is::Length) };
    g.done();
    Some(Uv { map, axis, size })
}

struct Steps<'a> {
    all: &'a [(String, Json)],
    names: &'a FastMap<&'a str, usize>,
}

impl Steps<'_> {
    fn find(&self, f: &mut Fields, key: &str, v: &Json) -> usize {
        let Json::Text(t) = v else {
            let hint = if matches!(v, Json::Map(_)) { "; give that step a name in `nodes` and write the name here" } else { "" };
            f.fail(format!("`{key}` must be the name of a step, but it is {}{hint}", v.kind()));
            return 0;
        };
        self.names.get(t.as_str()).copied().unwrap_or_else(|| {
            // Looking for the nearest of thousands of names takes a while, and this one wouldn't be told.
            if f.r.issues.len() >= MOST_ISSUES {
                return 0;
            }
            let near = nearest(t, names_in_order(self.all)).map_or(String::new(), |n| format!("; did you mean `{n}`?"));
            f.fail(format!("`{key}` is \"{t}\", but there is no such step{near}"));
            0
        })
    }

    fn one(&self, f: &mut Fields, key: &'static str) -> usize {
        match f.get(key) {
            Some(v) => self.find(f, key, v),
            None => {
                f.fail(format!("it needs `{key}`, the name of a step"));
                0
            }
        }
    }

    /// One name, or a list of them.
    fn many(&self, f: &mut Fields, key: &'static str, least: usize) -> Vec<usize> {
        let out: Vec<usize> = match f.get(key) {
            Some(Json::List(l)) => l.iter().map(|v| self.find(f, key, v)).collect(),
            Some(v) => vec![self.find(f, key, v)],
            None => vec![],
        };
        if out.len() < least {
            f.fail(format!("it needs `{key}`, a list with the names of at least {least} step{}", if least > 1 { "s" } else { "" }));
        }
        f.r.hash.word(out.len() as u32);
        out
    }
}

fn combine(op: &str, f: &mut Fields, steps: &Steps) -> Op {
    match op {
        "sculpt" => Op::Sculpt(Box::new(sculpt::read(f))),
        "union" => Op::Union(steps.many(f, "of", 1)),
        "intersect" => Op::Intersect(steps.many(f, "of", 2)),
        "group" => Op::Group(steps.many(f, "of", 1)),
        "subtract" => {
            let mut all = vec![steps.one(f, "from")];
            all.extend(steps.many(f, "cut", 1));
            Op::Subtract(all)
        }
        "copy" => Op::Copies { of: steps.one(f, "of"), at: Copies { count: 1, rule: Rule::Beside(Affine::HOME) }, join: false, restyle: true },
        "mirror" => {
            let of = steps.one(f, "of");
            let axis = f.choice("axis", &AXES, None);
            let offset = f.number("offset", Some(0.0), Is::Any);
            let join = f.flag("join", true);
            let (mut scale, mut at) = ([1.0; 3], [0.0; 3]);
            scale[axis] = -1.0;
            at[axis] = 2.0 * offset;
            Op::Copies { of, at: Copies { count: 2, rule: Rule::Beside(Affine { at, ..Affine::scaled(scale) }) }, join, restyle: false }
        }
        "array" => {
            let of = steps.one(f, "of");
            let count = f.count("count", None, 0, MOST_COPIES);
            let step: D3 = f.vector("step", None, Is::Any);
            let join = f.flag("join", true);
            Op::Copies { of, at: Copies { count, rule: Rule::Array(step) }, join, restyle: false }
        }
        "radial" => {
            let of = steps.one(f, "of");
            let count = f.count("count", None, 0, MOST_COPIES);
            let axis = f.choice("axis", &AXES, Some(1));
            let start = f.number("startAngle", Some(0.0), Is::Within(-36000.0, 36000.0));
            let sweep = f.number("sweep", Some(360.0), Is::Within(-36000.0, 36000.0));
            let rise = f.number("rise", Some(0.0), Is::Any);
            let join = f.flag("join", true);
            let ends = f.flag("ends", false);
            let gaps = if ends { count.saturating_sub(1).max(1) } else { count };
            let rule = Rule::Radial { axis, start, gap: sweep / gaps.max(1) as f64, rise };
            Op::Copies { of, at: Copies { count, rule }, join, restyle: false }
        }
        _ => {
            let of = steps.one(f, "of");
            let points = f.points("points", 2);
            let count = f.count("count", None, 0, MOST_COPIES);
            let smooth = f.flag("smooth", false);
            let closed = f.flag("closed", false);
            let align = f.choice("align", &["upright", "path", "none"], Some(0));
            let join = f.flag("join", true);
            Op::Copies { of, at: Copies { count, rule: Rule::Along { points, smooth, closed, align } }, join, restyle: false }
        }
    }
}

/// Copies spaced evenly along a path. Their z follows it, and their y stays up, or as near as the path allows.
fn along(path: &[D3], count: u32, smooth: bool, closed: bool, align: usize) -> Vec<Copy> {
    let mut path = path.to_vec();
    path.dedup_by(|a, b| len(sub(*a, *b)) < 1e-12);
    if path.len() < 2 || count == 0 {
        return vec![Copy::at(Affine::at(path.first().copied().unwrap_or([0.0; 3]))); count.min(1) as usize];
    }
    let gaps = if closed { count } else { (count - 1).max(1) };
    let share = |i: u32| i as f64 / gaps as f64;
    let places: Vec<(D3, D3)> = if smooth {
        let c = Curve::new(path, closed);
        (0..count).map(|i| (c.at(share(i)), c.tangent(share(i)))).collect()
    } else {
        if closed {
            path.push(path[0]);
        }
        let mut length = vec![0.0];
        path.windows(2).for_each(|w| length.push(length[length.len() - 1] + len(sub(w[1], w[0]))));
        let total = length[length.len() - 1];
        (0..count)
            .map(|i| {
                let d = share(i) * total;
                let k = length.partition_point(|l| *l <= d + total * 1e-12).clamp(1, path.len() - 1);
                let way = sub(path[k], path[k - 1]);
                (add(path[k - 1], mul(way, (d - length[k - 1]) / len(way).max(f64::MIN_POSITIVE))), unit(way))
            })
            .collect()
    };
    let mut ways: Vec<D3> = places.iter().map(|p| p.1).collect();
    if align == 0 {
        // Where the path runs straight up, the way it went before.
        let level = |w: D3| Some(unit([w[0], 0.0, w[2]])).filter(|_| w[0].abs() + w[2].abs() > 1e-6);
        let mut last = ways.iter().find_map(|w| level(*w)).unwrap_or([0.0, 0.0, 1.0]);
        ways.iter_mut().for_each(|w| {
            last = level(*w).unwrap_or(last);
            *w = last;
        });
    }
    let ups = ups_beside(&ways);
    (0..places.len())
        .map(|i| {
            let at = places[i].0;
            Copy::at(if align == 2 { Affine::at(at) } else { Affine::columns(cross(ups[i], ways[i]), ups[i], ways[i], at) })
        })
        .collect()
}

fn shape(op: &str, f: &mut Fields) -> Shape {
    let turn = |f: &mut Fields| {
        let start = f.number("startAngle", Some(0.0), Is::Within(-36000.0, 36000.0));
        Turn { start, sweep: f.number("sweep", Some(360.0), Is::Within(0.0, 360.0)) }
    };
    match op {
        "box" => {
            let size = ["width", "height", "depth"].map(|k| f.number(k, None, Is::Size));
            Shape::Box { size, corner_radius: f.number("cornerRadius", Some(0.0), Is::Size), segments: f.segments([1; 3], [1; 3]) }
        }
        "sphere" => {
            let radius = f.spread("radius", None, Is::Size);
            let segments = f.segments([32, 16], [3, 2]);
            let turn = turn(f);
            let start = f.number("startLatitude", Some(0.0), Is::Within(0.0, 180.0));
            let latitude = Turn { start, sweep: f.number("latitudeSweep", Some(180.0), Is::Within(0.0, 180.0)) };
            Shape::Sphere { radius, segments, turn, latitude, capped: f.flag("capped", true) }
        }
        "cylinder" => {
            let [top, bottom] = f.spread("radius", None, Is::Size);
            let height = f.number("height", None, Is::Size);
            let segments = f.segments_around(1);
            Shape::Cylinder { top, bottom, height, segments, turn: turn(f), capped: f.flag("capped", true) }
        }
        "cone" => {
            let bottom = f.number("radius", None, Is::Size);
            let height = f.number("height", None, Is::Size);
            let segments = f.segments_around(1);
            Shape::Cylinder { top: 0.0, bottom, height, segments, turn: turn(f), capped: f.flag("capped", true) }
        }
        "torus" => {
            let radius = f.number("radius", None, Is::Size);
            let thickness = f.number("thickness", None, Is::Size);
            if thickness >= radius && radius > 0.0 {
                f.fail(format!("`thickness` is the radius of the ring itself and must be below `radius`, but it is {thickness} against {radius}"));
            }
            let segments = f.segments([16, 48], [3, 3]);
            Shape::Torus { radius, thickness, segments, turn: turn(f), capped: f.flag("capped", true) }
        }
        "torusKnot" => {
            let radius = f.number("radius", None, Is::Size);
            let thickness = f.number("thickness", None, Is::Size);
            let segments = f.segments([64, 8], [3, 3]);
            let windings: D2 = f.vector("windings", Some([2.0, 3.0]), Is::Within(1.0, 100.0));
            if windings.iter().any(|w| w.fract() != 0.0) {
                f.fail("`windings` must be whole numbers, or the knot doesn't close".into());
            }
            Shape::TorusKnot { radius, thickness, segments, windings }
        }
        "capsule" => {
            let radius = f.number("radius", None, Is::Size);
            Shape::Capsule { radius, height: f.number("height", None, Is::Size), segments: f.segments([16, 8], [3, 1]) }
        }
        "polyhedron" => {
            let shape = f.choice("shape", &["tetrahedron", "octahedron", "icosahedron", "dodecahedron"], None) as u32;
            Shape::Polyhedron { shape, radius: f.number("radius", None, Is::Size), detail: f.count("segments", Some(0), 0, 64) }
        }
        "plane" => Shape::Plane { size: ["width", "height"].map(|k| f.number(k, None, Is::Size)), segments: f.segments([1; 2], [1; 2]) },
        "circle" => {
            let radius = f.number("radius", None, Is::Size);
            let [segments] = f.segments([32], [3]);
            Shape::Circle { radius, segments, turn: turn(f) }
        }
        "ring" => {
            let radius = f.number("radius", None, Is::Size);
            let inner = f.number("innerRadius", None, Is::Size);
            if inner > radius && radius > 0.0 {
                f.fail(format!("`innerRadius` must not be above `radius`, but it is {inner} against {radius}"));
            }
            let segments = f.segments_around(1);
            Shape::Ring { radius, inner, segments, turn: turn(f) }
        }
        "lathe" => {
            let points: Vec<D2> = f.points("points", 2);
            if points.iter().any(|p| p[0] < 0.0) {
                f.fail("`points` are [distance from the axis, height], so the first number of each can't be below 0".into());
            }
            if !points.is_empty() && points.iter().all(|p| p[0] < LEAST_TURNED) {
                f.fail("`points` all lie on the axis; give at least one a distance from it".into());
            }
            let distinct = points.windows(2).any(|w| dist2(w[0], w[1]) > 1e-9);
            if !points.is_empty() && !distinct {
                f.fail("`points` all lie in one place".into());
            }
            let smooth = f.flag("smooth", false);
            let [segments, steps] = f.segments_around(if smooth { STEPS } else { 1 });
            if points.len() as u64 * steps as u64 > MOST_ON_LINE {
                f.fail(format!("`points` and `segments` make a line of more than {MOST_ON_LINE} points; use fewer"));
            }
            Shape::Lathe { points, smooth, steps, segments, turn: turn(f), capped: f.flag("capped", true) }
        }
        "tube" => {
            let points = f.points("points", 2);
            let radius = f.number("radius", None, Is::Size);
            let [steps, around] = f.segments([STEPS, 8], [1, 3]);
            let closed = f.flag("closed", false);
            let stretches = points.len().max(2) as u32 - !closed as u32;
            let distinct = points.windows(2).filter(|w| len(sub(w[0], w[1])) > 1e-9).count();
            if !points.is_empty() && distinct + 1 < points.len() {
                f.fail("`points` has two points in one place after each other; remove one".into());
            }
            if closed && points.len() < 3 || closed && len(sub(points[0], points[points.len() - 1])) < 1e-9 {
                f.fail("a closed tube needs 3 points or more, and joins the last to the first by itself; don't repeat the first".into());
            }
            Shape::Tube { points, closed, radius, segments: [stretches * steps, around], even: false, capped: f.flag("capped", true) }
        }
        "extrude" => {
            let outline = outlines(f);
            let depth = f.number("depth", None, Is::Size);
            Shape::Extrude { outline, depth, bevel: rim(f) }
        }
        "sweep" => {
            let outline = outlines(f);
            let path = f.points("points", 2);
            let smooth = f.flag("smooth", false);
            let closed = f.flag("closed", false);
            let twist = f.number("twist", Some(0.0), Is::Within(-36000.0, 36000.0));
            let end_scale = f.number("endScale", Some(1.0), Is::Within(0.0, 1000.0));
            let end_scale = if end_scale < LEAST { 0.0 } else { end_scale };
            let [segments] = f.segments([if smooth || twist != 0.0 { STEPS } else { 1 }], [1]);
            if closed && (twist % 360.0 != 0.0 || end_scale != 1.0) {
                f.fail("a closed sweep must end as it began: `twist` has to be whole turns of 360, and `endScale` has to be 1".into());
            }
            let upright = f.flag("upright", false);
            Shape::Sweep { outline, path, smooth, closed, segments, twist, end_scale, upright, capped: f.flag("capped", true) }
        }
        _ => {
            let sections = sections(f);
            let smooth = f.flag("smooth", false);
            let [segments] = f.segments([if smooth { STEPS } else { 1 }], [1]);
            Shape::Loft { sections, smooth, segments, capped: f.flag("capped", true) }
        }
    }
}

/// Rows between two points of anything smooth, unless `segments` says.
const STEPS: u32 = 8;
const LEAST_TURNED: f64 = 1e-9;
/// Corners of an outline, or points of a lathe's profile, once made smooth.
const MOST_ON_LINE: u64 = 100_000;

/// An extrusion's own rim, which stands out from its path. The `bevel` step cuts into what is there.
fn rim(f: &mut Fields) -> Option<Bevel> {
    let map = match f.get("bevel") {
        None => return None,
        Some(Json::Map(map)) => map,
        Some(other) => {
            f.fail(format!("`bevel` must be an object such as {{\"size\": 0.1, \"thickness\": 0.1}}, but it is {}", other.kind()));
            return None;
        }
    };
    let within = format!("{}`bevel`: ", f.within);
    let mut g = Fields::new(f.r, "a bevel", &within, map);
    let (size, thickness) = (g.number("size", None, Is::Size), g.number("thickness", None, Is::Size));
    let out = Bevel { size, thickness, offset: g.number("offset", Some(0.0), Is::Any), segments: g.count("segments", Some(3), 1, 16) };
    g.done();
    (size > 0.0 || thickness > 0.0).then_some(out)
}

pub(crate) fn outlines(f: &mut Fields) -> Vec<Outline> {
    const MOST: usize = 1000;
    match f.get("path") {
        Some(Json::List(l)) if l.first().is_some_and(|v| !is_point(v)) => {
            if l.len() > MOST {
                f.fail(format!("`path` takes up to {MOST} paths, but it has {}", l.len()));
                return vec![];
            }
            f.r.hash.word(l.len() as u32);
            l.iter().enumerate().filter_map(|(i, v)| outline(f, v, &format!("`path` {}: ", i + 1))).collect()
        }
        Some(v) => {
            f.r.hash.word(1);
            outline(f, v, "`path`: ").into_iter().collect()
        }
        None => {
            f.fail("it needs `path`: a list of [x, y] points, {\"circle\": 1} or {\"rect\": [2, 1]}, or a list of those, where one inside another is a hole".into());
            vec![]
        }
    }
}

fn is_point(v: &Json) -> bool {
    matches!(v, Json::List(l) if l.first().is_none_or(|v| matches!(v, Json::Number(_))))
}

fn outline(f: &mut Fields, v: &Json, within: &str) -> Option<Outline> {
    let bare;
    let map = match v {
        Json::Map(m) => m,
        Json::List(l) if l.first().is_some_and(is_point) => {
            bare = vec![("points".to_string(), v.clone())];
            &bare
        }
        other => {
            f.fail(format!("{within}it must be a list of [x, y] points, {{\"circle\": 1}} or {{\"rect\": [2, 1]}}, but it is {}", other.kind()));
            return None;
        }
    };
    let before = f.r.issues.len();
    let whole = format!("{}{within}", f.within);
    let mut g = Fields::new(f.r, "a path", &whole, map);
    let out = if g.has("circle") {
        Outline::Circle { radius: g.spread("circle", None, Is::Size), segments: g.segments([32], [3])[0] }
    } else if g.has("rect") {
        Outline::Rect { size: g.vector("rect", None, Is::Size), corner_radius: g.number("cornerRadius", Some(0.0), Is::Size), segments: g.segments([8], [1])[0] }
    } else {
        let points = g.points("points", 3);
        let smooth = g.flag("smooth", false);
        // Straight stretches have no use for it.
        Outline::Points { points, smooth, segments: if smooth { g.segments([STEPS], [1])[0] } else { 1 } }
    };
    g.done();
    if f.r.issues.len() == before && !out.is_nothing() {
        if out.corners() > MOST_ON_LINE {
            f.fail(format!("{within}it has more than {MOST_ON_LINE} corners; use fewer points or `segments`"));
        } else if let Err(e) = out.ring() {
            f.fail(format!("{within}{e}"));
        }
    }
    Some(out)
}

fn sections(f: &mut Fields) -> Vec<Section> {
    let list = match f.get("sections") {
        Some(Json::List(l)) if (2..=1000).contains(&l.len()) => l,
        _ => {
            f.fail("it needs `sections`, a list of 2 to 1000 such as {\"path\": {\"circle\": 1}, \"position\": [0, 0, 2]}; without `rotation` a section faces along z".into());
            return vec![];
        }
    };
    f.r.hash.word(list.len() as u32);
    let mut out: Vec<Section> = Vec::new();
    for (i, v) in list.iter().enumerate() {
        let within = format!("section {}: ", i + 1);
        let Json::Map(map) = v else {
            f.fail(format!("{within}it must be an object with `path` and `position`, but it is {}", v.kind()));
            continue;
        };
        let mut g = Fields::new(f.r, "a section", &within, map);
        let given = g.get("path");
        let outline = match given {
            Some(Json::List(l)) if l.first().is_some_and(|v| !is_point(v)) => {
                g.fail("a section takes one `path`, without holes; make a second loft for the hole and `subtract` it".into());
                None
            }
            Some(v) => outline(&mut g, v, "`path`: "),
            None => {
                g.fail("it needs `path`".into());
                None
            }
        };
        let place = placing(&mut g).unwrap_or_else(|| {
            g.fail("a section's `scale` can't be 0; for a pointed end give its `path` a size of 0".into());
            Affine::HOME
        });
        if out.last().is_some_and(|o| len(sub(o.place.at, place.at)) < 1e-9) {
            g.fail("it lies where the section before it does; move one of them with `position`".into());
        }
        g.done();
        out.extend(outline.map(|outline| Section { outline, place }));
    }
    out
}
