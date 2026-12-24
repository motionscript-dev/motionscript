//! Fixed-width two's complement integers. Every caller states why its value
//! fits (see `exact.rs`), so arithmetic wraps and never checks.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Int<const N: usize>(pub [u64; N]);

pub type I256 = Int<4>;

impl<const N: usize> Int<N> {
    pub const ZERO: Self = Int([0; N]);

    pub fn from_i128(v: i128) -> Self {
        let mut l = [if v < 0 { u64::MAX } else { 0 }; N];
        l[0] = v as u64;
        l[1] = (v >> 64) as u64;
        Int(l)
    }

    pub fn widen<const M: usize>(self) -> Int<M> {
        let mut l = [if self.is_neg() { u64::MAX } else { 0 }; M];
        l[..N].copy_from_slice(&self.0);
        Int(l)
    }

    pub fn is_neg(&self) -> bool {
        (self.0[N - 1] as i64) < 0
    }

    pub fn is_zero(&self) -> bool {
        self.0.iter().all(|&l| l == 0)
    }

    pub fn sign(&self) -> i32 {
        if self.is_neg() {
            -1
        } else {
            !self.is_zero() as i32
        }
    }

    pub fn add(self, o: Self) -> Self {
        let mut r = [0; N];
        let mut carry = false;
        for i in 0..N {
            let (a, c1) = self.0[i].overflowing_add(o.0[i]);
            let (b, c2) = a.overflowing_add(carry as u64);
            r[i] = b;
            carry = c1 | c2;
        }
        Int(r)
    }

    pub fn neg(self) -> Self {
        let mut r = [0; N];
        let mut carry = true;
        for i in 0..N {
            let (a, c) = (!self.0[i]).overflowing_add(carry as u64);
            r[i] = a;
            carry = c;
        }
        Int(r)
    }

    pub fn sub(self, o: Self) -> Self {
        self.add(o.neg())
    }

    /// Schoolbook, truncated to N limbs: exact for signed operands whose product fits.
    pub fn mul(self, o: Self) -> Self {
        let mut r = [0u64; N];
        for i in 0..N {
            let a = self.0[i];
            if a == 0 {
                continue;
            }
            let mut carry = 0u128;
            for j in 0..N - i {
                let t = a as u128 * o.0[j] as u128 + r[i + j] as u128 + carry;
                r[i + j] = t as u64;
                carry = t >> 64;
            }
        }
        Int(r)
    }

    /// Within 2^-52 of the value, relatively.
    pub fn to_f64(self) -> f64 {
        let neg = self.is_neg();
        let m = if neg { self.neg() } else { self };
        let mut top = N - 1;
        while top > 0 && m.0[top] == 0 {
            top -= 1;
        }
        let mut v = m.0[top] as f64;
        if top > 0 {
            v = v * TWO64 + m.0[top - 1] as f64;
            for _ in 0..top - 1 {
                v *= TWO64;
            }
            // A small top limb leaves the third limb's bits above the rounding error only below 2^-64 of the value.
        }
        if neg { -v } else { v }
    }
}

const TWO64: f64 = 18446744073709551616.0;

pub fn mul_i128(a: i128, b: i128) -> I256 {
    if let (Ok(a), Ok(b)) = (i64::try_from(a), i64::try_from(b)) {
        return I256::from_i128(a as i128 * b as i128);
    }
    I256::from_i128(a).mul(I256::from_i128(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_products_and_sums() {
        for (a, b) in [(3i128, -7i128), (-(1 << 100), 1 << 90), (-5, -9), (0, -4), (i64::MAX as i128 * 9, -12345678901234567890)] {
            let p = mul_i128(a, b);
            assert_eq!(p.sign(), (a.signum() * b.signum()) as i32);
            let q = p.add(mul_i128(-a, b));
            assert!(q.is_zero());
            let want = a as f64 * b as f64;
            assert!((p.to_f64() - want).abs() <= want.abs() * 1e-15);
            assert_eq!(p.widen::<10>().sign(), p.sign());
        }
        assert_eq!(mul_i128(1 << 80, 3).sub(mul_i128(1 << 81, 1)).sub(mul_i128(1 << 80, 1)), I256::ZERO);
    }
}
