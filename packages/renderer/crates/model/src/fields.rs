//! Reads one JSON object strictly: every field is asked for by name, and what nobody asked for is a mistake.
//! Whatever is read, defaults included, goes into the step's hash, so two ways to write one thing hash alike.

use crate::fast::Fnv;
use crate::json::Json;

/// What is wrong, and in which step. The message says what to change.
#[derive(Clone, Debug, PartialEq)]
pub struct Issue {
    pub step: Option<String>,
    pub message: String,
}

impl std::fmt::Display for Issue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.step {
            Some(s) => write!(f, "`{s}`: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

/// More than these only repeat themselves.
pub const MOST_ISSUES: usize = 20;
/// Lengths stay between these, so that their products stay ordinary numbers.
pub const LEAST: f64 = 1e-6;
pub const MOST: f64 = 1e6;

/// Words from elsewhere for what has another name here.
const OTHER_WORDS: [(&str, &[&str]); 9] = [
    ("at", &["position"]),
    ("translate", &["position"]),
    ("turn", &["rotation"]),
    ("rotate", &["rotation"]),
    ("size", &["width", "height", "depth"]),
    ("size", &["width", "height"]),
    ("outline", &["path"]),
    ("path", &["points"]),
    ("detail", &["segments"]),
];

/// What a step's reading leaves behind.
pub struct Reading<'a> {
    pub step: Option<&'a str>,
    pub issues: Vec<Issue>,
    pub hash: Fnv,
}

impl Reading<'_> {
    #[inline(never)]
    pub fn fail(&mut self, message: String) {
        if self.issues.len() < MOST_ISSUES {
            self.issues.push(Issue { step: self.step.map(|s| s.into()), message });
        }
    }
}

/// Which numbers a field takes.
#[derive(Clone, Copy, PartialEq)]
pub enum Is {
    Any,
    /// Zero or more. What is smaller than the least length counts as zero.
    Size,
    /// Above zero.
    Length,
    /// From, to.
    Within(f64, f64),
}

impl Is {
    fn takes(self, v: f64) -> bool {
        match self {
            Is::Any => v.abs() <= MOST,
            Is::Size => (0.0..=MOST).contains(&v),
            Is::Length => (LEAST..=MOST).contains(&v),
            Is::Within(a, b) => (a..=b).contains(&v),
        }
    }

    fn settle(self, v: f64) -> f64 {
        if self == Is::Size && v < LEAST { 0.0 } else { v }
    }

    fn say(self) -> String {
        match self {
            Is::Any => format!("between -{MOST} and {MOST}"),
            Is::Size => format!("from 0 to {MOST}"),
            Is::Length => format!("between {LEAST} and {MOST}"),
            Is::Within(a, b) => format!("between {a} and {b}"),
        }
    }
}

pub struct Fields<'a, 'r, 's> {
    pub r: &'r mut Reading<'s>,
    /// "a box".
    what: String,
    /// Where in the step the object is, such as "`path`: ". Empty for the step itself.
    pub within: String,
    map: &'a [(String, Json)],
    asked: Vec<&'static str>,
}

impl<'a, 'r, 's> Fields<'a, 'r, 's> {
    pub fn new(r: &'r mut Reading<'s>, what: &str, within: &str, map: &'a [(String, Json)]) -> Self {
        Fields { r, what: what.into(), within: within.into(), map, asked: Vec::new() }
    }

    #[inline(never)]
    pub fn fail(&mut self, message: String) {
        self.r.fail(format!("{}{message}", self.within));
    }

    #[inline(never)]
    pub fn has(&self, key: &str) -> bool {
        self.map.iter().any(|(k, _)| k == key)
    }

    #[inline(never)]
    pub fn get(&mut self, key: &'static str) -> Option<&'a Json> {
        if !self.asked.contains(&key) {
            self.asked.push(key);
        }
        self.r.hash.text(key);
        self.map.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Of a field that came later: a recipe without it keeps the hash it had.
    #[inline(never)]
    pub fn newer(&mut self, key: &'static str) -> Option<&'a Json> {
        if self.has(key) {
            return self.get(key);
        }
        self.asked.push(key);
        None
    }

    #[inline(never)]
    fn missing(&mut self, key: &str, like: &str) {
        let what = self.what.clone();
        self.fail(format!("{what} needs `{key}`, {like}"));
    }

    /// Any field nobody asked for.
    pub fn done(mut self) {
        let known = std::mem::take(&mut self.asked);
        for (k, _) in self.map {
            if known.contains(&k.as_str()) {
                continue;
            }
            let near = nearest(k, known.iter().copied());
            let what = self.what.clone();
            let here = OTHER_WORDS.iter().find(|(w, right)| w == k && right.iter().all(|r| known.contains(r)));
            self.fail(match (here, near) {
                (Some((_, right)), _) => format!("{what} has no `{k}`; use {}", list(right)),
                (_, Some(n)) => format!("{what} has no `{k}`; did you mean `{n}`?"),
                _ => format!("{what} has no `{k}`; it takes {}", list(&known)),
            });
        }
    }

    #[inline(never)]
    pub fn number(&mut self, key: &'static str, default: Option<f64>, is: Is) -> f64 {
        let v = match (self.get(key), default) {
            (Some(Json::Number(v)), _) if is.takes(*v) => is.settle(*v),
            (Some(other), _) => {
                self.fail(format!("`{key}` must be a number {}, but it is {}", is.say(), other.kind()));
                default.unwrap_or(1.0)
            }
            (None, Some(d)) => d,
            (None, None) => {
                self.missing(key, &format!("a number {}", is.say()));
                1.0
            }
        };
        self.r.hash.number(v);
        v
    }

    /// A number that has no default to name.
    pub fn maybe(&mut self, key: &'static str, is: Is) -> Option<f64> {
        self.get(key).is_some().then(|| self.number(key, None, is))
    }

    /// One name, or a list of them. None given is an empty list.
    pub fn names(&mut self, key: &'static str) -> Vec<String> {
        let out: Vec<String> = match self.get(key) {
            Some(Json::List(l)) if !l.is_empty() => l.iter().filter_map(|v| self.as_name(key, v)).collect(),
            Some(v) => self.as_name(key, v).into_iter().collect(),
            None => vec![],
        };
        self.r.hash.word(out.len() as u32);
        out.iter().for_each(|n| self.r.hash.text(n));
        out
    }

    #[inline(never)]
    pub fn count(&mut self, key: &'static str, default: Option<u32>, least: u32, most: u32) -> u32 {
        let v = match (self.get(key), default) {
            (Some(Json::Number(v)), _) if v.fract() == 0.0 && (least as f64..=most as f64).contains(v) => *v as u32,
            (Some(other), _) => {
                self.fail(format!("`{key}` must be a whole number from {least} to {most}, but it is {}", other.kind()));
                default.unwrap_or(least)
            }
            (None, Some(d)) => d,
            (None, None) => {
                self.missing(key, &format!("a whole number from {least} to {most}"));
                least
            }
        };
        self.r.hash.word(v);
        v
    }

    #[inline(never)]
    pub fn flag(&mut self, key: &'static str, default: bool) -> bool {
        let v = match self.get(key) {
            Some(Json::Bool(b)) => *b,
            Some(other) => {
                self.fail(format!("`{key}` must be true or false, but it is {}", other.kind()));
                default
            }
            None => default,
        };
        self.r.hash.word(v as u32);
        v
    }

    /// The number of the word it is, among `words`.
    #[inline(never)]
    pub fn choice(&mut self, key: &'static str, words: &[&'static str], default: Option<usize>) -> usize {
        self.choice_in(key, words, default, false)
    }

    /// One of `words`, or the number after the last of them for `null`.
    pub fn choice_or_null(&mut self, key: &'static str, words: &[&'static str], default: Option<usize>) -> usize {
        self.choice_in(key, words, default, true)
    }

    fn choice_in(&mut self, key: &'static str, words: &[&'static str], default: Option<usize>, nullable: bool) -> usize {
        // Once: reading a field adds it to the recipe's hash.
        let v = match (self.get(key), default) {
            (Some(Json::Null), _) if nullable => words.len(),
            (Some(Json::Text(t)), _) if words.contains(&t.as_str()) => words.iter().position(|w| w == t).unwrap(),
            (Some(other), _) => {
                let none = if nullable { ", or null for none" } else { "" };
                self.fail(format!("`{key}` must be {}{none}, but it is {}", quoted(words), other.kind()));
                0
            }
            (None, Some(d)) => d,
            (None, None) => {
                self.missing(key, &quoted(words));
                0
            }
        };
        self.r.hash.word(v as u32);
        v
    }

    #[inline(never)]
    pub fn name(&mut self, key: &'static str) -> Option<String> {
        let v = match self.get(key) {
            Some(v) => self.as_name(key, v),
            None => None,
        };
        self.r.hash.text(v.as_deref().unwrap_or(""));
        v
    }

    fn as_name(&mut self, key: &str, v: &Json) -> Option<String> {
        match v {
            Json::Text(t) if !t.is_empty() && t.len() <= 100 => Some(t.clone()),
            other => {
                self.fail(format!("`{key}` must be a name in double quotes, but it is {}", other.kind()));
                None
            }
        }
    }

    #[inline(never)]
    fn as_numbers<const N: usize>(&mut self, name: &str, v: &Json, is: Is) -> Option<[f64; N]> {
        if let Json::List(l) = v
            && l.len() == N
            && l.iter().all(|v| matches!(v, Json::Number(_)))
        {
            let out = std::array::from_fn(|i| if let Json::Number(v) = l[i] { v } else { 0.0 });
            if let Some(bad) = out.iter().find(|v| !is.takes(**v)) {
                self.fail(format!("{name} must hold numbers {}, but it has {bad}", is.say()));
                return None;
            }
            return Some(out.map(|v| is.settle(v)));
        }
        self.fail(format!("{name} must be a list of {N} numbers, but it is {}", v.kind()));
        None
    }

    #[inline(never)]
    pub fn vector<const N: usize>(&mut self, key: &'static str, default: Option<[f64; N]>, is: Is) -> [f64; N] {
        let v = match (self.get(key), default) {
            (Some(v), _) => self.as_numbers(&format!("`{key}`"), v, is).or(default).unwrap_or([1.0; N]),
            (None, Some(d)) => d,
            (None, None) => {
                self.missing(key, &format!("a list of {N} numbers"));
                [1.0; N]
            }
        };
        v.iter().for_each(|v| self.r.hash.number(*v));
        v
    }

    /// One number for all, or a list of N.
    pub fn spread<const N: usize>(&mut self, key: &'static str, default: Option<f64>, is: Is) -> [f64; N] {
        let one = matches!(self.map.iter().find(|(k, _)| k == key), Some((_, Json::Number(_))) | None);
        if one {
            let v = [self.number(key, default, is); N];
            v[1..].iter().for_each(|v| self.r.hash.number(*v));
            return v;
        }
        self.vector(key, default.map(|d| [d; N]), is)
    }

    /// One number for every direction, or a list with up to N of them, as the engine's `segments`.
    #[inline(never)]
    pub fn segments<const N: usize>(&mut self, default: [u32; N], least: [u32; N]) -> [u32; N] {
        const MOST: u32 = 1024;
        let given: Vec<Option<f64>> = match self.get("segments") {
            None => vec![],
            Some(Json::Number(v)) => vec![Some(*v); N],
            Some(Json::List(l)) if !l.is_empty() && l.len() <= N => l.iter().map(|v| if let Json::Number(v) = v { Some(*v) } else { None }).collect(),
            Some(_) => vec![None],
        };
        let mut out = default;
        for (i, v) in given.iter().enumerate() {
            match v {
                Some(v) if v.fract() == 0.0 && (least[i] as f64..=MOST as f64).contains(v) => out[i] = *v as u32,
                _ => {
                    let upto = if N > 1 { format!(", or a list of up to {N} of them") } else { String::new() };
                    self.fail(format!("`segments` must be a whole number from {} to {MOST}{upto}", least[i]));
                    break;
                }
            }
        }
        out.iter().for_each(|v| self.r.hash.word(*v));
        out
    }

    /// Around something, and along it: one number means around only, as rows along a straight side add nothing.
    pub fn segments_around(&mut self, along: u32) -> [u32; 2] {
        if self.has("segments") && !matches!(self.map.iter().find(|(k, _)| k == "segments"), Some((_, Json::Number(_)))) {
            return self.segments([32, along], [3, 1]);
        }
        let [around] = self.segments([32], [3]);
        self.r.hash.word(along);
        [around, along]
    }

    #[inline(never)]
    pub fn points<const N: usize>(&mut self, key: &'static str, least: usize) -> Vec<[f64; N]> {
        const MOST: usize = 20_000;
        let mut out = Vec::new();
        match self.get(key) {
            Some(Json::List(l)) if (least..=MOST).contains(&l.len()) => {
                for (i, v) in l.iter().enumerate() {
                    match self.as_numbers(&format!("`{key}` point {}", i + 1), v, Is::Any) {
                        Some(p) => out.push(p),
                        None => break,
                    }
                }
            }
            Some(Json::List(l)) => self.fail(format!("`{key}` needs {least} to {MOST} points, but it has {}", l.len())),
            Some(other) => self.fail(format!("`{key}` must be a list of points with {N} numbers each, but it is {}", other.kind())),
            None => self.missing(key, &format!("a list of points with {N} numbers each")),
        }
        self.r.hash.word(out.len() as u32);
        out.iter().flatten().for_each(|v| self.r.hash.number(*v));
        out
    }
}

pub fn quoted(words: &[&str]) -> String {
    list_of(words.iter().map(|w| format!("\"{w}\"")).collect(), "or")
}

pub fn list(words: &[&str]) -> String {
    list_of(words.iter().map(|w| format!("`{w}`")).collect(), "and")
}

fn list_of(mut words: Vec<String>, and: &str) -> String {
    match words.pop() {
        Some(last) if !words.is_empty() => format!("{} {and} {last}", words.join(", ")),
        last => last.unwrap_or_default(),
    }
}

/// The word a typo was probably meant to be.
pub fn nearest<'w>(word: &str, words: impl Iterator<Item = &'w str>) -> Option<&'w str> {
    let w: Vec<char> = word.to_ascii_lowercase().chars().take(40).collect();
    let far = |o: &str| {
        let o: Vec<char> = o.to_ascii_lowercase().chars().take(40).collect();
        let mut row: Vec<usize> = (0..=o.len()).collect();
        for (i, a) in w.iter().enumerate() {
            let mut diagonal = row[0];
            row[0] = i + 1;
            for (j, b) in o.iter().enumerate() {
                let next = (diagonal + (a != b) as usize).min(row[j] + 1).min(row[j + 1] + 1);
                diagonal = row[j + 1];
                row[j + 1] = next;
            }
        }
        row[o.len()]
    };
    words.map(|o| (far(o), o)).min_by_key(|f| f.0).filter(|f| f.0 <= 1 + w.len() / 4).map(|f| f.1)
}
