import { describe, expect, it } from 'vitest';
import { unitPath } from '../path.js';

const IDENTITY = [1, 0, 0, 1, 0, 0];
const numbers = (d: string) => d.split(/[^-\d.]+/).filter(Boolean).map(Number);

describe('unitPath', () => {
    it('normalises absolute and relative commands into the unit box', () => {
        expect(unitPath('M0 0 h24 v24 H0 z', IDENTITY, 24, 24)).toBe('M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z');
        expect(unitPath('m4 2 l4 4 4 4', IDENTITY, 16, 16)).toBe('M -0.25 -0.375 L 0 -0.125 L 0.25 0.125');
    });

    it('applies the matrix, so a viewBox scale and offset land where they draw', () => {
        expect(unitPath('M0 0 L12 12', [2, 0, 0, 2, 4, 0], 28, 24)).toBe('M -0.35714 -0.5 L 0.5 0.5');
    });

    it('turns arcs into cubics that stay on the circle', () => {
        const d = unitPath('M 10 5 A 5 5 0 1 1 0 5 A 5 5 0 1 1 10 5 Z', IDENTITY, 10, 10);
        expect(d).not.toContain('A');
        const ends = d.split('C').slice(1).map((part) => numbers(part).slice(4, 6));
        expect(ends).toHaveLength(4);
        for (const [x, y] of ends) expect(Math.hypot(x, y)).toBeCloseTo(0.5, 3);
    });

    it('reads arc flags written without separators', () => {
        expect(unitPath('M2 2a2 2 0 011 1', IDENTITY, 4, 4)).toContain('C ');
    });

    it('rejects a command it does not know', () => {
        expect(() => unitPath('M0 0 R1 1', IDENTITY, 4, 4)).toThrow('Unknown path command');
    });
});
