import { describe, expect, it } from 'vitest';
import { profileOps } from '../profile';

describe('profileOps', () => {
    it('resolves numbers to evenly spaced stops of half the width each side', () => {
        expect(profileOps.resolve([0, 1, 0])).toEqual([
            { at: 0, left: 0, right: 0 },
            { at: 0.5, left: 0.5, right: 0.5 },
            { at: 1, left: 0, right: 0 },
        ]);
    });

    it('resolves stops with a pair as left and right reach, sorted and clamped', () => {
        const p = profileOps.resolve([{ at: 2, width: [0.2, 1] }, { at: -1, width: 2 }]);
        expect(p).toEqual([{ at: 0, left: 1, right: 1 }, { at: 1, left: 0.2, right: 1 }]);
    });

    it('resolves the presets, thin where named', () => {
        const taper = profileOps.resolve('taper');
        expect(profileOps.at(taper, 0)).toEqual({ left: 0, right: 0 });
        expect(profileOps.at(taper, 1)).toEqual({ left: 0, right: 0 });
        expect(profileOps.at(taper, 0.5).left).toBeCloseTo(0.5);
        const inn = profileOps.resolve('taperIn');
        expect(profileOps.at(inn, 0).left).toBe(0);
        expect(profileOps.at(inn, 1).left).toBeCloseTo(0.5);
        const out = profileOps.resolve('taperOut');
        expect(profileOps.at(out, 0).left).toBeCloseTo(0.5);
        expect(profileOps.at(out, 1).left).toBe(0);
        expect(profileOps.max(profileOps.resolve('leaf'))).toBeCloseTo(1);
    });

    it('is uniform for an empty list', () => {
        expect(profileOps.max(profileOps.resolve([]))).toBe(1);
    });

    it('never overshoots its stops or dips below zero', () => {
        const p = profileOps.resolve([0, 1, 1, 0.2, 0.2, 3, 0]);
        let top = 0;
        for (let i = 0; i <= 600; i++) {
            const { left, right } = profileOps.at(p, i / 600);
            expect(left).toBeGreaterThanOrEqual(0);
            expect(right).toBeGreaterThanOrEqual(0);
            top = Math.max(top, left);
        }
        expect(top).toBeLessThanOrEqual(1.5 + 1e-9);
    });

    it('stays inside a flat run between two equal stops', () => {
        const p = profileOps.resolve([{ at: 0, width: 0 }, { at: 0.3, width: 1 }, { at: 0.7, width: 1 }, { at: 1, width: 0 }]);
        for (let at = 0.3; at <= 0.7; at += 0.02) expect(profileOps.at(p, at).left).toBeCloseTo(0.5, 9);
    });

    it('is exact at its stops and clamps outside them', () => {
        const p = profileOps.resolve([{ at: 0.2, width: 1 }, { at: 0.8, width: 0.4 }]);
        expect(profileOps.at(p, 0).left).toBeCloseTo(0.5);
        expect(profileOps.at(p, 0.8).left).toBeCloseTo(0.2);
        expect(profileOps.at(p, 5).left).toBeCloseTo(0.2);
    });

    it('measures the thickest reach, counting a lopsided stop twice its longer side', () => {
        expect(profileOps.max(profileOps.resolve([{ at: 0, width: [0, 1] }]))).toBe(2);
        expect(profileOps.max(profileOps.resolve([0, 2, 0]))).toBe(2);
    });

    it('lerps across profiles with different stops', () => {
        const a = profileOps.resolve([1, 1]);
        const b = profileOps.resolve([0, 2, 0]);
        const mid = profileOps.lerp(a, b, 0.5);
        expect(mid.map((s) => s.at)).toEqual([0, 0.5, 1]);
        expect(mid[0].left).toBeCloseTo(0.25);
        expect(mid[1].left).toBeCloseTo(0.75);
        const start = profileOps.lerp(a, b, 0);
        expect(profileOps.at(start, 0.5).left).toBeCloseTo(0.5);
        const end = profileOps.lerp(a, b, 1);
        expect(profileOps.at(end, 0.5).left).toBeCloseTo(1);
    });

    it('returns the target for identical profiles', () => {
        const a = profileOps.resolve('leaf');
        const b = profileOps.resolve('leaf');
        expect(profileOps.lerp(a, b, 0.3)).toBe(b);
        expect(profileOps.equals(a, b)).toBe(true);
    });

    it('resolves its own resolved output unchanged', () => {
        const once = profileOps.resolve([0, 1, 0.5]);
        expect(profileOps.resolve(once as never)).toEqual(once);
    });

    it('treats non-finite and negative widths as zero', () => {
        const p = profileOps.resolve([NaN, -2, Infinity]);
        expect(p.every((s) => s.left === 0 && s.right === 0)).toBe(true);
    });
});
