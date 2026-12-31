//! `sculpt`: forms that flow into each other, and the work done on their surface, as an ordered list of edits. Each acts
//! on what the ones before it made. `docs/design.md` says how it becomes a mesh.

// The renderer only reads one.
#![cfg_attr(not(feature = "boolean"), allow(dead_code, unused_imports))]

#[cfg(feature = "boolean")]
mod place;

#[cfg(feature = "boolean")]
pub use ms_solid::sculpt::stitch::Kept;
#[cfg(feature = "boolean")]
pub use place::{shared, shared_by};

use crate::boolean::Limits;
use crate::fields::{Fields, Is, LEAST, list, nearest};
use crate::json::Json;
use crate::math::*;
use crate::recipe::{outlines, placing};
use crate::shapes::Source;
use crate::shapes::curve::through;
use ms_solid::noise::Noise;
use ms_solid::sculpt::field::{Mode, Picture};
use ms_solid::sculpt::form::Form;
#[cfg(feature = "boolean")]
use ms_solid::sculpt::tris::Tris;
#[cfg(feature = "boolean")]
use std::sync::Arc;
#[cfg(feature = "boolean")]
use ms_solid::sculpt::stitch::{Made, USUAL, mesh, steps};

#[derive(Clone, Debug)]
pub struct Sculpt {
    /// The step that is a solid to start from.
    pub of: Option<usize>,
    edits: Vec<Edit>,
    /// The axis its two sides differ in.
    symmetry: Option<usize>,
    /// How long the edge of a triangle is.
    detail: Option<f64>,
}

#[derive(Clone, Debug)]
struct Edit {
    /// For messages, such as "edit 3 `nose`".
    said: String,
    name: Option<String>,
    what: What,
    place: Affine,
    onto: Option<Onto>,
    /// The name of the form it is laid on, whatever stands in front of that.
    of: Option<String>,
    align: bool,
    once: bool,
    part: Option<String>,
    detail: Option<f64>,
    /// Of all that is said in it.
    hash: u128,
}

/// How it is laid on the surface.
#[derive(Clone, Copy, Debug)]
enum Onto {
    /// As seen along an axis, and from which end.
    Side(usize, f64),
    Nearest,
}

/// A line's points with their radius and thickness.
#[derive(Clone, Debug)]
struct Drawn {
    points: Vec<[f64; 5]>,
    closed: bool,
    facing: Option<D3>,
    /// It has a flat side, whose way isn't said.
    flat: bool,
    /// It is laid on a surface as one, and not point by point.
    whole: bool,
}

#[derive(Clone, Debug)]
enum Solid {
    Form(Form),
    Line(Drawn),
    Group { edits: Vec<Edit>, symmetry: Option<usize> },
}

/// A ball or a line that a change is made in.
#[derive(Clone, Debug)]
struct Spot {
    at: Option<Result<D3, Drawn>>,
    soft: f64,
    masks: Vec<Mask>,
}

/// Where in there, by how the surface runs. What isn't said goes by the solid or by the edit.
#[derive(Clone, Copy, Debug)]
struct Mask {
    /// Into `MASKS`.
    kind: usize,
    width: Option<f64>,
    spread: Option<f64>,
    softness: Option<f64>,
    /// How many features to a metre, and which. None is a clean border.
    noise: Option<(Option<f64>, u32)>,
}

/// A copy of a stamp, before the edit's own place, and how high it is beside the others.
#[derive(Clone, Debug)]
struct Spread {
    place: Affine,
    tall: f64,
}

#[derive(Clone, Debug)]
enum What {
    /// `blend` from a line's start to its end. Unset, it goes by the form, up to what the sculpture says.
    Solid { solid: Solid, mode: Mode, blend: Option<D2>, most: f64 },
    Pull { at: Spot, by: D3 },
    Pinch { at: Spot, amount: f64 },
    Inflate { at: Spot, amount: f64 },
    /// Unset, `blend` is what the sculpture says, up to what suits the place.
    Flatten { at: Spot, facing: Option<D3>, blend: Option<f64>, most: f64 },
    Groove { at: Spot, depth: f64, sharp: bool },
    Smooth { at: Spot, amount: f64 },
    Paint { at: Spot },
    Noise { at: Spot, noise: Noise, size: D3, amount: f64, seed: u32, octaves: u32 },
    /// With `places`, there instead of once, and the highest counts.
    Stamp { size: D2, depth: f64, picture: Picture, places: Option<Vec<Spread>> },
}

const FORMS: [&str; 9] = ["sphere", "box", "capsule", "cylinder", "torus", "lathe", "tube", "extrude", "group"];
const WORK: [&str; 10] = ["pull", "inflate", "flatten", "pinch", "groove", "crease", "smooth", "noise", "stamp", "paint"];
const MASKS: [&str; 5] = ["edges", "creases", "top", "bottom", "noise"];
/// Masks of a layer that a solid can't have.
const UNSEEN: [(&str, &str); 4] = [
    ("rim", "goes by the camera, and a solid is the same from everywhere"),
    ("facing", "goes by the camera, and a solid is the same from everywhere"),
    ("picture", "lies on UVs, which a solid has none of yet; press it on with a `stamp`"),
    ("shader", "is worked out where a pixel is drawn, after the solid is made; use it in a material's `layers`"),
];
/// Work that takes a `mask`.
const MASKED: [&str; 4] = ["inflate", "noise", "smooth", "paint"];
const SIDES: [&str; 7] = ["right", "left", "top", "bottom", "front", "back", "nearest"];
const AXES: [&str; 3] = ["x", "y", "z"];
/// Words for what has another one here.
const OTHERS: [(&str, &str); 13] = [
    ("ball", "`sphere`"),
    ("ellipsoid", "`sphere` with three numbers in `radius`"),
    ("cone", "`cylinder` with `radius` [0, 1], or a `tube` whose radius goes to 0"),
    ("roundCone", "`tube` with two `points` and two numbers in `radius`"),
    ("roundedBox", "`box` with a `cornerRadius`"),
    ("limb", "`tube`"),
    ("move", "`pull`, with `by`"),
    ("grab", "`pull`, with `by`"),
    ("carve", "a form such as `sphere` or `tube` with `\"mode\": \"carve\"`"),
    ("cut", "a form such as `box` with `\"mode\": \"carve\"`"),
    ("subtract", "a form such as `sphere` with `\"mode\": \"carve\"`"),
    ("scrape", "`flatten`"),
    ("deflate", "`inflate` with an `amount` below 0"),
];
const MOST_EDITS: usize = 20_000;
const DEEPEST: usize = 8;

pub fn read(f: &mut Fields, of: Option<usize>) -> Sculpt {
    let detail = f.maybe("detail", Is::Length);
    let blend = f.maybe("blend", Is::Size);
    let symmetry = symmetry(f);
    let mut left = MOST_EDITS;
    Sculpt { of, edits: edits(f, blend, 0, &mut left), symmetry, detail }
}

fn symmetry(f: &mut Fields) -> Option<usize> {
    f.get("symmetry").is_some().then(|| f.choice("symmetry", &AXES, None))
}

fn edits(f: &mut Fields, blend: Option<f64>, deep: usize, left: &mut usize) -> Vec<Edit> {
    let all = match f.get("edits") {
        Some(Json::List(l)) => l,
        _ => {
            f.fail("it needs `edits`, a list such as [{\"op\": \"sphere\", \"radius\": 1}, {\"op\": \"tube\", \"points\": [[0, 0, 0], [0, 2, 0]], \"radius\": [0.5, 0.2]}]".into());
            return vec![];
        }
    };
    if all.len() > *left {
        f.fail(format!("it takes up to {MOST_EDITS} edits, but there are more"));
        return vec![];
    }
    *left -= all.len();
    f.r.hash.word(all.len() as u32);
    let outer = f.within.clone();
    let mut out = Vec::with_capacity(all.len());
    for (i, json) in all.iter().enumerate() {
        let said = match json {
            Json::Map(m) => match m.iter().find(|(k, _)| k == "name") {
                Some((_, Json::Text(n))) => format!("{outer}edit {} `{n}`", i + 1),
                _ => format!("{outer}edit {}", i + 1),
            },
            _ => format!("{outer}edit {}", i + 1),
        };
        let Json::Map(map) = json else {
            f.fail(format!("edit {}: it must be an object such as {{\"op\": \"sphere\", \"radius\": 1}}, but it is {}", i + 1, json.kind()));
            continue;
        };
        // Each has a hash of its own beside being in the step's.
        let before = std::mem::take(&mut f.r.hash);
        let mut g = Fields::new(f.r, "an edit", &format!("{said}: "), map);
        let e = edit(&mut g, said, blend, deep, left);
        if e.is_some() {
            g.done();
        }
        let own = std::mem::replace(&mut f.r.hash, before);
        f.r.hash.bytes(&own.0.to_le_bytes());
        out.extend(e.map(|e| Edit { hash: own.0, ..e }));
    }
    out
}

fn edit(f: &mut Fields, said: String, around: Option<f64>, deep: usize, left: &mut usize) -> Option<Edit> {
    let all = || format!("{} and {}", list(&FORMS), list(&WORK));
    let op = match f.get("op") {
        Some(Json::Text(t)) => t.as_str(),
        _ => {
            f.fail(format!("it needs `op`, which is a form or some work on the surface: {}", all()));
            return None;
        }
    };
    let Some(op) = FORMS.iter().chain(&WORK).find(|o| **o == op) else {
        let other = OTHERS.iter().find(|o| o.0 == op).map(|o| format!("; use {}", o.1));
        let near = nearest(op, FORMS.iter().chain(&WORK).copied()).map(|n| format!("; did you mean \"{n}\"?"));
        f.fail(format!("there is no op \"{op}\"{}", other.or(near).unwrap_or_else(|| format!("; use one of {}", all()))));
        return None;
    };
    f.r.hash.text(op);
    // Only for people, and in no hash.
    let hash = f.r.hash.clone();
    let name = f.name("name");
    f.r.hash = hash;
    let part = f.name("part");
    let detail = f.maybe("detail", Is::Length);
    let once = f.flag("once", false);
    let place = placing(f);
    let onto = f.get("onto").is_some().then(|| f.choice("onto", &SIDES, None)).map(|s| if s == 6 { Onto::Nearest } else { Onto::Side(s / 2, if s % 2 == 0 { 1.0 } else { -1.0 }) });
    let of = f.name("of");
    if of.is_some() && onto.is_none() {
        f.fail("`of` names the form that `onto` lays it on; say from which side too, such as `\"onto\": \"front\"`".into());
    }
    let align = f.flag("align", *op == "stamp");
    let mut nothing = place.is_none();
    let what = if FORMS.contains(op) {
        let mode = [Mode::Add, Mode::Carve, Mode::Keep][f.choice("mode", &["add", "carve", "keep"], Some(0))];
        let blend = match f.get("blend") {
            Some(Json::List(_)) if *op == "tube" => Some(f.vector("blend", None, Is::Size)),
            Some(_) => Some([f.number("blend", None, Is::Size); 2]),
            None => None,
        };
        let most = around.unwrap_or(f64::MAX);
        let solid = solid(op, f, around, deep, left)?;
        nothing |= is_nothing(&solid);
        What::Solid { solid, mode, blend, most }
    } else if *op == "stamp" {
        let size: D2 = ["width", "height"].map(|k| f.number(k, None, Is::Size));
        let depth = f.number("depth", None, Is::Any);
        let soft = f.number("soft", Some(0.2), Is::Within(0.0, 1.0));
        nothing |= size.contains(&0.0) || depth == 0.0;
        let picture = Picture { rows: picture(f), soft };
        let places = places(f, left);
        nothing |= places.as_ref().is_some_and(|p| p.is_empty());
        What::Stamp { size: size.map(|v| v.max(LEAST)), depth, picture, places }
    } else {
        let at = spot(op, f);
        nothing |= matches!(&at.at, Some(Ok(r)) if r.contains(&0.0)) || matches!(&at.at, Some(Err(l)) if l.points.iter().all(|p| p[3] == 0.0));
        let amount = |f: &mut Fields, is: Is| f.number("amount", None, is);
        let what = match *op {
            "pull" => What::Pull { at, by: f.vector("by", None, Is::Any) },
            "pinch" => What::Pinch { at, amount: amount(f, Is::Within(-1.0, 0.9)) },
            "inflate" => What::Inflate { at, amount: amount(f, Is::Any) },
            "flatten" => {
                let facing = facing(f);
                What::Flatten { at, facing, blend: f.maybe("blend", Is::Size), most: around.unwrap_or(0.0) }
            }
            "groove" | "crease" => What::Groove { at, depth: f.number("depth", None, Is::Any), sharp: *op == "crease" },
            "smooth" => What::Smooth { at, amount: amount(f, Is::Size) },
            "paint" => {
                if part.is_none() {
                    f.fail("a paint needs `part`, the name its surface gets".into());
                }
                What::Paint { at }
            }
            _ => {
                let noise = [Noise::Value, Noise::Ridged, Noise::Cellular][f.choice("noise", &["value", "ridged", "cellular"], Some(0))];
                // Along a line, across it and along it.
                let size = if matches!(&at.at, Some(Err(_))) {
                    let [across, along]: D2 = f.spread("size", None, Is::Length);
                    [across, across, along]
                } else {
                    f.spread("size", None, Is::Length)
                };
                What::Noise { at, noise, size, amount: amount(f, Is::Any), seed: f.count("seed", Some(0), 0, 1_000_000), octaves: f.count("octaves", Some(4), 1, 8) }
            }
        };
        nothing |= match &what {
            What::Pull { by, .. } => *by == [0.0; 3],
            What::Pinch { amount: v, .. } | What::Inflate { amount: v, .. } | What::Groove { depth: v, .. } | What::Smooth { amount: v, .. } | What::Noise { amount: v, .. } => v.abs() < LEAST,
            _ => false,
        };
        what
    };
    if nothing {
        // It is read as strictly, but does nothing.
        let everywhere = Spot { at: None, soft: 1.0, masks: Vec::new() };
        return Some(Edit { said, name, what: What::Inflate { at: everywhere, amount: 0.0 }, place: Affine::HOME, onto: None, of: None, align, once, part, detail, hash: 0 });
    }
    Some(Edit { said, name, what, place: place.unwrap_or(Affine::HOME), onto, of, align, once, part, detail, hash: 0 })
}

fn facing(f: &mut Fields) -> Option<D3> {
    let way = f.get("facing").is_some().then(|| f.vector("facing", None, Is::Any));
    if way.is_some_and(|d| len(d) < LEAST) {
        f.fail("`facing` must point somewhere, such as [0, 0, 1]".into());
    }
    way
}

/// One number for all points, or one for each.
fn each(f: &mut Fields, key: &'static str, count: usize, default: Option<&[f64]>) -> Vec<f64> {
    match f.get(key) {
        Some(Json::List(l)) => {
            let v: Vec<f64> = l.iter().filter_map(|v| if let Json::Number(v) = v { Some(if *v < LEAST { 0.0 } else { *v }) } else { None }).collect();
            if v.len() != l.len() || v.len() != count || l.iter().any(|v| matches!(v, Json::Number(v) if *v < 0.0 || *v > crate::fields::MOST)) {
                f.fail(format!("`{key}` must be one number from 0 on, or a list with one for each of the {count} `points`, but it has {}", l.len()));
                return vec![1.0; count];
            }
            v.iter().for_each(|v| f.r.hash.number(*v));
            v
        }
        None if default.is_some() => default.unwrap().to_vec(),
        _ => vec![f.number(key, None, Is::Size); count],
    }
}

fn drawn(f: &mut Fields) -> Drawn {
    let points: Vec<D3> = f.points("points", 2);
    if points.len() > 1000 {
        f.fail(format!("`points` takes up to 1000 points in an edit, but it has {}; draw it in more than one", points.len()));
        return Drawn { points: vec![[0.0; 5]; 2], closed: false, facing: None, flat: false, whole: false };
    }
    let radius = each(f, "radius", points.len(), None);
    let closed = f.flag("closed", false);
    let mut all: Vec<[f64; 5]> = points.iter().zip(&radius).map(|(p, r)| [p[0], p[1], p[2], *r, *r]).collect();
    all.dedup_by(|a, b| len(sub([a[0], a[1], a[2]], [b[0], b[1], b[2]])) < 1e-9);
    if closed && all.len() > 2 && len(sub([all[0][0], all[0][1], all[0][2]], points[points.len() - 1])) < 1e-9 {
        all.pop();
    }
    if !points.is_empty() && all.len() < 2 + closed as usize {
        f.fail("`points` all lie in one place, or are too few to close; give at least two that are apart, or three for a closed one".into());
    }
    Drawn { points: all, closed, facing: None, flat: false, whole: false }
}

fn spot(op: &str, f: &mut Fields) -> Spot {
    let masks = if MASKED.contains(&op) { masks(f) } else { Vec::new() };
    let everywhere = matches!(op, "noise" | "inflate" | "smooth") || !masks.is_empty();
    let line = f.get("points").is_some();
    let at = if line {
        if f.has("position") {
            f.fail("it goes along `points` or sits at `position`, not both".into());
        }
        Some(Err(drawn(f)))
    } else if everywhere && !f.has("radius") && !f.has("position") {
        None
    } else {
        Some(Ok(f.spread("radius", None, Is::Size)))
    };
    let soft = if matches!(op, "groove" | "crease") { 1.0 } else { f.number("soft", Some(if op == "paint" { 0.0 } else { 1.0 }), Is::Within(0.0, 1.0)) };
    if !line && matches!(op, "groove" | "crease") {
        f.fail(format!("a {op} needs `points`, the line it runs along"));
    }
    Spot { at, soft: soft.max(0.02), masks }
}

/// One mask or a list of them, all of which have to say so.
fn masks(f: &mut Fields) -> Vec<Mask> {
    let given = match f.newer("mask") {
        None => return Vec::new(),
        Some(Json::List(l)) => &l[..],
        Some(one) => std::slice::from_ref(one),
    };
    let mut out = Vec::new();
    for each in given {
        let Json::Map(map) = each else {
            f.fail(format!("`mask` must be an object such as {{\"type\": \"edges\"}}, or a list of them, but it is {}", each.kind()));
            continue;
        };
        let within = format!("{}`mask`: ", f.within);
        let mut g = Fields::new(f.r, "a mask", &within, map);
        let kind = map.iter().find(|(k, _)| k == "type").map(|(_, v)| v);
        if let Some(why) = UNSEEN.iter().find(|u| matches!(kind, Some(Json::Text(t)) if t == u.0)) {
            g.fail(format!("\"{}\" {}; use one of {}", why.0, why.1, list(&MASKS)));
            continue;
        }
        let kind = g.choice("type", &MASKS, None);
        let mut m = Mask { kind, width: None, spread: None, softness: None, noise: Some((None, 0)) };
        if kind < 2 {
            m.width = g.maybe("width", Is::Length);
        }
        if kind < 4 {
            m.spread = g.maybe("spread", Is::Within(0.0, 1.0));
        }
        if kind < 3 {
            m.softness = g.maybe("softness", Is::Within(0.0, 1.0));
            m.noise = match g.get("noise") {
                None => m.noise,
                Some(Json::Null) => {
                    g.r.hash.word(1);
                    None
                }
                Some(Json::Map(map)) => {
                    let within = format!("{}`noise`: ", g.within);
                    let mut n = Fields::new(g.r, "a noise", &within, map);
                    let noise = pattern(&mut n);
                    n.done();
                    Some(noise)
                }
                Some(other) => {
                    let kind = other.kind();
                    g.fail(format!("`noise` must be an object such as {{\"scale\": 4}}, or null for a clean border, but it is {kind}"));
                    None
                }
            };
        } else if kind == 4 {
            m.noise = Some(pattern(&mut g));
        }
        g.done();
        out.push(m);
    }
    out
}

fn pattern(f: &mut Fields) -> (Option<f64>, u32) {
    (f.maybe("scale", Is::Length), f.count("seed", Some(0), 0, 1_000_000))
}

/// Without those that are scaled to nothing.
fn places(f: &mut Fields, left: &mut usize) -> Option<Vec<Spread>> {
    let all = match f.newer("places")? {
        Json::List(l) => l,
        other => {
            f.fail(format!("`places` must be a list such as [{{\"position\": [0, 0, 0]}}, {{\"position\": [0.1, 0, 0], \"rotation\": [0, 0, 10]}}], but it is {}", other.kind()));
            return None;
        }
    };
    if all.len() > *left {
        f.fail(format!("it takes up to {MOST_EDITS} edits, and each of the `places` counts as one, but there are more"));
        return None;
    }
    *left -= all.len();
    f.r.hash.word(all.len() as u32);
    let mut out = Vec::with_capacity(all.len());
    for (i, each) in all.iter().enumerate() {
        let within = format!("{}place {}: ", f.within, i + 1);
        let Json::Map(map) = each else {
            f.r.fail(format!("{within}it must be an object such as {{\"position\": [0, 0, 0]}}, but it is {}", each.kind()));
            continue;
        };
        let mut g = Fields::new(f.r, "a place", &within, map);
        out.extend(placing(&mut g).map(|place| Spread { tall: len(place.column(2)), place }));
        g.done();
    }
    Some(out)
}

fn picture(f: &mut Fields) -> Vec<Vec<f64>> {
    let what = "`picture` must be a list of rows from the top down, all as long, each a text of digits such as \"0259520\" or a list of numbers from 0 to 1";
    let rows: Option<Vec<Vec<f64>>> = match f.get("picture") {
        Some(Json::List(l)) if (1..=512).contains(&l.len()) => l
            .iter()
            .map(|row| match row {
                Json::Text(t) => t.chars().map(|c| c.to_digit(10).map(|d| d as f64 / 9.0)).collect(),
                Json::List(l) => l.iter().map(|v| if let Json::Number(v) = v { (0.0..=1.0).contains(v).then_some(*v) } else { None }).collect(),
                _ => None,
            })
            .collect(),
        _ => None,
    };
    match rows {
        Some(rows) if (1..=512).contains(&rows[0].len()) && rows.iter().all(|r| r.len() == rows[0].len()) => {
            f.r.hash.word(rows.len() as u32);
            rows.iter().flatten().for_each(|v| f.r.hash.number(*v));
            rows
        }
        _ => {
            f.fail(what.into());
            vec![vec![0.0]]
        }
    }
}

fn solid(op: &str, f: &mut Fields, blend: Option<f64>, deep: usize, left: &mut usize) -> Option<Solid> {
    let turned = |right: Vec<D2>, grown: f64| {
        let mirrored = right.iter().rev().filter(|p| p[0] > 0.0).map(|p| [-p[0], p[1]]);
        Form::Turned(right.iter().copied().chain(mirrored).collect(), grown)
    };
    Some(Solid::Form(match op {
        "sphere" => Form::Ball(f.spread("radius", None, Is::Size)),
        "box" => {
            let half: D3 = ["width", "height", "depth"].map(|k| f.number(k, None, Is::Size) / 2.0);
            let round = f.number("cornerRadius", Some(0.0), Is::Size);
            Form::Box(half, round.min(half[0]).min(half[1]).min(half[2]))
        }
        "capsule" => {
            let [top, bottom]: D2 = f.spread("radius", None, Is::Size);
            let h = f.number("height", None, Is::Size) / 2.0;
            if h == 0.0 {
                return Some(Solid::Form(Form::Ball([top.max(bottom); 3])));
            }
            return Some(Solid::Line(Drawn { points: vec![[0.0, -h, 0.0, bottom, bottom], [0.0, h, 0.0, top, top]], closed: false, facing: None, flat: false, whole: true }));
        }
        "cylinder" => {
            let [top, bottom]: D2 = f.spread("radius", None, Is::Size);
            let h = f.number("height", None, Is::Size) / 2.0;
            let c = f.number("cornerRadius", Some(0.0), Is::Size).min(h * 0.999).min(top.max(bottom) * 0.999);
            if top + bottom == 0.0 || h == 0.0 {
                return Some(Solid::Form(Form::Ball([0.0; 3])));
            }
            turned(vec![[(bottom - c).max(0.0), c - h], [(top - c).max(0.0), h - c]], c)
        }
        "torus" => {
            let radius = f.number("radius", None, Is::Size);
            Form::Torus(radius, f.number("thickness", None, Is::Size))
        }
        "lathe" => {
            let points: Vec<D2> = f.points("points", 2);
            let smooth = f.flag("smooth", false);
            if points.iter().any(|p| p[0] < 0.0) || !points.is_empty() && points.iter().all(|p| p[0] < 1e-9) || points.len() > 200 {
                f.fail("`points` are up to 200 of [distance from the axis, height], none below 0 and at least one away from the axis".into());
                return None;
            }
            let line = if smooth { through(&points, false, 6).into_iter().map(|p| [p[0].max(0.0), p[1]]).collect() } else { points };
            turned(line, 0.0)
        }
        "tube" => {
            let mut line = drawn(f);
            let radius: Vec<f64> = line.points.iter().map(|p| p[3]).collect();
            let thick = each(f, "thickness", radius.len(), Some(&radius));
            line.flat = f.has("thickness");
            line.facing = facing(f).filter(|_| line.flat);
            line.points.iter_mut().zip(thick).for_each(|(p, t)| p[4] = t);
            return Some(Solid::Line(line));
        }
        "extrude" => {
            let all = outlines(f);
            let half = f.number("depth", None, Is::Size) / 2.0;
            let round = f.number("cornerRadius", Some(0.0), Is::Size);
            let rings: Vec<Vec<D2>> = all.iter().filter(|o| !o.is_nothing()).filter_map(|o| o.ring().ok()).collect();
            if rings.is_empty() {
                return Some(Solid::Form(Form::Ball([0.0; 3])));
            }
            if rings.iter().map(|r| r.len()).sum::<usize>() > 2000 {
                f.fail("`path` has more than 2000 corners here; use fewer points or `segments`".into());
            }
            Form::Flat { rings, half, round: [round, round.min(half)] }
        }
        _ => {
            if deep >= DEEPEST {
                f.fail(format!("groups are more than {DEEPEST} deep here"));
                return None;
            }
            let symmetry = symmetry(f);
            return Some(Solid::Group { edits: edits(f, blend, deep + 1, left), symmetry });
        }
    }))
}

fn is_nothing(s: &Solid) -> bool {
    match s {
        Solid::Form(Form::Ball(r) | Form::Box(r, _)) => r.contains(&0.0),
        Solid::Form(Form::Torus(r, t)) => *r == 0.0 || *t == 0.0,
        Solid::Form(Form::Flat { half, .. }) => *half == 0.0,
        Solid::Form(_) => false,
        Solid::Line(l) => l.points.iter().all(|p| p[3] == 0.0 || p[4] == 0.0),
        Solid::Group { .. } => false,
    }
}

impl Sculpt {
    /// About how much surface it has, if nobody says how fine that is.
    #[cfg(feature = "boolean")]
    pub fn open_area(&self) -> Option<f64> {
        (self.detail.is_none() && self.of.is_none()).then(|| place::area(self, &[]))
    }

    /// Whether it starts from a solid and nobody says how fine it is.
    #[cfg(feature = "boolean")]
    pub fn is_open(&self) -> bool {
        self.detail.is_none() && self.of.is_some()
    }

    pub fn is_nothing(&self) -> bool {
        self.of.is_none() && self.edits.is_empty()
    }

    /// Names it gives to parts, for later steps.
    pub fn parts(&self) -> Vec<&String> {
        fn all<'a>(edits: &'a [Edit], out: &mut Vec<&'a String>) {
            for e in edits {
                out.extend(e.part.iter().filter(|p| !out.contains(p)).collect::<Vec<_>>());
                if let What::Solid { solid: Solid::Group { edits, .. }, .. } = &e.what {
                    all(edits, out);
                }
            }
        }
        let mut out = Vec::new();
        all(&self.edits, &mut out);
        out
    }
}

/// The solid a sculpture starts from: each of its pieces, with what tells it from others.
#[cfg(feature = "boolean")]
#[derive(Clone, Default)]
pub struct Start {
    pub pieces: Vec<(Arc<Tris>, u128)>,
    /// What parts its triangles are of, from the second on.
    pub parts: Vec<Option<String>>,
}

/// The mesh of a sculpture.
#[cfg(feature = "boolean")]
pub struct Sculpted {
    /// Its faces are numbers into `parts`.
    pub source: Source,
    pub parts: Vec<Option<String>>,
    pub notes: Vec<String>,
    /// There was too little left of the budget for all its seams to be as fine as they should.
    pub short: bool,
}

/// How much larger triangles may get than suits the size of a figure, for it to be made at all.
#[cfg(feature = "boolean")]
const MOST_LARGER: f64 = 6.0;

/// Makes it, but for what is kept of an earlier one.
#[cfg(feature = "boolean")]
pub fn sculpt(s: &Sculpt, kept: &mut Kept, limits: &mut Limits) -> Result<Sculpted, String> {
    sculpt_among(s, &Start::default(), 0.0, kept, limits)
}

/// One of many in a model, which needn't have triangles shorter than `least`.
#[cfg(feature = "boolean")]
pub fn sculpt_among(s: &Sculpt, start: &Start, least: f64, kept: &mut Kept, limits: &mut Limits) -> Result<Sculpted, String> {
    kept.turn += 1;
    let first = s.detail.unwrap_or_else(|| {
        let usual = place::usual(s, &start.pieces);
        // Of those that start from a solid it is known how many there are, and not how large they are.
        place::among(usual, if s.of.is_some() { least * usual } else { least })
    });
    let mut cell = first;
    // What there is may have to do for more than this one.
    let share = steps(limits) / 3 * 2;
    let usual = USUAL.min(share);
    let mut laying = place::Laying::new(cell, share);
    let mut placed = place::place(s, start, cell, &mut laying, kept)?;
    // Triangles get larger for as long as nothing is lost by that, and where that isn't enough, some more.
    let mut lost = placed.lost;
    let Made { mesh: m, parts, mut notes, short, most } = loop {
        let larger = place::coarser(cell);
        let next = if s.detail.is_some() || larger > MOST_LARGER * first { None } else { Some(place::place(s, start, larger, &mut laying, kept)?) };
        let usual = usual.max(laying.cost() + usual / 2);
        let fine = next.as_ref().is_some_and(|n| n.lost <= lost);
        match (mesh(placed, kept, limits, (usual, if fine { usual } else { u64::MAX })), next) {
            (Err(_), Some(n)) => (cell, lost, placed) = (larger, lost.max(n.lost), n),
            (made, _) => break made?,
        }
    };
    if cell > first {
        notes.push(format!("its triangles are {cell} long, where its size asks for {first}: that would take too much work{most}"));
    }
    Ok(Sculpted { source: Source { positions: m.positions, normals: m.normals, uvs: m.uvs, indices: m.indices, faces: m.faces }, parts, notes, short })
}

#[cfg(all(test, feature = "cases"))]
mod tests;
