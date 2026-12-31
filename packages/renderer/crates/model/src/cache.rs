//! What earlier models were made of, so that the next one, in which a number is different, only makes what that number
//! changes. Kept by what a step makes: its hash, which holds all the steps inside it, and the grid it was made on.
//!
//! A model from the cache is the same model, and it ends in the same error if it is too much: what a kept piece took
//! of the limits, and all that it was made of, is taken again.

use crate::boolean::Limits;
use crate::fast::FastMap;
use crate::fields::Issue;
use crate::math::Affine;
use crate::model::{Report, Shaped, Shell};
use crate::recipe::Recipe;
use std::rc::Rc;

/// The step that is worked on or cut, the detail step that does it (else 0), which piece, and the grid's step.
pub(crate) type Key = (u128, u128, usize, u64);

/// What making one piece took, without what it was made of.
#[derive(Clone, Default)]
pub(crate) struct Cost {
    pub work: u64,
    pub room: usize,
    pub tris: usize,
    pub report: Report,
    /// By the step's hash, as its name may be another one next time.
    pub notes: Vec<(u128, String)>,
}

pub(crate) type Costs = FastMap<Key, Rc<Cost>>;

#[derive(Clone)]
pub(crate) enum Made {
    Shell(Rc<Shell>),
    /// The names of its styles' parts too, as their numbers are the model's.
    Worked(Rc<Shaped>, Rc<Vec<Option<String>>>, Affine),
    /// What a sculpture starts from.
    Start(Rc<crate::sculpt::Start>),
}

struct Kept {
    made: Made,
    costs: Rc<Costs>,
    room: usize,
    used: u64,
}

pub struct Cache {
    kept: FastMap<Key, Kept>,
    room: usize,
    most: usize,
    now: u64,
    /// What changes with a stroke is smaller than a step.
    pub sculpts: crate::sculpt::Kept,
    /// Pieces taken from it and pieces made anew.
    pub found: usize,
    pub missed: usize,
}

impl Cache {
    /// Holds about so many bytes, and as many again of what is sculpted.
    pub fn new(most: usize) -> Cache {
        Cache { kept: FastMap::default(), room: 0, most, now: 0, sculpts: crate::sculpt::Kept::new(most), found: 0, missed: 0 }
    }

    pub fn room(&self) -> usize {
        self.room
    }

    pub(crate) fn get(&mut self, key: &Key) -> Option<(Made, Rc<Costs>)> {
        self.now += 1;
        let k = self.kept.get_mut(key);
        match &k {
            Some(_) => self.found += 1,
            None => self.missed += 1,
        }
        k.map(|k| {
            k.used = self.now;
            (k.made.clone(), k.costs.clone())
        })
    }

    pub(crate) fn put(&mut self, key: Key, made: Made, costs: Rc<Costs>) {
        let room = 200
            + costs.len() * 200
            + match &made {
                Made::Shell(s) => s.solid.verts.len() * 12 + s.solid.tris.len() * 16,
                Made::Worked(s, ..) => s.room(),
                Made::Start(s) => s.pieces.iter().map(|p| p.0.room()).sum(),
            };
        // One that would push out most of the others isn't worth it.
        if room > self.most / 2 {
            return;
        }
        if let Some(old) = self.kept.insert(key, Kept { made, costs, room, used: self.now }) {
            self.room -= old.room;
        }
        self.room += room;
        while self.room > self.most {
            let Some(oldest) = self.kept.iter().min_by_key(|k| (k.1.used, k.0.2)).map(|k| *k.0) else { break };
            self.room -= self.kept.remove(&oldest).map_or(0, |k| k.room);
        }
    }
}

impl Cost {
    /// Whether there is still that much.
    pub fn fits(&self, limits: &Limits, tris: usize) -> bool {
        self.work <= limits.work && self.room <= limits.room && self.tris <= tris
    }

    pub fn take(&self, limits: &mut Limits, tris: &mut usize, report: &mut Report, notes: &mut Vec<Issue>, recipe: &Recipe) {
        limits.work -= self.work;
        limits.room -= self.room;
        *tris -= self.tris;
        report.booleans += self.report.booleans;
        report.fallbacks += self.report.fallbacks;
        report.because = self.report.because.or(report.because);
        report.cut += self.report.cut;
        report.fins += self.report.fins;
        for (hash, message) in &self.notes {
            let step = recipe.steps.iter().find(|s| s.hash == *hash).map(|s| s.name.clone());
            let note = Issue { step, message: message.clone() };
            if !notes.contains(&note) {
                notes.push(note);
            }
        }
    }
}
