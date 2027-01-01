//! A shader's text without what a pipeline of it never runs. A browser's compiler reads, optimizes and only then drops code behind a
//! switch that is off, once for every pipeline, and that is a third of the time a scene's shaders take. What is left does the same.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

use crate::recipe::Module;

/// Of one source, by what its switches are told and which entry points are meant.
#[derive(Default)]
pub(crate) struct Modules(RefCell<HashMap<String, Arc<Module>>>);

impl Modules {
    pub fn get(&self, told: &[(&str, bool)], entries: &[&str], make: impl FnOnce() -> Arc<Module>) -> Arc<Module> {
        self.0.borrow_mut().entry(format!("{told:?} {entries:?}")).or_insert_with(make).clone()
    }
}

/// `wgsl` with the switches in `told` constants, without the branches those close, without what none of `entries` reaches or runs
/// and without what those pass on that none reads. `entries` may name what another module's fragments read, too.
pub(crate) fn trimmed(wgsl: &str, told: &[(&str, bool)], entries: &[&str]) -> String {
    let left = reached(&settled(wgsl, told), entries, usize::MAX);
    let own = told.iter().any(|t| t.0.starts_with("ms_"));
    let name = if own { "ms_VsOut" } else { "VsOut" };
    // What worked it out may be for nothing now.
    let left = carried(&left, name, entries).map_or(left, |less| reached(&less, entries, usize::MAX));
    if own { located(&left, name) } else { left }
}

/// [`trimmed`] of `source`, for whoever makes the module of it: the whole where no `entries` are named.
pub(crate) fn trimmed_later(told: &[(&str, bool)], entries: &[&str], source: impl FnOnce() -> String + Send + 'static) -> impl FnOnce() -> String + Send + 'static {
    let told: Vec<(String, bool)> = told.iter().map(|(name, on)| (name.to_string(), *on)).collect();
    let entries: Vec<String> = entries.iter().map(|e| e.to_string()).collect();
    move || {
        let told: Vec<(&str, bool)> = told.iter().map(|(name, on)| (name.as_str(), *on)).collect();
        let entries: Vec<&str> = entries.iter().map(String::as_str).collect();
        if entries.is_empty() { source() } else { trimmed(&source(), &told, &entries) }
    }
}

/// `wgsl` with those members of `struct name` past the sixteen places a GPU is sure to have moved to ones that are free. An author's
/// hooks hand on more than there is room for beside all that a material may; no one shader reads it all.
fn located(wgsl: &str, name: &str) -> String {
    let tokens = Tokens::of(wgsl);
    let Some((_, range)) = tokens.declared().into_iter().find(|d| d.0 == name) else { return wgsl.into() };
    let at = range.filter(|&i| i > 2 && tokens.is(i - 1, Token::Mark(b'(')) && tokens.is(i - 2, Token::Word("location")));
    let mut places: Vec<(Range<usize>, u32)> = at.filter_map(|i| Some((tokens.all[i].1.clone(), wgsl[tokens.all[i].1.clone()].parse().ok()?))).collect();
    let mut free = (0..PLACES).filter(|p| places.iter().all(|(_, taken)| taken != p)).collect::<Vec<_>>().into_iter();
    let mut out = String::with_capacity(wgsl.len());
    let mut last = 0;
    for (at, place) in places.iter_mut().filter(|p| p.1 >= PLACES) {
        *place = free.next().unwrap_or(*place);
        out.push_str(&wgsl[last..at.start]);
        out.push_str(&place.to_string());
        last = at.end;
    }
    out.push_str(&wgsl[last..]);
    out
}

const PLACES: u32 = 16;

/// `wgsl` for a compiler to say what is wrong with its author's part, all from `mark` on: that part as it is, after what `entries` take
/// to run it, what it calls or names anew, and all else it is given that isn't a function. Its switches are all off.
pub fn checkable(wgsl: &str, mark: &str, entries: &[&str]) -> String {
    let Some(own) = wgsl.find(mark) else { return wgsl.into() };
    let mut left = switched_off(&wgsl[..own]);
    let own_from = left.len();
    left.push_str(&wgsl[own..]);
    let tokens = Tokens::of(&left);
    let given = |name: &str, range: &Range<usize>| !name.starts_with("ms_") && !tokens.all[range.clone()].iter().any(|t| t.0 == Token::Word("fn"));
    let mut all: Vec<&str> = entries.to_vec();
    all.extend(tokens.declared().into_iter().filter(|(name, range)| tokens.all[range.start].1.start >= own_from || given(name, range)).map(|d| d.0));
    let mut out = reached_in(&tokens, &all, own_from);
    out.push('\n');
    out.push_str(&wgsl[own..]);
    out
}

/// `wgsl` with all its switches off, and without what they close.
pub fn switched_off(wgsl: &str) -> String {
    let told: Vec<(&str, bool)> = wgsl.lines().filter_map(|l| Some((l.strip_prefix("override ")?.split_once(": bool;")?.0, false))).collect();
    if told.is_empty() { wgsl.into() } else { settled(wgsl, &told) }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Token<'a> {
    Word(&'a str),
    And,
    Or,
    Not,
    Mark(u8),
}

pub(crate) struct Tokens<'a> {
    src: &'a str,
    pub all: Vec<(Token<'a>, Range<usize>)>,
}

impl<'a> Tokens<'a> {
    pub fn of(src: &'a str) -> Tokens<'a> {
        let b = src.as_bytes();
        let at = |i: usize| b.get(i).copied().unwrap_or(0);
        let mut all = Vec::with_capacity(b.len() / 4);
        let mut i = 0;
        while i < b.len() {
            let from = i;
            let token = match b[i] {
                c if c.is_ascii_whitespace() => {
                    i += 1;
                    continue;
                }
                b'/' if at(i + 1) == b'/' => {
                    i = src[i..].find('\n').map_or(b.len(), |n| i + n);
                    continue;
                }
                // They nest.
                b'/' if at(i + 1) == b'*' => {
                    let mut depth = 0;
                    while i < b.len() {
                        match (b[i], at(i + 1)) {
                            (b'/', b'*') => (depth, i) = (depth + 1, i + 2),
                            (b'*', b'/') => (depth, i) = (depth - 1, i + 2),
                            _ => i += 1,
                        }
                        if depth == 0 {
                            break;
                        }
                    }
                    continue;
                }
                c if c.is_ascii_alphanumeric() || c == b'_' || c >= 0x80 => {
                    while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] >= 0x80) {
                        i += 1;
                    }
                    Token::Word(&src[from..i])
                }
                c => {
                    let two = at(i + 1);
                    i += match (c, two) {
                        (b'&', b'&') | (b'|', b'|') | (b'!' | b'=' | b'<' | b'>', b'=') => 2,
                        _ => 1,
                    };
                    match (c, two) {
                        (b'&', b'&') => Token::And,
                        (b'|', b'|') => Token::Or,
                        (b'!', two) if two != b'=' => Token::Not,
                        _ => Token::Mark(c),
                    }
                }
            };
            all.push((token, from..i));
        }
        Tokens { src, all }
    }

    pub fn is(&self, i: usize, token: Token) -> bool {
        self.all.get(i).is_some_and(|t| t.0 == token)
    }

    /// The bracket that closes the one at `open`, or the end.
    fn closing(&self, open: usize) -> usize {
        let Some((Token::Mark(left), _)) = self.all.get(open) else { return self.all.len() };
        let right = if *left == b'(' { b')' } else { b'}' };
        let mut depth = 0;
        for i in open..self.all.len() {
            if self.is(i, Token::Mark(*left)) {
                depth += 1;
            } else if self.is(i, Token::Mark(right)) {
                depth -= 1;
                if depth == 0 {
                    return i;
                }
            }
        }
        self.all.len()
    }

    /// Name and tokens of each declaration, from its first attribute on.
    pub fn declared(&self) -> Vec<(&'a str, Range<usize>)> {
        let mut out = Vec::new();
        let mut begin = 0;
        while begin < self.all.len() {
            let of = self.until(begin, self.all.len(), |t| matches!(t, Token::Word("fn" | "struct" | "const" | "var" | "alias" | "override") | Token::Mark(b';')));
            let block = matches!(self.all.get(of), Some((Token::Word("fn" | "struct"), _)));
            let mut end = if block { self.closing(self.until(of, self.all.len(), |t| t == Token::Mark(b'{'))) } else { self.until(of, self.all.len(), |t| t == Token::Mark(b';')) };
            if block && self.is(end + 1, Token::Mark(b';')) {
                end += 1;
            }
            let end = (end + 1).min(self.all.len());
            // `var<storage, read> name`
            let name = if self.is(of + 1, Token::Mark(b'<')) { self.until(of, end, |t| t == Token::Mark(b'>')) + 1 } else { of + 1 };
            if let (false, Some((Token::Word(name), _))) = (self.is(of, Token::Mark(b';')), self.all.get(name)) {
                out.push((*name, begin..end));
            }
            begin = end;
        }
        out
    }

    /// The text up to `end` without the tokens in `gone`, and without comments.
    fn without(&self, mut gone: Vec<Range<usize>>, end: usize) -> String {
        gone.sort_by_key(|r| r.start);
        let mut gone = gone.into_iter().peekable();
        let mut out = String::with_capacity(self.src.len());
        let (mut i, mut last) = (0, 0);
        while i < self.all.len() {
            if let Some(range) = gone.next_if(|r| r.start <= i) {
                i = range.end.max(i);
                continue;
            }
            let at = &self.all[i].1;
            if at.start >= end {
                break;
            }
            if at.start > last && last > 0 {
                out.push(if self.src[last..at.start].contains('\n') { '\n' } else { ' ' });
            }
            out.push_str(&self.src[at.clone()]);
            last = at.end;
            i += 1;
        }
        out
    }

    /// The first token at or after `i` that `ends` says ends it, outside any bracket.
    fn until(&self, mut i: usize, end: usize, ends: impl Fn(Token) -> bool) -> usize {
        let mut depth = 0;
        while i < end {
            let t = self.all[i].0;
            if depth == 0 && ends(t) {
                return i;
            }
            match t {
                Token::Mark(b'(' | b'[') => depth += 1,
                Token::Mark(b')' | b']') => depth -= 1,
                _ => {}
            }
            i += 1;
        }
        end
    }

    /// What the condition `range` always is, if the switches say so.
    fn known(&self, range: Range<usize>, told: &[(&str, bool)]) -> Option<bool> {
        for (op, decides) in [(Token::Or, true), (Token::And, false)] {
            if self.until(range.start, range.end, |t| t == op) == range.end {
                continue;
            }
            let (mut from, mut all) = (range.start, Some(!decides));
            loop {
                let end = self.until(from, range.end, |t| t == op);
                match self.known(from..end, told) {
                    // One before it that calls something may do more than answer.
                    Some(v) if v == decides => return (!self.calls(range.start..from)).then_some(decides),
                    None => all = None,
                    _ => {}
                }
                if end == range.end {
                    return all;
                }
                from = end + 1;
            }
        }
        match self.all.get(range.start)?.0 {
            Token::Not => self.known(range.start + 1..range.end, told).map(|v| !v),
            Token::Mark(b'(') if self.closing(range.start) + 1 == range.end => self.known(range.start + 1..range.end - 1, told),
            Token::Word(name) if range.len() == 1 => match name {
                "true" => Some(true),
                "false" => Some(false),
                _ => told.iter().find(|t| t.0 == name).map(|t| t.1),
            },
            _ => None,
        }
    }

    fn calls(&self, range: Range<usize>) -> bool {
        range.clone().any(|i| matches!(self.all[i].0, Token::Word(_)) && i + 1 < range.end && self.is(i + 1, Token::Mark(b'(')))
    }

    /// Whether the block from `open` to `close` ends by returning.
    fn returns(&self, open: usize, close: usize) -> bool {
        let last = (open + 1..close.saturating_sub(1)).rev().find(|&i| matches!(self.all[i].0, Token::Mark(b';' | b'{' | b'}'))).unwrap_or(open);
        self.is(close - 1, Token::Mark(b';')) && self.is(last + 1, Token::Word("return"))
    }

    /// Writes the tokens in `range`, and all between them, with each `if` that `told` settles as the branch it takes.
    fn write(&self, range: Range<usize>, told: &[(&str, bool)], out: &mut String) {
        if range.is_empty() {
            return;
        }
        let start = |i: usize| self.all.get(i).map_or(self.src.len(), |t| t.1.start);
        let end = start(range.end);
        let (mut i, mut from) = (range.start, start(range.start));
        while i < range.end {
            let Token::Word(word) = self.all[i].0 else {
                i += 1;
                continue;
            };
            if word == "override" {
                if let Some((name, on)) = told.iter().find(|t| self.is(i + 1, Token::Word(t.0))) {
                    let close = self.until(i, range.end, |t| t == Token::Mark(b';'));
                    out.push_str(&self.src[from..start(i)]);
                    out.push_str(&format!("const {name}: bool = {on}"));
                    (i, from) = (close, start(close));
                    continue;
                }
            }
            if word != "if" {
                i += 1;
                continue;
            }
            let open = self.until(i + 1, range.end, |t| t == Token::Mark(b'{'));
            let Some(taken) = self.known(i + 1..open, told) else {
                i = open;
                continue;
            };
            let after_else = i > 0 && self.is(i - 1, Token::Word("else"));
            let close = self.closing(open);
            out.push_str(&self.src[from..start(i)]);
            i = close + 1;
            if !taken {
                if !self.is(i, Token::Word("else")) {
                    out.push_str("{}");
                } else {
                    i += 1;
                }
                from = start(i);
                continue;
            }
            self.write(open..close + 1, told, out);
            while self.is(i, Token::Word("else")) {
                i = self.closing(self.until(i, range.end, |t| t == Token::Mark(b'{'))) + 1;
            }
            // Nothing after it is reached.
            if !after_else && self.returns(open, close) {
                let mut depth = 0;
                while i < range.end && !(depth == 0 && self.is(i, Token::Mark(b'}'))) {
                    depth += self.is(i, Token::Mark(b'{')) as i32 - self.is(i, Token::Mark(b'}')) as i32;
                    i += 1;
                }
            }
            from = start(i);
        }
        out.push_str(&self.src[from.min(end)..end]);
    }
}

fn settled(wgsl: &str, told: &[(&str, bool)]) -> String {
    let tokens = Tokens::of(wgsl);
    let mut out = String::with_capacity(wgsl.len());
    tokens.write(0..tokens.all.len(), told, &mut out);
    out
}

/// `wgsl` up to `end`, without what none of `entries` reaches.
fn reached(wgsl: &str, entries: &[&str], end: usize) -> String {
    reached_in(&Tokens::of(wgsl), entries, end)
}

fn reached_in(tokens: &Tokens, entries: &[&str], end: usize) -> String {
    let named = tokens.declared();
    let by_name: HashMap<&str, &Range<usize>> = named.iter().map(|(name, range)| (*name, range)).collect();
    let mut live: HashSet<&str> = HashSet::new();
    let mut next: Vec<&str> = named.iter().map(|f| f.0).filter(|name| entries.contains(name)).collect();
    while let Some(name) = next.pop() {
        if live.insert(name) {
            next.extend(tokens.all[by_name[name].clone()].iter().filter_map(|t| match t.0 {
                Token::Word(w) if by_name.contains_key(w) && !live.contains(w) => Some(w),
                _ => None,
            }));
        }
    }
    let gone = named.into_iter().filter(|(name, _)| !live.contains(name)).map(|n| n.1).collect();
    tokens.without(gone, end)
}

/// `wgsl` without the members of `struct name`, what its vertices hand its fragments, that nothing reads, and without the statements
/// that fill them; none where all are read. A function that returns one calls it `out`.
fn carried(wgsl: &str, name: &str, kept: &[&str]) -> Option<String> {
    let tokens = Tokens::of(wgsl);
    let all = &tokens.all;
    let open = (2..all.len()).find(|&i| tokens.is(i, Token::Mark(b'{')) && tokens.is(i - 1, Token::Word(name)) && tokens.is(i - 2, Token::Word("struct")))?;
    let close = tokens.closing(open);
    let mut members: Vec<(&str, Range<usize>)> = Vec::new();
    let mut live: HashSet<&str> = kept.iter().copied().collect();
    let mut i = open + 1;
    while i < close {
        let colon = tokens.until(i, close, |t| t == Token::Mark(b':'));
        // A type's own commas are between `<` and `>`.
        let mut end = colon;
        let mut depth = 0;
        while end < close && !(depth == 0 && tokens.is(end, Token::Mark(b','))) {
            depth += tokens.is(end, Token::Mark(b'<')) as i32 - tokens.is(end, Token::Mark(b'>')) as i32;
            end += 1;
        }
        let Token::Word(member) = all[colon - 1].0 else { return None };
        if tokens.is(i + 1, Token::Word("builtin")) {
            live.insert(member);
        }
        end = (end + 1).min(close);
        members.push((member, i..end));
        i = end;
    }
    // Where one is read, and by what it is worked out: (member, the statement that fills one, and which).
    let mut reads: Vec<(&str, Option<&str>)> = Vec::new();
    let mut fills: Vec<(&str, Range<usize>)> = Vec::new();
    for (_, range) in tokens.declared().into_iter().filter(|(_, range)| all[range.clone()].iter().any(|t| t.0 == Token::Word("fn"))) {
        let body = tokens.until(range.start, range.end, |t| t == Token::Mark(b'{'));
        let mut holds: Vec<&str> = Vec::new();
        for i in range.start + 2..body {
            if tokens.is(i, Token::Word(name)) {
                match (all[i - 1].0, all[i - 2].0) {
                    (Token::Mark(b':'), Token::Word(of)) => holds.push(of),
                    (Token::Mark(b'>'), _) => holds.push("out"),
                    _ => return None,
                }
            }
        }
        let mut filling: Option<(&str, usize)> = None;
        for i in body..range.end {
            if filling.is_some_and(|(_, end)| i > end) {
                filling = None;
            }
            let (Token::Word(of), Some((Token::Word(member), _))) = (all[i].0, all.get(i + 2)) else { continue };
            if !holds.contains(&of) || !tokens.is(i + 1, Token::Mark(b'.')) || tokens.is(i - 1, Token::Mark(b'.')) {
                continue;
            }
            if of == "out" && matches!(all[i - 1].0, Token::Mark(b';' | b'{' | b'}')) {
                let end = tokens.until(i, range.end, |t| t == Token::Mark(b';'));
                fills.push((member, i..end + 1));
                filling = Some((member, end));
            } else {
                reads.push((member, filling.map(|f| f.0)));
            }
        }
    }
    loop {
        let more: Vec<&str> = reads.iter().filter(|(member, by)| !live.contains(member) && by.is_none_or(|by| live.contains(by))).map(|r| r.0).collect();
        if more.is_empty() {
            break;
        }
        live.extend(more);
    }
    let gone: Vec<Range<usize>> = members.into_iter().chain(fills).filter(|(member, _)| !live.contains(member)).map(|m| m.1).collect();
    if gone.is_empty() {
        return None;
    }
    Some(tokens.without(gone, usize::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bare(wgsl: &str) -> String {
        wgsl.split_whitespace().collect()
    }

    fn with(body: &str) -> String {
        bare(&settled(body, &[("ON", true), ("OFF", false)]))
    }

    #[test]
    fn a_branch_a_switch_closes_goes() {
        assert_eq!(with("a(); if (OFF && x > 1.0) { b(); } c();"), bare("a(); {} c();"));
        assert_eq!(with("if (OFF) { a(); } else { b(); }"), bare("{ b(); }"));
        assert_eq!(with("if (OFF) { a(); } else if (x) { b(); } else { c(); }"), bare("if (x) { b(); } else { c(); }"));
        assert_eq!(with("if (x) { a(); } else if (OFF) { b(); }"), bare("if (x) { a(); } else {}"));
        assert_eq!(with("if (ON || x) { a(); } else if (y) { b(); } else { c(); } d();"), bare("{ a(); } d();"));
        assert_eq!(with("if (!OFF && (ON)) { if (OFF) { a(); } b(); }"), bare("{ {} b(); }"));
    }

    #[test]
    fn what_only_the_gpu_knows_stays() {
        for kept in ["if (ON && x > 1.0) { a(); }", "if (OFF || x) { a(); }", "if (OFFSET) { a(); }", "if (OFF == x) { a(); }", "if (f(x) && OFF) { a(); }"] {
            assert_eq!(with(kept), bare(kept));
        }
    }

    #[test]
    fn nothing_after_a_return_that_is_taken_stays() {
        assert_eq!(with("fn f() -> i32 { if (true) { let a = 1; return a; } if (y) { b(); } return 2; } fn g() {}"), bare("fn f() -> i32 { { let a = 1; return a; } } fn g() {}"));
        assert_eq!(with("if (x) { a(); } else if (ON) { return; } b();"), bare("if (x) { a(); } else { return; } b();"));
        assert_eq!(with("if (ON) { if (x) { return; } } b();"), bare("{ if (x) { return; } } b();"));
    }

    #[test]
    fn switches_become_constants() {
        assert_eq!(with("override OFF: bool; override ON: bool = false; override size: f32 = 2.0;"), bare("const OFF: bool = false; const ON: bool = true; override size: f32 = 2.0;"));
    }

    #[test]
    fn only_what_an_entry_point_reaches_stays() {
        let wgsl = "const N = 2; /* fn no() { /* } */ } */ @must_use fn a() -> i32 { return b(); }\nfn b() -> i32 { return N; } // fn c() {\nfn c() { }\nstruct S { @location(0) p: vec2<f32> };\n@fragment\nfn fs(in: S) { _ = a(); }\n@compute @workgroup_size(1, 1) fn other() { c(); }";
        let left = reached(wgsl, &["fs"], usize::MAX);
        assert!(["const N", "fn a()", "@must_use", "fn b()", "struct S", "@fragment"].iter().all(|part| left.contains(part)), "{left}");
        assert!(!left.contains("fn other") && !left.contains("workgroup_size") && !left.contains("c() { }"), "{left}");
    }

    #[test]
    fn an_authors_part_is_checked_as_it_is() {
        let wgsl = "override ms_ON: bool;\nfn ms_a() -> i32 { if (ms_ON) { ms_b(); } return own(); }\nfn ms_b() {}\nfn noise() -> i32 { return 1; }\nfn ms_unused() {}\n// own\n// mine\nfn own() -> i32 { return noise(); }\nfn mine() {}\n";
        let left = checkable(wgsl, "// own\n", &["ms_a"]);
        assert!(left.ends_with("// own\n// mine\nfn own() -> i32 { return noise(); }\nfn mine() {}\n"), "{left}");
        assert!(left.contains("fn ms_a(") && left.contains("fn noise(") && !left.contains("ms_b") && !left.contains("ms_unused") && left.matches("fn own(").count() == 1, "{left}");
    }

    #[test]
    fn what_is_past_a_gpus_places_takes_free_ones() {
        let wgsl = "struct Out { @builtin(position) p: vec4<f32>, @location(0) a: f32, @location(17) @interpolate(flat) b: u32, @location(2) c: f32, @location(16) d: f32 };\nstruct Other { @location(20) e: f32 };";
        assert_eq!(located(wgsl, "Out"), wgsl.replace("location(17)", "location(1)").replace("location(16)", "location(3)"));
    }

    #[test]
    fn what_no_fragment_reads_is_not_handed_on() {
        let wgsl = "struct VsOut { @builtin(position) @invariant clip: vec4<f32>, @location(0) @interpolate(flat, either) a: vec2<f32>, @location(1) b: f32, @location(2) c: f32, @location(3) d: f32 };
fn far() -> f32 { return 1.0; }
@vertex fn vs() -> VsOut { var out: VsOut; out.clip = vec4(0.0); out.a = vec2(1.0); out.b = far(); if (x) { out.c.x = out.b; } out.d = out.a.x; return out; }
fn other(in: Else) -> f32 { return in.b; }
@fragment fn fs(in: VsOut) -> f32 { return in.d + other(e); }";
        let left = bare(&trimmed(wgsl, &[], &["vs", "fs"]));
        assert_eq!(
            left,
            bare("struct VsOut { @builtin(position) @invariant clip: vec4<f32>, @location(0) @interpolate(flat, either) a: vec2<f32>, @location(3) d: f32 };
@vertex fn vs() -> VsOut { var out: VsOut; out.clip = vec4(0.0); out.a = vec2(1.0); if (x) { } out.d = out.a.x; return out; }
fn other(in: Else) -> f32 { return in.b; }
@fragment fn fs(in: VsOut) -> f32 { return in.d + other(e); }")
        );
        // A depth alone, and one whose fragments are another module's.
        assert!(!trimmed(wgsl, &[], &["vs"]).contains("@location"));
        assert!(trimmed(wgsl, &[], &["vs", "b"]).contains("out.b = far()"));
    }

    #[test]
    fn the_mesh_shader_loses_what_a_plain_material_has_not() {
        let mesh = crate::hooks::MESH_WGSL;
        let switches: Vec<(&str, bool)> = mesh.lines().filter_map(|l| Some((l.strip_prefix("override ")?.split(':').next()?, false))).collect();
        let plain = trimmed(mesh, &switches, &["vs_main", "fs_marked"]);
        assert!(plain.contains("fn shade_fragment(") && !plain.contains("fn paint_stack(") && !plain.contains("fn find_shadows("));
        assert!(!plain.contains("override ") && !plain.contains("fn displaced("));
        assert!(plain.contains(" world_pos:") && !plain.contains(" still_normal:") && !plain.contains("out.tangent"));
    }

    #[test]
    fn the_mesh_shader_is_one_with_any_of_its_switches() {
        let mesh = crate::hooks::MESH_WGSL;
        let names: Vec<&str> = mesh.lines().filter_map(|l| l.strip_prefix("override ")?.split(':').next()).collect();
        let valid = |told: &[(&str, bool)], entries: &[&str]| {
            let left = trimmed(mesh, told, entries);
            let module = wgpu::naga::front::wgsl::parse_str(&left).unwrap_or_else(|e| panic!("{entries:?} {told:?}: {}", e.emit_to_string(&left)));
            let mut validator = wgpu::naga::valid::Validator::new(wgpu::naga::valid::ValidationFlags::all(), wgpu::naga::valid::Capabilities::all());
            validator.validate(&module).unwrap_or_else(|e| panic!("{entries:?} {told:?}: {}", e.emit_to_string(&left)));
        };
        for on in names.iter().copied().chain(["", "all"]) {
            let told: Vec<(&str, bool)> = names.iter().map(|n| (*n, *n == on || on == "all")).collect();
            valid(&told, &["vs_main", "fs_marked"]);
        }
        let all: Vec<(&str, bool)> = names.iter().map(|n| (*n, true)).collect();
        for entries in [&["vs_main"][..], &["vs_main", "world_pos"], &["vs_background", "fs_main"], &["vs_main", "fs_prepass"], &["vs_main", "fs_wide"], &["vs_main", "fs_wide_lit"], &["vs_main", "fs_through"], &["vs_dressed_shadow", "fs_cut_shadow"], &["vs_hit", "fs_hit"], &["vs_hit", "fs_hit_matt"], &["vs_dressed_shadow"]] {
            valid(&all, entries);
        }
    }
}
