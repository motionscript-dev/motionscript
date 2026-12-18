import { describe, expect, it } from 'vitest';
import { evaluateEllipsoid } from '@/render3d/ellipsoid';
import { geometryBounds3D } from '@/render3d/bounds3d';
import { sphereRadii } from '@/render3d/geometry';

const full = { segments: [32, 16] as const, startAngle: 0, sweep: 360, startLatitude: 0, latitudeSweep: 180 };

describe('evaluateEllipsoid', () => {
    it('has the renderer sphere\'s vertex and triangle counts', () => {
        const g = evaluateEllipsoid({ ...full, radius: [1, 2, 3] });
        expect(g.position.length / 3).toBe(33 * 17);
        expect(g.index!.length).toBe((32 * 16 * 2 - 2 * 32) * 3);
    });

    it('reaches each radius along its own axis', () => {
        const g = evaluateEllipsoid({ ...full, radius: [1, 2, 3] });
        const max = [0, 0, 0];
        for (let i = 0; i < g.position.length; i++) max[i % 3] = Math.max(max[i % 3], Math.abs(g.position[i]));
        expect(max[0]).toBeCloseTo(1, 2);
        expect(max[1]).toBeCloseTo(2, 5);
        expect(max[2]).toBeCloseTo(3, 2);
    });

    it('points a squashed side\'s normal along the short axis', () => {
        const g = evaluateEllipsoid({ ...full, segments: [4, 4], radius: [4, 1, 1] });
        // The vertex at theta 45°, phi 0 sits on -x and +y: on a long x axis its normal leans to +y.
        const i = 1 * 5 * 3;
        expect(g.position[i]).toBeLessThan(0);
        expect(Math.abs(g.normal![i + 1])).toBeGreaterThan(Math.abs(g.normal![i]));
    });
});

describe('sphereRadii', () => {
    it('spreads a scalar and fills a short tuple', () => {
        expect(sphereRadii(undefined)).toEqual([1, 1, 1]);
        expect(sphereRadii(2)).toEqual([2, 2, 2]);
        expect(sphereRadii([1, 2, 3])).toEqual([1, 2, 3]);
    });

    it('bounds a stretched sphere by its three radii', () => {
        const box = geometryBounds3D({ type: 'sphere', radius: [1, 2, 3] });
        expect(box?.max).toEqual({ x: 1, y: 2, z: 3 });
    });
});
