//! Programs made of several scripts. Each script compiles alone, as one whole program; where a material draws with more than one, the
//! first's module takes in what is each other's own, renamed so that none meets another's names, with its bindings after theirs.

use crate::programs::{BOUNCES, Binding, MASKS, ProgramSource, RELIGHTS, RESPONDS, SHADES, SHINES};
use crate::trimmed::{Token, Tokens};

/// Where a script's module goes over from what is the same in every one of its kind to what is its own.
pub const OWN: &str = "// ── its own ──\n";

/// A step of the mesh module an author's script answers for (`shaders/mesh/author.wgsl`), which has it as `ms_own_<name>`.
struct Step {
    /// The scripts that do.
    of: u32,
    name: &'static str,
    /// What the step is given, and what of it is handed on.
    given: &'static str,
    on: &'static str,
    /// Where many scripts may answer: which of them is asked, from 1 on, and what it is without one.
    which: Option<(&'static str, &'static str)>,
}

const STEPS: [Step; 7] = [
    Step {
        of: RESPONDS | BOUNCES | RELIGHTS,
        name: "here",
        given: "(in: ms_VsOut, face: vec3f, n: vec3f, diffuse: vec4f, roughness: f32, metalness: f32, emission: vec3f, front: bool)",
        on: "(in, face, n, diffuse, roughness, metalness, emission, front)",
        which: None,
    },
    Step { of: RESPONDS, name: "respond", given: "(light: ms_Incident, seen: f32) -> vec3f", on: "(light, seen)", which: None },
    Step { of: BOUNCES, name: "bounce", given: "(light: vec3f) -> vec3f", on: "(light)", which: None },
    Step { of: RELIGHTS, name: "lighting", given: "(around: vec3f) -> vec3f", on: "(around)", which: None },
    Step { of: SHINES, name: "light", given: "(light: ms_LightU, p: vec3f, ours: ms_Incident) -> ms_Incident", on: "(light, p, ours)", which: Some(("light.info.z", "ours")) },
    Step { of: SHADES, name: "shadow", given: "(light: ms_LightU, p: vec3f, frag: vec2f, seen: f32) -> vec3f", on: "(light, p, frag, seen)", which: Some(("light.info.w", "vec3f(seen)")) },
    Step { of: MASKS, name: "mask", given: "(kinds: vec4f, in: ms_VsOut, n: vec3f, front: bool, by: ms_Shift) -> f32", on: "(kinds, in, n, front, by)", which: Some(("kinds.z", "0.0")) },
];
/// Those of one kind that are counted together.
const COUNTED: [u32; 2] = [SHINES | SHADES, MASKS];

/// The mesh module's switches for what scripts of these `uses` answer for.
pub(crate) fn told(uses: u32) -> [(&'static str, bool); 5] {
    [("RESPONDS", RESPONDS | RELIGHTS), ("BOUNCES", BOUNCES | RELIGHTS), ("RELIT", RELIGHTS), ("SHINES", SHINES), ("SHADES", SHADES)].map(|(name, of)| (name, uses & of != 0))
}

/// `base` with the steps `scripts` answer for (what each uses, and what its names begin with) handed to them.
pub fn handed(base: &str, scripts: &[(u32, &str)]) -> String {
    let theirs = |of: u32| scripts.iter().find(move |s| s.0 & of != 0);
    let tokens = Tokens::of(base);
    let names: Vec<String> = STEPS.iter().filter(|s| theirs(s.of).is_some()).map(|s| format!("ms_author_{}", s.name)).collect();
    // A step stands on lines of its own.
    let mut out = String::with_capacity(base.len());
    let mut from = 0;
    for (name, range) in tokens.declared() {
        if names.iter().any(|n| n == name) {
            out.push_str(&base[from..tokens.all[range.start].1.start]);
            from = tokens.all[range.end - 1].1.end;
        }
    }
    out.push_str(&base[from..]);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    for Step { of, name, given, on, which } in STEPS {
        let Some((_, prefix)) = theirs(of) else { continue };
        let Some((which, without)) = which else {
            let back = if given.contains("->") { "return " } else { "" };
            out.push_str(&format!("fn ms_author_{name}{given} {{ {back}{prefix}ms_own_{name}{on}; }}\n"));
            continue;
        };
        let counted = COUNTED.into_iter().find(|c| c & of != 0).unwrap_or(of);
        out.push_str(&format!("fn ms_author_{name}{given} {{\n    let which = u32({which});\n"));
        for (i, (uses, prefix)) in scripts.iter().filter(|s| s.0 & counted != 0).enumerate() {
            if uses & of != 0 {
                out.push_str(&format!("    if (which == {}u) {{ return {prefix}ms_own_{name}{on}; }}\n", i + 1));
            }
        }
        out.push_str(&format!("    return {without};\n}}\n"));
    }
    out
}

/// What a script that isn't its program's first binds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Part {
    /// Its `Params`, and their size.
    pub params: u32,
    pub size: u64,
    /// As they are in the program, by the place of its own inputs.
    pub bindings: Vec<Binding>,
}

/// `first` with `rest` in it.
pub fn joined(first: &ProgramSource, rest: &[&ProgramSource]) -> (ProgramSource, Vec<Part>) {
    let prefixes: Vec<String> = (1..=rest.len()).map(|k| format!("ms_{k}_")).collect();
    let scripts: Vec<(u32, &str)> = std::iter::once((first.uses, "")).chain(rest.iter().zip(&prefixes).map(|(r, p)| (r.uses, p.as_str()))).collect();
    let mut wgsl = handed(&first.wgsl, &scripts);
    let mut next = first.bindings.iter().map(|b| b.binding + 1).fold(2, u32::max);
    let mut bind = || {
        let at = next;
        next += if next == 29 { 3 } else { 1 };
        at
    };
    let mut parts = Vec::new();
    let mut heads = String::new();
    for (source, prefix) in rest.iter().zip(&prefixes) {
        let numbers: Vec<(u32, u32)> = std::iter::once(0).chain(source.bindings.iter().map(|b| b.binding)).map(|b| (b, bind())).collect();
        let at = source.wgsl.find(OWN).map_or(source.wgsl.len(), |at| at + OWN.len());
        wgsl.push_str(&renamed(&source.wgsl[at..], prefix, &numbers));
        for line in source.wgsl.lines().take_while(|l| directs(l)) {
            if !first.wgsl.lines().chain(heads.lines()).take_while(|l| directs(l)).any(|l| l == line) {
                heads.push_str(line);
                heads.push('\n');
            }
        }
        let bindings = source.bindings.iter().zip(&numbers[1..]).map(|(b, (_, at))| Binding { binding: *at, ..b.clone() }).collect();
        parts.push(Part { params: numbers[0].1, size: source.given(), bindings });
    }
    let uses = scripts.iter().fold(0, |all, s| all | s.0);
    (ProgramSource { wgsl: heads + &wgsl, uses, ..first.clone() }, parts)
}

fn directs(line: &str) -> bool {
    ["enable ", "requires ", "diagnostic("].iter().any(|d| line.starts_with(d))
}

/// `own` with `prefix` before each name it declares, and its bindings by their new `numbers`.
fn renamed(own: &str, prefix: &str, numbers: &[(u32, u32)]) -> String {
    let tokens = Tokens::of(own);
    let declared = tokens.declared();
    let names: std::collections::HashSet<&str> = declared.iter().map(|d| d.0).collect();
    let mut structs = vec![false; tokens.all.len()];
    for (_, range) in declared.iter().filter(|(_, r)| tokens.all[r.clone()].iter().any(|t| t.0 == Token::Word("struct"))) {
        structs[range.clone()].fill(true);
    }
    let mut out = String::with_capacity(own.len() + names.len() * 32);
    let mut last = 0;
    for (i, (token, at)) in tokens.all.iter().enumerate() {
        let Token::Word(word) = token else { continue };
        let before = |back: usize, t: Token| i >= back && tokens.is(i - back, t);
        // A member goes by its struct, whoever else has its name.
        let member = before(1, Token::Mark(b'.')) || structs[i] && tokens.is(i + 1, Token::Mark(b':'));
        let new = if names.contains(word) && !member && !before(1, Token::Mark(b'@')) {
            format!("{prefix}{word}")
        } else if before(1, Token::Mark(b'(')) && before(2, Token::Word("binding")) && before(3, Token::Mark(b'@')) {
            let to = word.parse().ok().and_then(|n: u32| numbers.iter().find(|(from, _)| *from == n)).map(|(_, to)| to.to_string());
            to.unwrap_or_else(|| word.to_string())
        } else {
            continue;
        };
        out.push_str(&own[last..at.start]);
        out.push_str(&new);
        last = at.end;
    }
    out.push_str(&own[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::programs::BindingKind;

    #[test]
    fn names_change_and_members_stay() {
        let own = "@group(3) @binding(0) var<uniform> u: Params;\nstruct Params { tint: vec3f, noise: f32 }\nfn noise(p: vec3f) -> f32 { return p.x; }\nfn tint() -> vec3f { return u.tint * noise(u.tint) * u.noise; }\n";
        assert_eq!(
            renamed(own, "ms_1_", &[(0, 5)]),
            "@group(3) @binding(5) var<uniform> ms_1_u: ms_1_Params;\nstruct ms_1_Params { tint: vec3f, noise: f32 }\nfn ms_1_noise(p: vec3f) -> f32 { return p.x; }\nfn ms_1_tint() -> vec3f { return ms_1_u.tint * ms_1_noise(ms_1_u.tint) * ms_1_u.noise; }\n"
        );
    }

    #[test]
    fn a_script_joins_another() {
        let texture = |binding| Binding { binding, kind: BindingKind::Texture { three_d: false, filterable: true }, input: 0 };
        let script = |uses, own: &str, bindings: Vec<Binding>| ProgramSource {
            uses,
            wgsl: format!("struct ms_VsOut {{ a: f32 }}\nfn ms_author_bounce(light: vec3f) -> vec3f {{\n    return light;\n}}\n{OWN}{own}"),
            bindings,
            params_size: 32,
            ..Default::default()
        };
        let first = script(0, "@group(3) @binding(0) var<uniform> u: f32;\n", vec![texture(2), texture(28)]);
        let mut second = script(BOUNCES, "@group(3) @binding(0) var<uniform> u: f32;\n@group(3) @binding(2) var t: i32;\n", vec![texture(2)]);
        second.wgsl.insert_str(0, "enable f16;\n");
        let (whole, parts) = joined(&first, &[&second]);
        assert!(whole.wgsl.starts_with("enable f16;\nstruct ms_VsOut"), "{}", whole.wgsl);
        assert_eq!(whole.wgsl.matches("fn ms_author_bounce(").count(), 1);
        assert!(whole.wgsl.contains("return ms_1_ms_own_bounce(light);"));
        // 30 is the sorted order's, 31 the world's that rays go through.
        assert!(whole.wgsl.contains("@binding(29) var<uniform> ms_1_u") && whole.wgsl.contains("@binding(32) var ms_1_t"));
        assert_eq!(parts, [Part { params: 29, size: 32, bindings: vec![texture(32)] }]);
        assert_eq!(whole.uses, BOUNCES);
    }
}
