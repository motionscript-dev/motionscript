import { component3d, Geo, Graphics3D, Solid, Types, type ScatterMask3D, type ScatterThing3D } from '@motionscript/sdk';
import { boulder } from './sculptures';

/** What the building of `RealOutdoor` stands on, which nothing grows through. */
const PAVED: ScatterMask3D = { any: [{ box: [0, 1], size: [22.2, 18.2] }, { box: [0, 20], size: [3.2, 20.2] }], outside: true };
const ground = Solid.plane({ width: 64, height: 64 }).rotate([-90, 0, 0]);
const pebble = Solid.sphere({ radius: 1, segments: [14, 9] }).displace({ noise: 'value', size: 1.1, amount: 0.25 }).scale([1, 0.6, 0.8]);
const GREENS = ['#55702f', '#6b8638', '#7d9145', '#4c682c', '#8f9a55'];
const leaf = Geo.buffer({
    position: [-0.03, 0.002, 0, 0, 0.007, 0.016, 0, 0.007, -0.016, 0.03, 0.001, 0, 0.045, 0.004, 0, 0.044, 0.002, 0.001],
    index: [0, 1, 2, 1, 3, 2, 3, 4, 5, 0, 2, 1, 1, 2, 3, 3, 5, 4],
    computeNormals: false, normal: [0, 1, 0, 0, 1, 0.1, 0, 1, -0.1, 0, 1, 0, 0, 1, 0, 0, 1, 0], staticData: true,
});

/** Grass, pebbles and fallen leaves on the ground around a house. */
export const ScatteredLawn = component3d({
    key: 'scatteredLawn',
    state: {
        blades: Types.number(20_000), pebbles: Types.number(500), leaves: Types.number(600),
        /** How many blades stand together. */
        tuft: Types.number(12), tall: Types.number(0.12), wide: Types.number(0.006),
        /** Only so far around a point. */
        near: Types.custom<readonly [number, number, number] | undefined>(undefined),
        grow: Types.number(1), wind: Types.number(0.3),
    },
    render: (ctx, s) => {
        const mask = [PAVED, ...(s.near ? [{ circle: [s.near[0], s.near[1]] as const, radius: s.near[2], soft: s.near[2] * 0.3 }] : [])];
        const g = new Graphics3D();
        const grass = Geo.grass({ blades: s.tuft, height: s.tall, width: s.wide, spread: s.tall * 0.6, bend: 0.6 });
        if (s.blades > 0) g.scatter({
            on: ground, mask, count: s.blades, things: { geometry: grass, fill: '#ffffff', roughness: 0.75 }, colors: GREENS, colorVariation: 0.25,
            size: [0.6, 1.2], tilt: 10, clumps: { amount: 0.3, size: 1.5 }, wind: s.wind, grow: s.grow,
        });
        if (s.pebbles > 0) g.scatter({
            on: ground, mask, count: s.pebbles, seed: 3, things: { geometry: pebble, fill: '#ffffff', roughness: 0.9 },
            colors: ['#8f897d', '#a39b8c', '#77736b'], colorVariation: 0.2, size: [0.02, 0.07], sink: 0.01, tilt: 25, spacing: 0.01,
        });
        if (s.leaves > 0) g.scatter({
            on: ground, mask, count: s.leaves, seed: 5, things: { geometry: leaf, fill: '#ffffff', roughness: 0.7 },
            colors: ['#a8622a', '#c08a35', '#7c4a24'], size: [0.8, 1.6], tilt: 35, sink: -0.02, clumps: 0.7,
        });
        ctx.draw(g);
    },
});

/** B3's rock, with grass where it is flat and stones on its slopes. */
export const ScatteredRock = component3d({
    key: 'scatteredRock',
    state: { density: Types.number(2600), grow: Types.number(1) },
    render: (ctx, s) => ctx.draw(new Graphics3D()
        .shape(boulder, { fill: '#8c857a', roughness: 0.95 })
        .scatter({
            on: boulder, things: { geometry: Geo.grass({ blades: 14, height: 0.05, width: 0.0022, spread: 0.02 }), fill: '#ffffff', roughness: 0.8 },
            colors: GREENS, colorVariation: 0.3, density: s.density, slope: 42, upright: 0.7, size: [0.5, 1.2], tilt: 12, clumps: { amount: 0.85, size: 0.25 }, grow: s.grow, wind: 0.2,
        })
        .scatter({
            on: boulder, things: { geometry: pebble, fill: '#ffffff', roughness: 0.95 }, colors: ['#7b756b', '#9a9386'], colorVariation: 0.2,
            density: 260, slope: [15, 70], size: [0.004, 0.016], spacing: 0.002, sink: 0.003, tilt: 30, seed: 2,
        })),
});

const tank = Solid.cylinder({ radius: 0.6, height: 1.6, segments: [96, 1] }).bevel(0.04);
const rivet = Solid.sphere({ radius: 0.022, segments: [20, 8], startLatitude: 0, latitudeSweep: 90 });

/** A tank with rivets around its seams. */
export const ScatteredRivets = component3d({
    key: 'scatteredRivets',
    state: { grow: Types.number(1) },
    render: (ctx, { grow }) => {
        const ring = (y: number) => Array.from({ length: 65 }, (_, i) => [0.6 * Math.cos(i * Math.PI / 32), y, 0.6 * Math.sin(i * Math.PI / 32)] as const);
        const paint = { fill: '#5c6f7a', metalness: 0.7, roughness: 0.4 };
        const g = new Graphics3D().shape(tank, paint);
        for (const y of [-0.6, 0, 0.6]) {
            g.shape(Solid.cylinder({ radius: 0.606, height: 0.1, segments: [96, 1] }), { ...paint, position: [0, y, 0] });
            for (const dy of [-0.03, 0.03]) g.scatter({ on: Solid.cylinder({ radius: 0.606, height: 0.1, segments: [96, 1] }).move([0, y, 0]), along: ring(y + dy), every: 0.08, things: { geometry: rivet, ...paint }, grow });
        }
        ctx.draw(g);
    },
});

const book = (width: number, height: number, depth: number) => Solid.box({ width, height, depth, cornerRadius: 0.004 });
const BOOKS: ScatterThing3D[] = [
    { geometry: book(0.03, 0.22, 0.15), share: 3 }, { geometry: book(0.045, 0.25, 0.17), share: 2 }, { geometry: book(0.02, 0.19, 0.13), share: 3 }, { geometry: book(0.06, 0.28, 0.19) },
].map((b) => ({ ...b, fill: '#ffffff', roughness: 0.75 }));

/** Shelves with books side by side. */
export const ScatteredBooks = component3d({
    key: 'scatteredBooks',
    render: (ctx) => {
        const wood = { fill: '#7a5636', roughness: 0.6 }, g = new Graphics3D();
        for (const x of [-0.82, 0.82]) g.box({ width: 0.04, height: 1.4, depth: 0.28, position: [x, 0.7, 0], ...wood });
        g.box({ width: 1.68, height: 1.4, depth: 0.02, position: [0, 0.7, -0.14], ...wood });
        for (let k = 0; k < 4; k++) g.box({ width: 1.6, height: 0.03, depth: 0.27, position: [0, 0.02 + k * 0.45, 0], ...wood });
        for (let k = 0; k < 3; k++) g.scatter({
            along: [[-0.79, 0.035 + k * 0.45, 0.01], [k === 1 ? 0.35 : 0.79, 0.035 + k * 0.45, 0.01]], spacing: 0.0015, seed: k + 1, things: BOOKS, size: [0.92, 1.15],
            colors: ['#8c2f2b', '#2e4a63', '#3f5d3a', '#c9b98f', '#4a3550', '#b0702c', '#22303a'], colorVariation: 0.25,
        });
        ctx.draw(g);
    },
});
