import { component3d, Graphics3D, type DataTexture3D, type MaterialLayer3D, Solid, Types } from '@motionscript/sdk';

/** Four bricks by eight rows, every other one shifted by half a brick, some darker than the others. */
const bricks = ((): DataTexture3D => {
    const size = 256, data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const row = y >> 5, across = (x + (row % 2) * 32) % size, brick = across >> 6;
        const joint = y % 32 < 3 || across % 64 < 3;
        const shade = 0.82 + 0.18 * (((brick * 37 + row * 59 + 11) % 17) / 16);
        const rgb = joint ? [176, 168, 156] : [172 * shade, 84 * shade, 62 * shade];
        rgb.forEach((v, c) => { data[(y * size + x) * 4 + c] = v; });
        data[(y * size + x) * 4 + 3] = 255;
    }
    return { data, width: size, height: size, wrapS: 'repeat', wrapT: 'repeat' };
})();

const { box, cylinder } = Solid;
const things = [
    box({ width: 0.9, height: 0.9, depth: 0.9 }).move([0, 0.45, 0]),
    box({ width: 1, height: 1, depth: 1 }).bevel(0.03).subtract(box({ width: 0.6, height: 0.6, depth: 0.4 }).move([0, 0, 0.5])).move([0, 0.5, 0]),
    cylinder({ radius: 0.42, height: 1.1, segments: 64 }).union(cylinder({ radius: 0.46, height: 0.07, segments: 64 }).array({ count: 3, step: [0, 0.4, 0], centered: true })).move([0, 0.55, 0]),
    cylinder({ radius: 0.38, height: 0.3, segments: 48 }).union(box({ width: 0.2, height: 0.3, depth: 0.17 }).move([0.41, 0, 0]).radial(9)).subtract(cylinder({ radius: 0.15, height: 1, segments: 48 })).rotate([90, 0, 0]).move([0, 0.5, 0]),
];

/** One painted metal on four shapes, that chips and gets dirty and dusty as it gets older, before a wall of bricks that doesn't show its repeat. */
export const WornThings = component3d({
    key: 'wornThings',
    state: { age: Types.number(1, { min: 0, max: 1 }) },
    render: (ctx, { age }) => {
        const layers: MaterialLayer3D[] = [
            { name: 'Dust', where: 'top', spread: 0.4, softness: 0.8, strength: 0.6 * age, changes: [{ slot: 'color', color: '#b8b0a3' }, { slot: 'roughness' }] },
            { name: 'Grime', where: 'creases', width: 0.08, spread: 0.8, strength: age, changes: [{ slot: 'color', color: '#3d342b', amount: 0.85 }, { slot: 'roughness', to: 0.95 }] },
            { name: 'Bare steel', where: 'edges', width: 0.04, spread: 0.45 * age, height: -0.0005, changes: [{ slot: 'color', color: '#a3a29e' }, { slot: 'metal' }, { slot: 'roughness', to: 0.35 }] },
        ];
        const g3 = new Graphics3D()
            .plane({ width: 24, height: 10, rotation: [-90, 0, 0], fill: '#77797c', roughness: 0.9 })
            .plane({ width: 24, height: 8, position: [0, 4, -2.2], fill: '#ffffff', roughness: 0.9, material: { maps: { color: bricks, size: 1, breakup: true, breakupGrid: 4 } } });
        things.forEach((thing, i) => g3.shape(thing, { fill: '#2f6a58', roughness: 0.45, material: { layers }, position: [(i - 1.5) * 1.45, 0, 0], rotation: [0, 28, 0] }));
        ctx.draw(g3);
    },
});
