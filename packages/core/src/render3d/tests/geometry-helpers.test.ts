import { describe, expect, it } from 'vitest';
import {
    shadowCasts, shadowReceives,
    type Shadow3D,
} from '@/render3d/transform';

describe('shadow participation', () => {
    const modes: [string, Shadow3D | undefined, boolean, boolean][] = [
        // [label, mode, casts, receives]
        ['undefined', undefined, true, true],
        ['true', true, true, true],
        ['false', false, false, false],
        ['"cast"', 'cast', true, false],
        ['"receive"', 'receive', false, true],
    ];

    it.each(modes)('%s: casts=%s receives=%s', (_label, mode, casts, receives) => {
        expect(shadowCasts(mode)).toBe(casts);
        expect(shadowReceives(mode)).toBe(receives);
    });
});
