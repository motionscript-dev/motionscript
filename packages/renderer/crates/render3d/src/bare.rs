//! A shader's text as the build keeps it: without comments, blank lines and all but one space of indentation, which are a third of
//! what it takes in the WASM. Its line ends are `\n`, whichever a checkout gave the file.

/// `$text`, a constant string of WGSL, [`written`] at build time.
#[macro_export]
macro_rules! bare {
    ($text:expr) => {{
        #[allow(long_running_const_eval)]
        const LEN: usize = $crate::bare::written::<0>($text).1;
        #[allow(long_running_const_eval)]
        const BYTES: [u8; LEN] = $crate::bare::written::<LEN>($text).0;
        const TEXT: &str = match ::core::str::from_utf8(&BYTES) {
            Ok(text) => text,
            Err(_) => panic!("a shader cut inside a character"),
        };
        TEXT
    }};
}

/// The first `N` bytes of `text` as a build keeps it, and how many there are. The one space tells what is in a block from what is
/// at module scope, which much of what reads these goes by. Lines of `// @` and `//! ` stay: they mark parts of a text.
pub const fn written<const N: usize>(text: &str) -> ([u8; N], usize) {
    let text = text.as_bytes();
    let (mut out, mut len, mut at) = ([0; N], 0, 0);
    while at < text.len() {
        let line = at;
        while at < text.len() && blank(text[at]) {
            at += 1;
        }
        let from = at;
        let marks = is(text, at, b'/') && is(text, at + 1, b'/') && (is(text, at + 2, b'!') || is(text, at + 2, b' ') && is(text, at + 3, b'@'));
        while at < text.len() && text[at] != b'\n' && (marks || !(text[at] == b'/' && is(text, at + 1, b'/'))) {
            assert!(text[at] != b'/' || !is(text, at + 1, b'*'), "a shader's comments are of whole lines or ends of them, `//`");
            at += 1;
        }
        let mut to = at;
        while to > from && blank(text[to - 1]) {
            to -= 1;
        }
        while at < text.len() && text[at] != b'\n' {
            at += 1;
        }
        at += 1;
        if to == from {
            continue;
        }
        if from > line && !marks {
            put(&mut out, &mut len, b' ');
        }
        let mut i = from;
        while i < to {
            put(&mut out, &mut len, text[i]);
            i += 1;
        }
        put(&mut out, &mut len, b'\n');
    }
    (out, len)
}

const fn blank(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\r')
}

const fn is(text: &[u8], at: usize, byte: u8) -> bool {
    at < text.len() && text[at] == byte
}

const fn put<const N: usize>(out: &mut [u8; N], len: &mut usize, byte: u8) {
    if *len < N {
        out[*len] = byte;
    }
    *len += 1;
}

/// `text`, indented as it is written in Rust, with the one space a [`bare`] shader has.
pub fn narrow(text: &str) -> String {
    text.split_inclusive('\n').flat_map(|line| if line.starts_with(' ') { [" ", line.trim_start_matches(' ')] } else { ["", line] }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIVEN: &str = "// What it is.\nfn a() -> f32 { // why\n    let b = 1.0 / 2.0;\n\n        return b;  \n    // @maps\n}\n//! noise hash\nconst C = 1;";
    const KEPT: &str = "fn a() -> f32 {\n let b = 1.0 / 2.0;\n return b;\n// @maps\n}\n//! noise hash\nconst C = 1;\n";

    #[test]
    fn code_and_marks_are_all_that_stays() {
        assert_eq!(bare!(GIVEN), KEPT);
        assert_eq!(bare!(KEPT), KEPT);
    }

    #[test]
    fn a_crlf_checkout_gives_the_same() {
        const WINDOWS: &str = "fn a() -> f32 { // why\r\n    return 1.0;\r\n\r\n}\r\n";
        assert_eq!(bare!(WINDOWS), "fn a() -> f32 {\n return 1.0;\n}\n");
    }

    #[test]
    fn what_is_written_in_rust_is_brought_to_the_same_indentation() {
        assert_eq!(narrow("    if (a) {\n        b();\n    }\nfn c"), " if (a) {\n b();\n }\nfn c");
    }
}
