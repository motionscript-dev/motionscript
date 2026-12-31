import { expect, it } from 'vitest';
import { scene } from '../commands/kit.js';

const shader = (scope: string) => ({ id: 'k/it', key: 'it', kind: 'shader', files: {}, payload: { scope, source: 'x', uniforms: {} } }) as unknown as Parameters<typeof scene>[0];
const nodes = [{ type: 'plane3d', props: { width: 3 }, wears: true }, { type: 'sphere3d' }];

it('lights and backs the scene of a sky with it', () => {
    const [, view, seen] = scene(shader('sky'), { view: { fov: 60, environment: { blur: 0.2 } } })!;
    expect(view.props).toMatchObject({ fov: 60, environment: { type: 'shader', source: 'x', background: true, blur: 0.2 } });
    expect(seen).toMatchObject({ type: 'box3d', parentId: 'view' });
});

it('puts a surface on the nodes of its still that wear it, and on a box without any', () => {
    const [, , plane, sphere] = scene(shader('surface'), { nodes })!;
    expect(plane).toMatchObject({ type: 'plane3d', props: { width: 3, surface: { source: 'x' } } });
    expect(sphere.props).not.toHaveProperty('surface');
    expect(scene(shader('surface'), {})![2]).toMatchObject({ type: 'box3d', props: { surface: { source: 'x' } } });
});
