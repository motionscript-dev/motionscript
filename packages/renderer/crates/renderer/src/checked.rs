//! A checked shader as bytes. What checking one finds doesn't change, and takes tens of milliseconds to find again, so a host may keep
//! it. It is read by the build that wrote it alone.

use crate::user_shader::{Compiled, Entry, Field};
use crate::user_shader3d::{ArrayLayout, Binding, unpack};
use ms_render3d::programs::BindingKind;

#[derive(Default)]
struct Out(Vec<u8>);

impl Out {
    fn u(&mut self, v: u32) {
        self.0.extend(v.to_le_bytes());
    }

    fn all<const N: usize>(&mut self, words: [u32; N]) {
        words.into_iter().for_each(|v| self.u(v));
    }

    fn s(&mut self, text: &str) {
        self.u(text.len() as u32);
        self.0.extend(text.as_bytes());
    }

    fn many<T>(&mut self, of: &[T], mut one: impl FnMut(&mut Self, &T)) {
        self.u(of.len() as u32);
        of.iter().for_each(|v| one(self, v));
    }
}

struct In<'a>(&'a [u8]);

impl In<'_> {
    fn u(&mut self) -> Option<u32> {
        let (word, rest) = self.0.split_first_chunk::<4>()?;
        self.0 = rest;
        Some(u32::from_le_bytes(*word))
    }

    fn all<const N: usize>(&mut self) -> Option<[u32; N]> {
        let mut words = [0; N];
        for w in &mut words {
            *w = self.u()?;
        }
        Some(words)
    }

    fn s(&mut self) -> Option<String> {
        let n = self.u()? as usize;
        let (text, rest) = self.0.split_at_checked(n)?;
        self.0 = rest;
        String::from_utf8(text.to_vec()).ok()
    }

    fn many<T>(&mut self, mut one: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        (0..self.u()?).map(|_| one(self)).collect()
    }
}

/// What `user_shader::compile` found, for [`read`].
pub fn write(c: &Compiled) -> Vec<u8> {
    // Its inputs are read off its source again.
    let Compiled { wgsl, fields, size, bindings, inputs: _, uses, entry, arrays, requires } = c;
    let mut out = Out::default();
    out.s(wgsl);
    out.all([*size, *uses]);
    out.many(fields, |out, f| {
        out.s(&f.name);
        out.s(&f.ty);
        out.all([f.offset, f.scalar, f.components, f.elements, f.stride]);
    });
    out.many(bindings, |out, b| {
        out.all([b.binding, b.input]);
        out.all(match b.kind {
            BindingKind::Texture { three_d, filterable } => [0, three_d as u32, filterable as u32],
            BindingKind::Sampler { filtering } => [1, filtering as u32, 0],
            BindingKind::Buffer => [2, 0, 0],
            BindingKind::State => [3, 0, 0],
            BindingKind::Previous => [4, 0, 0],
            BindingKind::Store { three_d, format } => [5, three_d as u32, format],
        });
    });
    out.many(entry.as_slice(), |out, e| {
        for name in [&e.compute, &e.vertex, &e.fragment] {
            out.many(name.as_slice(), |out, name| out.s(name));
        }
        out.all(e.workgroup);
    });
    out.many(arrays, |out, a| {
        out.s(&a.name);
        out.u(a.stride);
        out.many(&a.members, |out, (name, offset, components)| {
            out.s(name);
            out.all([*offset, *components]);
        });
    });
    out.many(requires, |out, r| out.s(r));
    out.0
}

/// What [`write`] wrote of `source`; none if these aren't its bytes.
pub fn read(checked: &[u8], source: &str) -> Option<Compiled> {
    let mut b = In(checked);
    let wgsl = b.s()?;
    let [size, uses] = b.all()?;
    let fields = b.many(|b| {
        let (name, ty) = (b.s()?, b.s()?);
        let [offset, scalar, components, elements, stride] = b.all()?;
        Some(Field { name, ty, offset, scalar, components, elements, stride })
    })?;
    let bindings = b.many(|b| {
        let [binding, input] = b.all()?;
        let kind = match b.all::<3>()? {
            [0, three_d, filterable] => BindingKind::Texture { three_d: three_d != 0, filterable: filterable != 0 },
            [1, filtering, _] => BindingKind::Sampler { filtering: filtering != 0 },
            [2, ..] => BindingKind::Buffer,
            [3, ..] => BindingKind::State,
            [4, ..] => BindingKind::Previous,
            [5, three_d, format] => BindingKind::Store { three_d: three_d != 0, format },
            _ => return None,
        };
        Some(Binding { binding, kind, input })
    })?;
    let entry = b.many(|b| {
        let mut name = || Some(b.many(In::s)?.pop());
        let (compute, vertex, fragment) = (name()?, name()?, name()?);
        Some(Entry { compute, vertex, fragment, workgroup: b.all()? })
    })?;
    let arrays = b.many(|b| {
        Some(ArrayLayout {
            name: b.s()?,
            stride: b.u()?,
            members: b.many(|b| {
                let name = b.s()?;
                let [offset, components] = b.all()?;
                Some((name, offset, components))
            })?,
        })
    })?;
    let requires = b.many(|b| b.s().and_then(|name| ["shader-f16", "subgroups"].into_iter().find(|r| *r == name)))?;
    let inputs = unpack(source).ok()?.0.inputs;
    Some(Compiled { wgsl, fields, size, bindings, inputs, uses, entry: entry.into_iter().next(), arrays, requires })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user_shader::{KIND_FILL, compile};
    use crate::user_shader3d::{KIND_KERNEL, KIND_SURFACE};

    #[test]
    fn what_is_written_is_read_back() {
        let reads = "\u{1}tex\u{1f}foam\u{1f}2d\u{1f}1\u{1e}buf\u{1f}agents\u{1f}Agent\u{1e}types\u{1f}struct Agent { position: vec3f, size: f32 }\u{2}struct Params { amount: vec2f }
fn shade(in: SurfaceIn) -> vec4f { return sample_foam(in.uv) * agents[0].size * u.amount.x; }";
        let writes = "\u{1}grid\u{1f}vel\u{1f}3d\u{1f}rgba16float\u{1e}state\u{1f}cells\u{1f}f32\u{2}@compute @workgroup_size(4, 4, 4)
fn advect(@builtin(global_invocation_id) id: vec3u) { cells[id.x] = prev_cells[id.x] + load_vel(id).x; store_vel(id, vec4f(1.0)); }";
        for (kind, source) in [(KIND_SURFACE, reads), (KIND_KERNEL, writes), (KIND_FILL, "enable f16;\nfn fill(in: FillIn) -> vec4f { for (var i = 0; i < 4; i++) {} return vec4f(f32(f16(in.uv.x))); }")] {
            let found = compile(kind, source).unwrap_or_else(|e| panic!("{e:#?}"));
            let again = read(&write(&found), source).unwrap();
            assert_eq!(format!("{again:?}"), format!("{found:?}"));
        }
    }

    #[test]
    fn bytes_cut_short_are_nothing() {
        let source = "fn fill(in: FillIn) -> vec4f { return vec4f(in.uv, 0.0, 1.0); }";
        let bytes = write(&compile(KIND_FILL, source).unwrap());
        for n in [0, 3, 40, bytes.len() - 1] {
            assert!(read(&bytes[..n], source).is_none());
        }
    }
}
