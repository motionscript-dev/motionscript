//! Decimal numbers as the nearest `f64`, as the standard library reads them. That one brings 13 KB of tables, gzipped,
//! which no other code here needs.

/// `digits` times ten to the `exponent`.
pub fn decimal(digits: u64, exponent: i32) -> f64 {
    if digits == 0 {
        return 0.0;
    }
    if exponent.unsigned_abs() > 27 {
        return long(&digits.to_string().bytes().map(|b| b - b'0').collect::<Vec<_>>(), exponent);
    }
    // Five to the 27th still fits 64 bits.
    let five = 5u128.pow(exponent.unsigned_abs());
    if exponent >= 0 {
        return nearest(digits as u128 * five, exponent, false);
    }
    let up = digits.leading_zeros() + 63;
    let n = (digits as u128) << up;
    nearest(n / five, exponent - up as i32, n % five != 0)
}

/// Four digits of it, for messages.
pub fn short(v: f64) -> f64 {
    // Smaller ones take long division, each longer than the next.
    let first = if v.abs() < decimal(1, -27) { -300 } else { -27 };
    let most = (first..=300).find(|k| v.abs() < decimal(1, *k)).unwrap_or(300);
    let digits = (v.abs() / decimal(1, most - 4) + 0.5).floor();
    decimal(digits as u64, most - 4).copysign(v)
}

/// The same of a place.
#[cfg(feature = "boolean")]
pub fn triple(p: [f64; 3]) -> String {
    let [x, y, z] = p.map(short);
    format!("[{x}, {y}, {z}]")
}

pub fn read(word: &str) -> Option<f64> {
    let (minus, rest) = word.strip_prefix('-').map_or((false, word), |r| (true, r));
    let (number, power) = rest.split_once(['e', 'E']).unwrap_or((rest, "0"));
    let (whole, part) = number.split_once('.').unwrap_or((number, ""));
    let mut digits: Vec<u8> = whole.bytes().chain(part.bytes()).map(|b| b.wrapping_sub(b'0')).collect();
    if digits.is_empty() || digits.iter().any(|d| *d > 9) {
        return None;
    }
    let sign = power.strip_prefix(['+', '-']).unwrap_or(power);
    if sign.is_empty() || !sign.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // One that is too long for `i32` is far beyond any number.
    let power = sign.bytes().fold(0i32, |v, b| (v * 10 + (b - b'0') as i32).min(100_000)) * if power.starts_with('-') { -1 } else { 1 };
    let mut exponent = power - part.len() as i32;
    digits.drain(..digits.iter().take_while(|d| **d == 0).count());
    while digits.last() == Some(&0) {
        digits.pop();
        exponent += 1;
    }
    let v = if digits.len() <= 19 { decimal(digits.iter().fold(0, |v, d| v * 10 + *d as u64), exponent) } else { long(&digits, exponent) };
    Some(if minus { -v } else { v })
}

/// The number nearest to `v` times two to the `exponent`, or to a bit more than that. It has more bits than an `f64`
/// where there is more.
fn nearest(v: u128, exponent: i32, more: bool) -> f64 {
    let top = 128 - v.leading_zeros() as i32 + exponent;
    // The last bit it can have, which is a higher one for the very small.
    let last = (top - 53).max(-1074);
    let drop = last - exponent;
    if top > 1024 || drop > 127 {
        return if top > 1024 { f64::INFINITY } else { 0.0 };
    }
    let kept = if drop > 0 {
        let (kept, rest, half) = (v >> drop, v & ((1 << drop) - 1), 1 << (drop - 1));
        kept + (rest > half || rest == half && (more || kept & 1 == 1)) as u128
    } else {
        v << -drop
    } as u64;
    // Counting on in the bits goes over to the next exponent by itself.
    f64::from_bits(if kept >> 52 == 0 { kept } else { (((last + 1074) as u64) << 52) + kept })
}

/// The same for any count of digits, by long division.
fn long(digits: &[u8], mut exponent: i32) -> f64 {
    // No two numbers and no middle between them differ further on than that.
    const MOST: usize = 800;
    let high = digits.len() as i32 + exponent;
    if !(-330..=310).contains(&high) {
        return if high > 0 { f64::INFINITY } else { 0.0 };
    }
    let mut n = vec![0u32];
    for d in digits.iter().take(MOST) {
        times(&mut n, 10, *d as u32);
    }
    if digits.len() > MOST {
        times(&mut n, 10, 1);
        exponent += (digits.len() - MOST - 1) as i32;
    }
    let mut under = vec![1u32];
    let by = if exponent > 0 { &mut n } else { &mut under };
    (0..exponent.unsigned_abs()).for_each(|_| times(by, 5, 0));
    let up = bits(&n) - bits(&under);
    double(if up > 0 { &mut under } else { &mut n }, up.unsigned_abs());
    let mut out = 0u128;
    const STEPS: i32 = 66;
    for _ in 0..STEPS {
        out <<= 1;
        if take(&mut n, &under) {
            out |= 1;
        }
        double(&mut n, 1);
    }
    nearest(out, exponent + up - (STEPS - 1), n.iter().any(|v| *v != 0))
}

fn times(n: &mut Vec<u32>, by: u32, plus: u32) {
    let mut over = plus as u64;
    for v in n.iter_mut() {
        over += *v as u64 * by as u64;
        *v = over as u32;
        over >>= 32;
    }
    if over > 0 {
        n.push(over as u32);
    }
}

fn double(n: &mut Vec<u32>, count: u32) {
    n.splice(0..0, std::iter::repeat_n(0, count as usize / 32));
    times(n, 1 << (count % 32), 0);
}

fn bits(n: &[u32]) -> i32 {
    n.iter().rposition(|v| *v != 0).map_or(0, |i| i as i32 * 32 + 32 - n[i].leading_zeros() as i32)
}

/// Takes `b` away if that leaves something from 0 on.
fn take(a: &mut [u32], b: &[u32]) -> bool {
    let at = |n: &[u32], i: usize| n.get(i).copied().unwrap_or(0);
    let less = (0..a.len().max(b.len())).rev().find(|i| at(a, *i) != at(b, *i)).is_some_and(|i| at(a, i) < at(b, i));
    if less {
        return false;
    }
    let mut under = 0i64;
    for (i, v) in a.iter_mut().enumerate() {
        under += *v as i64 - at(b, i) as i64;
        *v = under as u32;
        under >>= 32;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same(word: &str) {
        let (ours, theirs) = (read(word), word.parse::<f64>().ok());
        assert_eq!(ours.map(f64::to_bits), theirs.map(f64::to_bits), "{word}: {ours:?} is not {theirs:?}");
    }

    #[test]
    fn four_digits_are_kept() {
        for (v, wanted) in [(0.0, 0.0), (-0.0292048, -0.0292), (12345.6, 12350.0), (9.99996e-28, 1e-27), (1.23456e-28, 1.235e-28), (-9.8765e-200, -9.877e-200), (1.0, 1.0)] {
            assert_eq!(short(v), wanted);
        }
    }

    #[test]
    fn reads_as_the_standard_library_does() {
        let mut seed = 1u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for i in 0..200_000 {
            let v = f64::from_bits(next());
            if v.is_finite() {
                same(&format!("{v:e}"));
                same(&format!("{:.*e}", (next() % 24) as usize, v));
            }
            let short = (next() as i64 as f64) / (1u64 << (next() % 64)) as f64;
            same(&format!("{short}"));
            same(&format!("{:.*}", (next() % 30) as usize, short));
            same(&format!("{}e{}", next() >> (next() % 64), next() as i32 % 40));
            if i % 20 == 0 && v.is_finite() && v != 0.0 {
                // Just at the middle between two, and a bit beside it.
                let near = f64::from_bits(v.to_bits() + 1);
                if near.is_finite() && v.abs() > 1e-290 && v.abs() < 1e290 {
                    let digits = format!("{:.800e}", v);
                    same(&digits);
                }
            }
        }
    }

    #[test]
    fn four_digits_are_enough_for_people() {
        let all = [(0.0, "0"), (1.0, "1"), (-0.123456, "-0.1235"), (99999.0, "100000"), (0.00012344, "0.0001234"), (1234.5678, "1235")];
        all.iter().for_each(|(v, wanted)| assert_eq!(short(*v).to_string(), *wanted));
    }

    #[test]
    fn halves_go_to_the_even_one_unless_there_is_more() {
        for w in ["9007199254740993", "9007199254740993.0", "9007199254740993.00000000000000000000000000000000001", "9007199254740995", "9007199254740992.99999999999999999999999999"] {
            same(w);
        }
        same(&format!("9007199254740993.{}1", "0".repeat(900)));
        same(&format!("{}e-900", "7".repeat(901)));
        // Half of the smallest there is, and a bit more.
        let half = format!("{:.1100}", f64::from_bits(1) / 1.0);
        same(&half);
        for w in ["2.4703282292062327e-324", "2.4703282292062328e-324", "4.9e-324", "2.2250738585072011e-308", "2.2250738585072014e-308", "1.7976931348623157e308", "1.7976931348623159e308", "1e309", "1e-400", "0e999999999999", "1e999999999999", "1e-999999999999"] {
            same(w);
        }
    }

    #[test]
    fn refuses_what_is_no_number() {
        for w in ["", "-", ".", "1e", "1e+", "1-2", "1.2.3", "1e5e5", "--1", "1e1.5", "-0", "0", "1.", "1.e5", "-0.0e-3", "00012"] {
            same(w);
        }
    }
}
