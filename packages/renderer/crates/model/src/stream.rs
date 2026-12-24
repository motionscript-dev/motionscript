//! A recipe as numbers, the way a caller across a language border would send it.
//! Shapes push a solid and operations take the last `n`:
//!
//! | words | |
//! |---|---|
//! | `0 w h d`, `1 r h segments`, `2 r segments rings`, then `x y z rx ry rz surface` | box, cylinder, sphere |
//! | `10 n`, `11 n`, `12 n` | union, first without the rest, intersection |
//!
//! Lengths are in scene units; `unit` is the size of a grid step in them.

use crate::shapes::{Place, cuboid, cylinder, sphere};
use crate::solid::Solid;

#[cfg(feature = "boolean")]
use crate::boolean::{Expr, evaluate};

pub fn solid(words: &[f64], unit: f64) -> Result<Solid, &'static str> {
    let mut at = words.iter().copied();
    #[cfg(feature = "boolean")]
    let mut stack: Vec<Expr> = Vec::new();
    #[cfg(not(feature = "boolean"))]
    let mut stack: Vec<Solid> = Vec::new();
    while let Some(op) = at.next() {
        let mut next = || at.next().ok_or("the recipe ends early");
        if op < 10.0 {
            let p = [next()?, next()?, next()?];
            let place = Place::at(next()? / unit, next()? / unit, next()? / unit).turned([next()?, next()?, next()?]);
            let mut s = match op as u32 {
                0 => cuboid(p.map(|v| v / unit), &place),
                1 => cylinder(p[0] / unit, p[1] / unit, p[2] as u32, &place),
                2 => sphere(p[0] / unit, p[1] as u32, p[2] as u32, &place),
                _ => return Err("an unknown shape"),
            };
            let surface = next()? as u32;
            s.surface.iter_mut().for_each(|f| *f += surface);
            #[cfg(feature = "boolean")]
            stack.push(Expr::Solid(s));
            #[cfg(not(feature = "boolean"))]
            stack.push(s);
            continue;
        }
        #[cfg(feature = "boolean")]
        {
            let n = next()? as usize;
            let from = stack.len().checked_sub(n).ok_or("an operation lacks a part")?;
            let parts = stack.split_off(from);
            stack.push(match op as u32 {
                10 => Expr::Union(parts),
                11 => Expr::Subtract(parts),
                12 => Expr::Intersect(parts),
                _ => return Err("an unknown operation"),
            });
        }
        #[cfg(not(feature = "boolean"))]
        return Err("this build has no operations");
    }
    match stack.pop() {
        #[cfg(feature = "boolean")]
        Some(Expr::Solid(s)) => Ok(s),
        #[cfg(feature = "boolean")]
        Some(e) => Ok(evaluate(&e)?.0),
        #[cfg(not(feature = "boolean"))]
        Some(s) => Ok(s),
        None => Err("an empty recipe"),
    }
}
