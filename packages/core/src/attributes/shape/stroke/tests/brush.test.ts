import { describe, expect, it } from 'vitest';
import { Brushes, brushOps, brushSeed, declareBrush, STAMP_GRAINS, STAMP_TIPS, type BrushResolved } from '../brush';
import { AssetDeclaration } from '@/assets/scope';
import { ManifestAssetCatalog } from '@/assets/catalog';
import { Fills } from '../../fill/chain';
import { ContextMap } from '@/util/context';
import { declareTree } from '@/components/trees/node/node-walk';
import { Rect } from '@/components/builtins/geometry/geometry';
import { normalizeShaderPack } from '../../shaders/pack';

const resolve = (prop: unknown, previous?: BrushResolved | null) => brushOps.resolve(prop as never, previous ?? undefined) as any;

describe('brushOps.resolve', () => {
    it('applies the documented defaults for every type', () => {
        expect(resolve({ type: 'nib' })).toEqual({ type: 'nib', angle: 40, ratio: 0.2 });
        expect(resolve({ type: 'rough' })).toEqual({ type: 'rough', amplitude: 3, wavelength: 32, passes: 1, seed: 1, boil: 0 });
        expect(resolve({ type: 'stretch' })).toMatchObject({ type: 'stretch', shape: null, src: '', tint: false, reverse: false });
        expect(resolve({ type: 'pattern' })).toMatchObject({ type: 'pattern', gap: 0 });
        expect(resolve({ type: 'scatter' })).toMatchObject({ gap: 0.5, size: 0.5, spread: 1, sizeJitter: 0, angleJitter: 0, rotation: 0, colorJitter: 0, seed: 1 });
        expect(resolve({ type: 'stamp' })).toMatchObject({
            tip: 'round', spacing: 0.1, flow: 1, scatter: 0, sizeJitter: 0, angleJitter: 180, grain: null, pressure: { size: 1, flow: 0 },
        });
        expect(resolve({ type: 'bristle' })).toMatchObject({ count: 40, load: 0.8, variation: 0.3 });
        expect(resolve({ type: 'wash' })).toMatchObject({ edge: 0.5, pooling: 0.4, bleed: 0.12, grain: 0.3 });
        expect(resolve({ type: 'shader', source: 'x' })).toMatchObject({ source: 'x', uniforms: {}, textures: [], reach: 0, seed: 1, boil: 0 });
    });

    it('clamps and rounds numbers, and falls back on junk', () => {
        expect(resolve({ type: 'nib', ratio: 9 }).ratio).toBe(1);
        expect(resolve({ type: 'nib', ratio: 0 }).ratio).toBe(0.01);
        expect(resolve({ type: 'nib', angle: NaN }).angle).toBe(40);
        expect(resolve({ type: 'rough', passes: 2.6 }).passes).toBe(3);
        expect(resolve({ type: 'bristle', count: 1e6 }).count).toBe(200);
        expect(resolve({ type: 'stamp', flow: 4 }).flow).toBe(1);
        expect(resolve({ type: 'pattern', gap: -5 }).gap).toBe(-0.95);
    });

    it('reads a stamp grain as a name or an object', () => {
        expect(resolve({ type: 'stamp', grain: 'paper' }).grain).toEqual({ src: 'paper', scale: 1, depth: 1, anchor: 'paper' });
        expect(resolve({ type: 'stamp', grain: { src: 'canvas', anchor: 'tip', depth: 0.5 } }).grain).toEqual({ src: 'canvas', scale: 1, depth: 0.5, anchor: 'tip' });
    });

    it('wraps a bare path as one piece of artwork, and keeps pieces with their own fills', () => {
        expect(resolve({ type: 'stretch', shape: 'M0 0L1 0' }).shape).toEqual([{ data: 'M0 0L1 0', fill: null }]);
        const pieces = resolve({ type: 'pattern', shape: [{ data: 'M0 0L1 0', fill: '#f00' }, { data: 'M0 1L1 1' }] }).shape;
        expect(pieces).toHaveLength(2);
        expect(pieces[0].fill).toHaveLength(1);
        expect(pieces[1].fill).toBeNull();
    });

    it('lets a partial patch change one number of the brush it already has', () => {
        const prev = resolve({ type: 'rough', amplitude: 6, wavelength: 10, seed: 7 });
        const next = resolve({ amplitude: 2 }, prev);
        expect(next).toEqual({ ...prev, amplitude: 2 });
    });

    it('has nothing to patch without a previous brush, or of another type', () => {
        expect(resolve({ amplitude: 2 })).toBeNull();
        expect(resolve({ type: 'nib' }, resolve({ type: 'rough', amplitude: 9 }))).toEqual({ type: 'nib', angle: 40, ratio: 0.2 });
    });

    it('clears with null, and reads an unknown type as none', () => {
        expect(resolve(null, resolve({ type: 'nib' }))).toBeNull();
        expect(resolve(undefined)).toBeNull();
        expect(resolve({ type: 'bogus' })).toBeNull();
    });

    it('is idempotent on resolved values', () => {
        for (const type of ['nib', 'rough', 'stretch', 'pattern', 'scatter', 'stamp', 'bristle', 'wash', 'shader']) {
            const once = resolve({ type, source: 's', grain: type === 'stamp' ? 'paper' : undefined, shape: type === 'stretch' ? 'M0 0L1 1' : undefined });
            expect(resolve(once)).toEqual(once);
        }
    });

    it('limits a shader brush to four textures with a name and a src', () => {
        const b = resolve({ type: 'shader', source: 's', textures: [{ name: 'a', src: '1' }, { name: '', src: '2' }, ...'bcdef'.split('').map((n) => ({ name: n, src: n }))] });
        expect(b.textures).toHaveLength(4);
    });
});

describe('brushOps.lerp', () => {
    it('interpolates numbers of the same type', () => {
        const a = resolve({ type: 'nib', angle: 0, ratio: 0.2 });
        const b = resolve({ type: 'nib', angle: 90, ratio: 0.6 });
        expect(brushOps.lerp(a, b, 0.5)).toEqual({ type: 'nib', angle: 45, ratio: 0.4 });
    });

    it('snaps seeds, counts and a changed type at the midpoint', () => {
        const a = resolve({ type: 'rough', seed: 1, passes: 1 });
        const b = resolve({ type: 'rough', seed: 5, passes: 3 });
        expect((brushOps.lerp(a, b, 0.4) as any).seed).toBe(1);
        expect((brushOps.lerp(a, b, 0.6) as any).seed).toBe(5);
        expect((brushOps.lerp(a, b, 0.6) as any).passes).toBe(3);
        const n = resolve({ type: 'nib' });
        expect(brushOps.lerp(a, n, 0.4)).toBe(a);
        expect(brushOps.lerp(a, n, 0.5)).toBe(n);
        expect(brushOps.lerp(null, n, 0.2)).toBeNull();
        expect(brushOps.lerp(null, n, 0.8)).toBe(n);
    });

    it('snaps text and lists that are not numbers', () => {
        const a = resolve({ type: 'stamp', tip: 'round' });
        const b = resolve({ type: 'stamp', tip: 'soft' });
        expect((brushOps.lerp(a, b, 0.3) as any).tip).toBe('round');
        expect((brushOps.lerp(a, b, 0.7) as any).tip).toBe('soft');
    });
});

describe('brushSeed', () => {
    it('holds still without boil and steps on with it', () => {
        expect(brushSeed({ seed: 3, boil: 0 }, 9)).toBe(3);
        expect(brushSeed({ seed: 3, boil: 4 }, 0.1)).toBe(3);
        expect(brushSeed({ seed: 3, boil: 4 }, 0.25)).toBe(104);
        expect(brushSeed({ seed: 3, boil: 4 }, -1)).toBe(3);
    });
});

describe('Brushes', () => {
    it('builds the plain value a document stores', () => {
        expect(Brushes.nib({ angle: 10 })).toEqual({ type: 'nib', angle: 10 });
        expect(Brushes.stamp()).toEqual({ type: 'stamp' });
    });

    it('builds a shader brush from a pack, uniforms laid over values', () => {
        const pack = normalizeShaderPack({
            scope: 'brush', name: 'Ink', id: 'ink', source: 'fn brush(in: BrushIn) -> vec4f { return in.paint; }',
            properties: { amount: { kind: 'number', default: 2, inputs: { value: 'amount' } } },
            textures: [{ name: 'grain' }],
        });
        expect(pack.scope).toBe('brush');
        const brush = Brushes.shader(pack as never, { values: { amount: 5 }, uniforms: { extra: 1 }, textures: [{ name: 'grain', src: 'g.png' }] });
        expect(brush).toMatchObject({ type: 'shader', shaderId: 'ink', uniforms: { amount: 5, extra: 1 } });
        expect(Brushes.shader('src', { uniforms: { a: 1 } })).toEqual({ type: 'shader', source: 'src', uniforms: { a: 1 } });
    });

    it('refuses a pack of another scope', () => {
        const fill = normalizeShaderPack({ scope: 'fill', name: 'F', source: 'fn fill(in: FillIn) -> vec4f { return vec4f(0); }' });
        expect(() => Brushes.shader(fill as never)).toThrow(/scope "brush"/);
    });
});

describe('declareBrush', () => {
    const image = (src: string) => ({ src, width: 8, height: 8, sizeBytes: 0 });
    const catalog = new ManifestAssetCatalog({
        image: Object.fromEntries(['art.png', 'tip.png', 'paper.png', 'tex.png', 'piece.png'].map((src) => [src, image(src)])),
        video: {}, audio: {}, font: {},
    });
    function declared(prop: unknown): string[] {
        const scope = new AssetDeclaration(catalog);
        declareBrush(resolve(prop), scope);
        return [...scope.declarations.keys()].sort();
    }

    it('has built-in tips and grains needing nothing', () => {
        expect(STAMP_TIPS).toContain('round');
        expect(STAMP_GRAINS).toContain('paper');
        expect(declared({ type: 'stamp', tip: 'chalk', grain: 'canvas' })).toEqual([]);
        expect(declared({ type: 'nib' })).toEqual([]);
    });

    it('declares a stamp tip and grain that are images', () => {
        expect(declared({ type: 'stamp', tip: 'tip.png', grain: { src: 'paper.png' } })).toEqual(['paper.png', 'tip.png']);
    });

    it('declares stretch, pattern and scatter images and artwork fills', () => {
        for (const type of ['stretch', 'pattern', 'scatter']) expect(declared({ type, src: 'art.png' })).toEqual(['art.png']);
        expect(declared({ type: 'pattern', shape: [{ data: 'M0 0L1 0', fill: Fills.image('piece.png') }] })).toEqual(['piece.png']);
    });

    it('declares a shader brush\'s textures', () => {
        expect(declared({ type: 'shader', source: 's', textures: [{ name: 't', src: 'tex.png' }] })).toEqual(['tex.png']);
    });

    it('is reached through a node\'s strokes', () => {
        const node = new Rect({ stroke: { weight: 4, fill: '#000', brush: Brushes.stamp({ tip: 'tip.png' }) } });
        node.attach({ assets: catalog, context: ContextMap.EMPTY, time: 0 });
        const scope = new AssetDeclaration(catalog);
        declareTree(node, scope);
        expect([...scope.declarations.keys()]).toEqual(['tip.png']);
    });
});
