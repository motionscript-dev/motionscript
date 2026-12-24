import { describe, expect, it } from 'vitest';
import {
    resolveShadowOptions3D, shadowCasts, shadowReceives,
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
        ['an empty options object', {}, true, true],
        ['an options object', { softness: 0.8 }, true, true],
    ];

    it.each(modes)('%s: casts=%s receives=%s', (_label, mode, casts, receives) => {
        expect(shadowCasts(mode)).toBe(casts);
        expect(shadowReceives(mode)).toBe(receives);
    });

    it('resolves the options of a light that casts', () => {
        expect(resolveShadowOptions3D(undefined)).toEqual({});
        expect(resolveShadowOptions3D(true)).toEqual({});
        expect(resolveShadowOptions3D('cast')).toEqual({});
        const options = { softness: 0.9, extent: 12 };
        expect(resolveShadowOptions3D(options)).toBe(options);
    });

    it('resolves to null when the mode does not cast', () => {
        expect(resolveShadowOptions3D(false)).toBeNull();
        expect(resolveShadowOptions3D('receive')).toBeNull();
    });
});
