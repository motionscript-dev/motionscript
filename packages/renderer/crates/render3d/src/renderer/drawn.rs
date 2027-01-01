//! What a surface's scenes have been drawn with, and the same in words: a host keeps them, and has it all compiled before those
//! scenes are drawn again on another day. They are read by the build that wrote them alone.

use std::collections::hash_map::Entry;

use super::compiled::Of;
use super::*;
use crate::passes::{self, Over};

/// Pipelines by the frame that was first drawn with them.
#[derive(Default)]
pub struct Drawn {
    programs: HashMap<Program, u32>,
    frame: u32,
}

impl Drawn {
    pub(super) fn note(&mut self, program: &Program) {
        if let Entry::Vacant(new) = self.programs.entry(program.clone()) {
            new.insert(self.frame);
        }
    }

    pub fn next_frame(&mut self) {
        self.frame += 1;
    }

    /// An author's shader is gone.
    pub fn forget(&mut self, gone: &Rc<user_programs::Program3D>) {
        self.programs.retain(|p, _| !matches!(p, Program::User(of, _) if Rc::ptr_eq(&of.0, gone)));
    }
}

const DRAW: u32 = 0;
const SHADOW: u32 = 1;
const DRESSED_SHADOW: u32 = 2;
const TOLD: u32 = 3;
const OVER: u32 = 4;
const INDIRECT: u32 = 5;
const USER: u32 = 6;
const SKY: u32 = 7;
const POST: u32 = 8;
const RAY: u32 = 9;
const HAZED: u32 = 10;

const TELLINGS: [Told; 6] = [Told::Object, Told::Material, Told::Share, Told::Shown, Told::Motion, Told::Seen];
const PASSES: [Into; 21] = [Into::First, Into::Scene, Into::Marked, Into::Prepass, Into::Wide, Into::WideLit, Into::FarSides, Into::Through, Into::Hit, Into::HitMatt, Into::Facing, Into::Hides, Into::HitThrough, Into::Cells, Into::Stand, Into::FacingGlass, Into::HidesGlass, Into::Clears, Into::ClearsMarked, Into::Data, Into::ClearsData];

struct Words<'a>(std::slice::Iter<'a, u32>);

impl Words<'_> {
    fn u(&mut self) -> Option<u32> {
        self.0.next().copied()
    }

    fn of<T: Copy>(&mut self, all: &[T]) -> Option<T> {
        all.get(self.u()? as usize).copied()
    }
}

fn place<T: PartialEq>(all: &[T], one: &T) -> Option<u32> {
    all.iter().position(|a| a == one).map(|i| i as u32)
}

pub(super) fn flags(all: &[bool]) -> u32 {
    all.iter().enumerate().map(|(i, on)| (*on as u32) << i).sum()
}

fn write_shape(s: &VertexShape, out: &mut Vec<u32>) {
    let VertexShape { shared_instance, gpu, laid, within, copies, clustered } = *s;
    out.push(flags(&[shared_instance, laid, within, copies, gpu.is_some(), clustered]));
    out.extend(gpu.into_iter().flat_map(|(stride, position, normal, uv)| [stride, position, normal, uv]));
}

fn read_shape(w: &mut Words) -> Option<VertexShape> {
    let on = w.u()?;
    let has = |i: u32| on >> i & 1 != 0;
    let gpu = if has(4) { Some((w.u()?, w.u()?, w.u()?, w.u()?)) } else { None };
    Some(VertexShape { shared_instance: has(0), laid: has(1), within: has(2), copies: has(3), clustered: has(5), gpu })
}

fn write_key(k: &PipeKey, out: &mut Vec<u32>) {
    out.push(flags(&k.flags()));
    out.extend([k.cull as u32, k.blend as u32, place(&PASSES, &k.into).unwrap_or(0), k.bias.0 as u32, k.bias.1]);
    write_shape(&k.shape, out);
}

fn read_key(w: &mut Words) -> Option<PipeKey> {
    let on = w.u()?;
    let has = |i: u32| on >> i & 1 != 0;
    Some(PipeKey {
        lines: has(0),
        cw: has(1),
        depth_write: has(2),
        depth_test: has(3),
        background: has(4),
        reflections: has(5),
        shadows: has(6),
        areas: has(7),
        many: has(29),
        lit: has(8),
        toon: has(9),
        ground: has(10),
        moved: has(11),
        mapped: has(12),
        noisy: has(13),
        projected: has(14),
        coated: has(15),
        glassy: has(16),
        sheened: has(17),
        brushed: has(18),
        filmed: has(19),
        stacked: has(20),
        rich: has(21),
        worn: has(22),
        broken: has(23),
        scatter: has(24),
        cuts: has(25),
        masked: has(26),
        second: has(27),
        sunk: has(28),
        pictured: has(30),
        colored: has(31),
        cull: w.u()? as u8,
        blend: w.u()? as u8,
        into: w.of(&PASSES)?,
        bias: (w.u()? as i32, w.u()?),
        shape: read_shape(w)?,
    })
}

/// `shader`: where an author's shader is among those the words are written with; none leaves out what draws with it.
fn write(program: &Program, overs: &[Over], shader: &impl Fn(&Of) -> Option<u32>) -> Option<Vec<u32>> {
    let mut out = Vec::new();
    match program {
        Program::Draw(key) => {
            out.push(DRAW);
            write_key(key, &mut out);
        }
        Program::Shadow(shape) => {
            out.push(SHADOW);
            write_shape(shape, &mut out);
        }
        Program::DressedShadow(cut, shape) => {
            out.extend([DRESSED_SHADOW, *cut as u32]);
            write_shape(shape, &mut out);
        }
        Program::Told(told, key) => {
            out.extend([TOLD, place(&TELLINGS, told)?]);
            write_key(key, &mut out);
        }
        Program::Over(over) => out.extend([OVER, place(overs, over)?]),
        Program::Indirect(i) => out.extend([INDIRECT, *i as u32]),
        Program::Ray(pass) => out.extend([RAY, place(&ray_passes::all(), pass)?]),
        Program::User(of, stage) => {
            out.extend([USER, shader(of)?]);
            match stage {
                Stage::Draw(key) => {
                    out.push(DRAW);
                    write_key(key, &mut out);
                }
                Stage::Shadow(shape) => {
                    out.push(SHADOW);
                    write_shape(shape, &mut out);
                }
                Stage::Told(told, key) => {
                    out.extend([TOLD, place(&TELLINGS, told)?]);
                    write_key(key, &mut out);
                }
                Stage::Sky => out.push(SKY),
                Stage::Post(many) => out.extend([POST, *many as u32]),
                Stage::Hazed(many) => out.extend([HAZED, *many as u32]),
                Stage::End(over) => out.extend([OVER, place(overs, over)?]),
            }
        }
    }
    Some(out)
}

fn read(w: &mut Words, overs: &[Over], shader: &impl Fn(u32) -> Option<Of>) -> Option<Program> {
    Some(match w.u()? {
        DRAW => Program::Draw(read_key(w)?),
        SHADOW => Program::Shadow(read_shape(w)?),
        DRESSED_SHADOW => Program::DressedShadow(w.u()? != 0, read_shape(w)?),
        TOLD => Program::Told(w.of(&TELLINGS)?, read_key(w)?),
        OVER => Program::Over(w.of(overs)?),
        INDIRECT => Program::Indirect(w.u().map(|i| i as usize).filter(|i| *i < indirect::PASSES.len())?),
        RAY => Program::Ray(w.of(&ray_passes::all())?),
        USER => {
            let of = shader(w.u()?)?;
            let stage = match w.u()? {
                DRAW => Stage::Draw(read_key(w)?),
                SHADOW => Stage::Shadow(read_shape(w)?),
                TOLD => Stage::Told(w.of(&TELLINGS)?, read_key(w)?),
                SKY => Stage::Sky,
                POST => Stage::Post(w.u()? != 0),
                HAZED => Stage::Hazed(w.u()? != 0),
                OVER => Stage::End(w.of(overs)?),
                _ => return None,
            };
            Program::User(of, stage)
        }
        _ => return None,
    })
}

impl Shared3D {
    /// Has what is drawn from now on noted in `drawn`, which takes the place of whatever it was noted in.
    pub fn note_in(&self, drawn: &mut Drawn) {
        std::mem::swap(drawn, &mut *self.compiled.drawn.borrow_mut());
    }

    /// `drawn` in words, each pipeline's after how many there are, those of the first frame first and in one frame those that take
    /// longest to compile. `shaders`: the ids an author's shaders have in `programs`; the words name one by its place among them.
    pub fn write_drawn(&self, drawn: &Drawn, programs: &Programs3D, shaders: &[u32]) -> Vec<u32> {
        let overs = self.overs();
        let shader = |of: &Of| shaders.iter().position(|id| programs.get(id).is_some_and(|p| Rc::ptr_eq(p, &of.0))).map(|i| i as u32);
        let mut all: Vec<_> = drawn.programs.iter().filter(|(p, _)| self.known(p).is_some_and(|made| made.is_ok())).collect();
        all.sort_by_key(|(p, frame)| (**frame, std::cmp::Reverse(p.cost())));
        let words = all.into_iter().filter_map(|(p, _)| write(p, &overs, &shader));
        words.flat_map(|w| std::iter::once(w.len() as u32).chain(w)).collect()
    }

    /// Has what [`write_drawn`](Self::write_drawn) wrote compiled, in its order. What can't be read is left out: a frame that lacks it asks for it.
    pub fn prepare_drawn(&self, words: &[u32], programs: &Programs3D, shaders: &[u32]) {
        let overs = self.overs();
        let shader = |i: u32| programs.get(shaders.get(i as usize)?).cloned().map(Of);
        let mut rest = words;
        while let Some((n, tail)) = rest.split_first() {
            let (one, tail) = tail.split_at((*n as usize).min(tail.len()));
            rest = tail;
            if let Some(program) = read(&mut Words(one.iter()), &overs, &shader) {
                self.want(program);
            }
        }
    }

    fn overs(&self) -> Vec<Over> {
        self.ahead.borrow().canvas.map_or_else(Vec::new, passes::all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Bgra8Unorm;

    fn key() -> PipeKey {
        let shape = VertexShape { gpu: Some((48, 0, 16, 32)), laid: true, ..MESH_SHAPE };
        PipeKey { cull: 1, cw: true, blend: 2, into: Into::WideLit, bias: (-3, 1.5f32.to_bits()), shape, shadows: true, stacked: true, cuts: true, ..BACKGROUND }
    }

    #[test]
    fn what_is_written_is_read_back() {
        let overs = passes::all(FORMAT);
        let mut all = vec![
            Program::Draw(key()),
            Program::Draw(BACKGROUND),
            Program::Draw(PipeKey { shape: VertexShape { clustered: true, ..MESH_SHAPE }, ..key() }),
            Program::Shadow(MESH_SHAPE),
            Program::DressedShadow(true, key().shape),
            Program::Told(Told::Shown, key()),
            Program::Indirect(3),
        ];
        all.extend(overs.iter().map(|over| Program::Over(*over)));
        all.extend(ray_passes::all().into_iter().map(Program::Ray));
        for program in all {
            let words = write(&program, &overs, &|_| None).unwrap();
            let mut left = Words(words.iter());
            assert!(read(&mut left, &overs, &|_| None) == Some(program));
            assert_eq!(left.u(), None);
        }
    }

    #[test]
    fn words_of_another_build_are_left_out() {
        let overs = passes::all(FORMAT);
        for words in [&[][..], &[99], &[DRAW, 1], &[INDIRECT, 5], &[OVER, 99], &[USER, 0, SKY]] {
            assert!(read(&mut Words(words.iter()), &overs, &|_| None).is_none());
        }
    }
}
