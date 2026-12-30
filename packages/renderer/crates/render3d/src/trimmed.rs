//! A shader's text without what a pipeline of it never runs. A browser's compiler reads, optimizes and only then drops code behind a
//! switch that is off, once for every pipeline, and that is a third of the time a scene's shaders take. What is left does the same.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Of one source, by what its switches are told and which entry points are meant.
#[derive(Default)]
pub(crate) struct Modules(RefCell<HashMap<String, wgpu::ShaderModule>>);

impl Modules {
    pub fn get(&self, told: &[(&str, bool)], entries: &[&str], make: impl FnOnce() -> wgpu::ShaderModule) -> wgpu::ShaderModule {
        self.0.borrow_mut().entry(format!("{told:?} {entries:?}")).or_insert_with(make).clone()
    }
}

/// `wgsl` with the switches in `told` constants, without the branches those close and without the functions none of `entries` reaches.
pub(crate) fn trimmed(wgsl: &str, told: &[(&str, bool)], entries: &[&str]) -> String {
    reached(&settled(wgsl, told), entries)
}

#[derive(Clone, Copy, PartialEq)]
enum Token<'a> {
    Word(&'a str),
    And,
    Or,
    Not,
    Mark(u8),
}

struct Tokens<'a> {
    src: &'a str,
    all: Vec<(Token<'a>, Range<usize>)>,
}

impl<'a> Tokens<'a> {
    fn of(src: &'a str) -> Tokens<'a> {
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

    fn is(&self, i: usize, token: Token) -> bool {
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

fn reached(wgsl: &str, entries: &[&str]) -> String {
    let tokens = Tokens::of(wgsl);
    // Each function's tokens, from its first attribute on.
    let mut functions: Vec<(&str, Range<usize>)> = Vec::new();
    let (mut i, mut begin) = (0, 0);
    while i < tokens.all.len() {
        match tokens.all[i].0 {
            Token::Word("fn") => {
                let Some((Token::Word(name), _)) = tokens.all.get(i + 1) else { return wgsl.into() };
                let close = tokens.closing(tokens.until(i, tokens.all.len(), |t| t == Token::Mark(b'{')));
                functions.push((name, begin..(close + 1).min(tokens.all.len())));
                i = close + 1;
                begin = i;
            }
            Token::Mark(b'{') => {
                i = tokens.closing(i) + 1;
                begin = i;
            }
            Token::Mark(b';') => {
                i += 1;
                begin = i;
            }
            _ => i += 1,
        }
    }
    let by_name: HashMap<&str, &Range<usize>> = functions.iter().map(|(name, range)| (*name, range)).collect();
    let mut live: HashSet<&str> = HashSet::new();
    let mut next: Vec<&str> = functions.iter().map(|f| f.0).filter(|name| entries.contains(name)).collect();
    while let Some(name) = next.pop() {
        if live.insert(name) {
            next.extend(tokens.all[by_name[name].clone()].iter().filter_map(|t| match t.0 {
                Token::Word(w) if by_name.contains_key(w) && !live.contains(w) => Some(w),
                _ => None,
            }));
        }
    }
    let mut out = String::with_capacity(wgsl.len());
    let mut from = 0;
    for (_, range) in functions.iter().filter(|f| !live.contains(f.0)) {
        out.push_str(&wgsl[from..tokens.all[range.start].1.start]);
        from = tokens.all[range.end - 1].1.end;
    }
    out.push_str(&wgsl[from..]);
    out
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
        let left = reached(wgsl, &["fs"]);
        assert!(["const N", "fn a()", "@must_use", "fn b()", "struct S", "@fragment"].iter().all(|part| left.contains(part)), "{left}");
        assert!(!left.contains("fn other") && !left.contains("workgroup_size") && !left.contains("c() { }"), "{left}");
    }

    #[test]
    fn the_mesh_shader_loses_what_a_plain_material_has_not() {
        let mesh = crate::hooks::MESH_WGSL;
        let switches: Vec<(&str, bool)> = mesh.lines().filter_map(|l| Some((l.strip_prefix("override ")?.split(':').next()?, false))).collect();
        let plain = trimmed(mesh, &switches, &["vs_main", "fs_marked"]);
        assert!(plain.contains("fn shade_fragment(") && !plain.contains("fn paint_stack(") && !plain.contains("fn find_shadows("));
        assert!(!plain.contains("override "));
    }
}
