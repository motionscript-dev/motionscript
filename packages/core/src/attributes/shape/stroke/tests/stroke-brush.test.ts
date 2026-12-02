import { describe, expect, it } from 'vitest';
import { strokeOps, resolveStroke } from '../stroke';
import { profileOps } from '../profile';
import { Brushes } from '../brush';
import { Rect } from '@/components/builtins/geometry/geometry';
import { ContextMap } from '@/util/context';
import { ManifestAssetCatalog } from '@/assets/catalog';
import * as Paint from '@/components/modules/paint';

describe('a stroke carrying a profile and a brush', () => {
    it('resolves a plain stroke without either key', () => {
        const s = resolveStroke({ weight: 3, fill: '#000' });
        expect('profile' in s).toBe(false);
        expect('brush' in s).toBe(false);
    });

    it('resolves both, and keeps what a later patch leaves out', () => {
        const a = resolveStroke({ weight: 4, profile: 'taper', brush: Brushes.rough({ amplitude: 5 }) });
        expect(a.profile).toEqual(profileOps.resolve('taper'));
        expect(a.brush).toMatchObject({ type: 'rough', amplitude: 5 });
        const b = resolveStroke({ weight: 6 }, a);
        expect(b.profile).toBe(a.profile);
        expect(b.brush).toBe(a.brush);
        const c = resolveStroke({ brush: { amplitude: 1 } as never }, a);
        expect(c.brush).toMatchObject({ type: 'rough', amplitude: 1, wavelength: 32 });
    });

    it('goes back to uniform and solid with null', () => {
        const a = resolveStroke({ profile: 'leaf', brush: Brushes.nib() });
        const b = resolveStroke({ profile: null, brush: null }, a);
        expect(b.profile).toBeUndefined();
        expect(b.brush).toBeUndefined();
    });

    it('passes a resolved stroke through unchanged', () => {
        const a = resolveStroke({ weight: 4, fill: '#123', profile: [0, 1, 0], brush: Brushes.stamp({ grain: 'paper' }) });
        const [again] = strokeOps.resolve([a]);
        expect(again).toEqual(a);
    });

    it('tweens a profile against none as against uniform, and a brush against none by snapping', () => {
        const from = resolveStroke({ weight: 4, fill: '#000' });
        const to = resolveStroke({ weight: 4, fill: '#000', profile: [0, 2, 0], brush: Brushes.nib() });
        const [mid] = strokeOps.lerp([from], [to], 0.5);
        const [early] = strokeOps.lerp([from], [to], 0.4);
        expect(profileOps.at(mid.profile!, 0.5).left).toBeCloseTo(0.75);
        expect(early.brush).toBeUndefined();
        const [late] = strokeOps.lerp([from], [to], 0.6);
        expect(late.brush).toMatchObject({ type: 'nib' });
    });

    it('tweens a brush number', () => {
        const a = resolveStroke({ brush: Brushes.rough({ amplitude: 0 }) });
        const b = resolveStroke({ brush: Brushes.rough({ amplitude: 10 }) });
        const [mid] = strokeOps.lerp([a], [b], 0.25);
        expect(mid.brush).toMatchObject({ amplitude: 2.5 });
    });
});

describe('Paint.inset', () => {
    const catalog = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} });
    const inset = (stroke: object) => {
        const node = new Rect({ stroke: stroke as never });
        node.attach({ assets: catalog, context: ContextMap.EMPTY, time: 0 });
        return Paint.inset(node as never);
    };
    it('keeps a plain stroke by its align', () => {
        expect(inset({ weight: 10, align: 'inside' }).left).toBe(10);
        expect(inset({ weight: 10, align: 'center' }).left).toBe(5);
        expect(inset({ weight: 10, align: 'outside' }).left).toBe(0);
    });
    it('centres a profiled or brushed stroke whatever its align, as wide as its thickest point', () => {
        expect(inset({ weight: 10, align: 'inside', brush: Brushes.nib() }).left).toBe(5);
        expect(inset({ weight: 10, align: 'outside', profile: [0, 2, 0] }).left).toBe(10);
    });
});
