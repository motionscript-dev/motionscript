//! A small strict JSON reader. It refuses what a person or a model tends to get wrong, a key given twice included,
//! and says where.

use crate::decimal::read;
use crate::fast::FastMap;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Json>),
    Map(Vec<(String, Json)>),
}

impl Json {
    /// As an error message calls it.
    pub fn kind(&self) -> String {
        match self {
            Json::Null => "null".into(),
            Json::Bool(b) => b.to_string(),
            Json::Number(n) => n.to_string(),
            Json::Text(t) if t.chars().count() <= 40 => format!("\"{t}\""),
            Json::Text(_) => "a long text".into(),
            Json::List(l) => format!("a list of {}", l.len()),
            Json::Map(_) => "an object".into(),
        }
    }
}

const DEEPEST: usize = 32;

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    /// The step last opened, or none while outside `nodes`.
    step: Option<String>,
}

pub fn parse(text: &str) -> Result<Json, String> {
    let mut r = Reader { text: text.as_bytes(), at: 0, step: None };
    let v = r.value(0, false)?;
    r.space();
    if r.at < r.text.len() { Err(r.error("there is more text after the recipe's closing brace")) } else { Ok(v) }
}

impl Reader<'_> {
    fn error(&self, what: &str) -> String {
        let at = self.at.min(self.text.len());
        let line = 1 + self.text[..at].iter().filter(|b| **b == b'\n').count();
        let step = self.step.as_ref().map_or(String::new(), |s| format!(", in step `{s}`"));
        let around = String::from_utf8_lossy(&self.text[at.saturating_sub(24)..(at + 12).min(self.text.len())]);
        let around: Vec<&str> = around.split(|c: char| c.is_whitespace() || c.is_control() || c == '\u{FFFD}').filter(|w| !w.is_empty()).collect();
        let near = if around.is_empty() { String::new() } else { format!(", near `{}`", around.join(" ")) };
        format!("the recipe is not valid JSON: {what} (line {line}{step}{near})")
    }

    fn space(&mut self) {
        while self.text.get(self.at).is_some_and(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn next(&mut self) -> Option<u8> {
        self.space();
        self.text.get(self.at).copied()
    }

    fn takes(&mut self, b: u8) -> bool {
        let yes = self.next() == Some(b);
        self.at += yes as usize;
        yes
    }

    /// `steps`: whether it is the map that holds them.
    fn value(&mut self, depth: usize, steps: bool) -> Result<Json, String> {
        if depth > DEEPEST {
            return Err(self.error("it is nested too deeply"));
        }
        match self.next() {
            None => Err(self.error("it ends too early")),
            Some(b'{') => {
                self.at += 1;
                let mut out: Vec<(String, Json)> = Vec::new();
                if self.takes(b'}') {
                    return Ok(Json::Map(out));
                }
                loop {
                    if self.next() != Some(b'"') {
                        return Err(self.error("a key in double quotes should come here"));
                    }
                    let key = self.text()?;
                    if !self.takes(b':') {
                        return Err(self.error(&format!("a colon is missing after \"{key}\"")));
                    }
                    if steps {
                        self.step = Some(key.chars().take(40).collect());
                    }
                    let v = self.value(depth + 1, depth == 0 && key == "nodes")?;
                    // A big map is sorted out below, once.
                    if out.len() < 32 && out.iter().any(|(k, _)| *k == key) {
                        return Err(self.error(&format!("\"{key}\" is given twice in one object")));
                    }
                    out.push((key, v));
                    if self.takes(b'}') {
                        if steps {
                            self.step = None;
                        }
                        break;
                    }
                    if !self.takes(b',') {
                        return Err(self.error("a comma or a closing brace is missing"));
                    }
                }
                if out.len() > 32 {
                    let mut seen: FastMap<&str, usize> = FastMap::default();
                    if let Some((k, _)) = out.iter().find(|(k, _)| seen.insert(k, 0).is_some()) {
                        return Err(self.error(&format!("\"{k}\" is given twice in one object")));
                    }
                }
                Ok(Json::Map(out))
            }
            Some(b'[') => {
                self.at += 1;
                let mut out = Vec::new();
                if self.takes(b']') {
                    return Ok(Json::List(out));
                }
                loop {
                    out.push(self.value(depth + 1, false)?);
                    if self.takes(b']') {
                        return Ok(Json::List(out));
                    }
                    if !self.takes(b',') {
                        return Err(self.error("a comma or a closing bracket is missing"));
                    }
                }
            }
            Some(b'"') => Ok(Json::Text(self.text()?)),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => {
                for (word, v) in [("true", Json::Bool(true)), ("false", Json::Bool(false)), ("null", Json::Null)] {
                    if self.text[self.at..].starts_with(word.as_bytes()) {
                        self.at += word.len();
                        return Ok(v);
                    }
                }
                Err(self.error("a value should come here; text needs double quotes, and expressions are not allowed"))
            }
        }
    }

    fn number(&mut self) -> Result<Json, String> {
        let from = self.at;
        while self.text.get(self.at).is_some_and(|b| matches!(b, b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')) {
            self.at += 1;
        }
        let word = std::str::from_utf8(&self.text[from..self.at]).unwrap_or("");
        let digits = word.strip_prefix('-').unwrap_or(word);
        let shaped = digits.starts_with(|c: char| c.is_ascii_digit()) && !digits.ends_with('.') && !(digits.len() > 1 && digits.starts_with('0') && digits.as_bytes()[1].is_ascii_digit());
        match read(word) {
            Some(v) if shaped && v.is_finite() => Ok(Json::Number(v)),
            _ => Err(self.error(&format!("`{}` is not a number", word.chars().take(40).collect::<String>()))),
        }
    }

    fn hex(&mut self) -> u32 {
        let digits = self.text.get(self.at..self.at + 4).and_then(|h| std::str::from_utf8(h).ok());
        self.at += 4;
        digits.and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0xFFFD)
    }

    fn text(&mut self) -> Result<String, String> {
        self.at += 1;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let Some(&b) = self.text.get(self.at) else { return Err(self.error("a text is not closed")) };
            self.at += 1;
            match b {
                b'"' => return String::from_utf8(out).map_err(|_| self.error("a text is broken")),
                b'\\' => {
                    let e = self.text.get(self.at).copied().unwrap_or(0);
                    self.at += 1;
                    let c = match e {
                        b'"' | b'\\' | b'/' => e as char,
                        b'n' => '\n',
                        b't' => '\t',
                        b'r' => '\r',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'u' => {
                            let mut c = self.hex();
                            if (0xD800..0xDC00).contains(&c) && self.text.get(self.at..self.at + 2) == Some(b"\\u") {
                                self.at += 2;
                                c = 0x10000 + ((c - 0xD800) << 10) + (self.hex().wrapping_sub(0xDC00) & 0x3FF);
                            }
                            char::from_u32(c).unwrap_or('\u{FFFD}')
                        }
                        _ => return Err(self.error("a text has an unknown escape")),
                    };
                    out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                }
                0..=31 => return Err(self.error("a text runs over the end of its line")),
                _ => out.push(b),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_values() {
        let v = parse(r#" {"a": [1, -2.5e3, true, null], "b\u00e9\ud83d\ude00": {"c": "x\ny"}} "#).unwrap();
        let Json::Map(m) = v else { panic!() };
        assert_eq!(m[0].1, Json::List(vec![Json::Number(1.0), Json::Number(-2500.0), Json::Bool(true), Json::Null]));
        assert_eq!(m[1].0, "bé😀");
    }

    #[test]
    fn says_what_is_wrong() {
        for (text, want) in [
            ("{\n\"a\": 1,\n}", "a key in double quotes should come here (line 3, near `{ \"a\": 1, }`)"),
            ("{\"a\": 1 \"b\": 2}", "a comma or a closing brace is missing"),
            ("{\"a\": 1, \"a\": 2}", "\"a\" is given twice"),
            ("{\"a\": 3 / 2}", "a comma or a closing brace"),
            ("{\"a\": Math.PI}", "expressions are not allowed"),
            ("{\"a\": 01}", "`01` is not a number"),
            ("{\"a\": 1e999}", "`1e999` is not a number"),
            ("{\"a\": \"x", "a text is not closed"),
            ("[[", "ends too early"),
            ("{} {}", "more text"),
            (r#"{"nodes":{"a":{"op":"box"},"c":{"op":"box","depth":1,}}}"#, "(line 1, in step `c`, near `\":{\"op\":\"box\",\"depth\":1,}}}`)"),
            (r#"{"nodes":{"a":{"op":"box"}}, "root"}"#, "(line 1, near"),
        ] {
            let e = parse(text).unwrap_err();
            assert!(e.contains(want), "{text}: {e}");
        }
        assert!(parse(&"[".repeat(100_000)).unwrap_err().contains("nested too deeply"));
    }
}
