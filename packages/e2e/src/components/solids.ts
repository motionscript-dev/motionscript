import { component3d, Graphics3D, Solid, Types } from '@motionscript/sdk';
import { BRICKS, GRAIN, WEAVE } from './material-pictures';

/** As tall as its `floors`: bays of windows cut into each wall, a door, a cornice and balconies. */
export const SolidBuilding = component3d({
    key: 'solidBuilding',
    state: { floors: Types.number(4, { min: 1, max: 40 }) },
    render: (ctx, { floors }) => {
        const storey = 3, width = 12, depth = 9, base = 0.6;
        const n = Math.max(1, Math.round(floors));
        const height = n * storey;

        // `rows` storeys of `count` things beside each other, the lowest at the height of a window.
        const bays = (thing: Solid, count: number, rows: number) => thing
            .array({ count, step: [2.2, 0, 0], centered: true, join: false })
            .array({ count: rows, step: [0, storey, 0], join: false });
        // On the front and the back, where the middle one of the ground floor is the door, and on both sides.
        const everywhere = (thing: Solid, inset: number) => Solid.group(
            bays(thing, 5, n - 1).move([0, storey, 0]),
            bays(thing, 2, 1).move([3.3, 0, 0]).mirror('x'),
        ).move([0, base + 1.6, depth / 2 - inset]).mirror('z').group(
            bays(thing, 3, n).rotate([0, 90, 0]).move([width / 2 - inset, base + 1.6, 0]).mirror('x'),
        );
        const opening = Solid.box({ width: 1.3, height: 1.7, depth: 1, part: 'reveal' });
        const window = Solid.group(
            Solid.box({ width: 1.3, height: 1.7, depth: 0.05, part: 'glass' }),
            Solid.box({ width: 1.3, height: 1.7, depth: 0.12, part: 'frame' })
                .subtract(Solid.box({ width: 0.54, height: 1.54, depth: 1 }).array({ count: 2, step: [0.62, 0, 0], centered: true })),
        );
        const door = Solid.box({ width: 1.6, height: 2.3, depth: 1, part: 'reveal' });

        const walls = Solid.box({ width, height, depth, position: [0, base + height / 2, 0], part: 'brick' })
            .subtract(everywhere(opening, 0), door.move([0, base + 1.15, depth / 2]).mirror('z'))
            .bevel({ width: 0.03, segments: 1 });
        const cornice = Solid.sweep({
            path: [[0, 0], [0.5, 0.35], [0.5, 0.6], [0, 0.6]],
            points: [[-width / 2, 0, depth / 2], [width / 2, 0, depth / 2], [width / 2, 0, -depth / 2], [-width / 2, 0, -depth / 2]],
            closed: true, upright: true, part: 'stone',
        });
        const balcony = Solid.group(
            Solid.box({ width: 2, height: 0.14, depth: 0.9, part: 'stone' }),
            Solid.box({ width: 0.04, height: 0.8, depth: 0.04 }).array({ count: 10, step: [0.21, 0, 0], centered: true, join: false }).move([0, 0.45, 0.4]).part('iron'),
            Solid.box({ width: 2, height: 0.05, depth: 0.06, position: [0, 0.87, 0.4], part: 'iron' }),
        );

        const building = Solid.group(
            Solid.box({ width: width + 0.6, height: base, depth: depth + 0.6, position: [0, base / 2, 0], part: 'stone' }).bevel(0.05),
            walls,
            everywhere(window, 0.35),
            Solid.box({ width: 1.6, height: 2.3, depth: 0.1, part: 'door' }).inset({ width: 0.2, depth: 0.04, facing: [0, 0, 1] })
                .move([0, base + 1.15, depth / 2 - 0.4]).mirror('z'),
            cornice.move([0, base + height, 0]),
            n > 1 && balcony.array({ count: n - 1, step: [0, storey, 0], join: false }).move([-4.4, base + storey + 0.65, depth / 2 + 0.45]),
        );
        ctx.draw(new Graphics3D().shape(building, {
            fill: '#cfc6b4', roughness: 0.9,
            parts: {
                brick: { maps: { ...BRICKS, size: [1, 0.6] } },
                stone: { fill: '#d8cfbd' },
                reveal: { fill: '#7e3d2b' },
                frame: { fill: '#f3f1ea', roughness: 0.5 },
                glass: { fill: '#22323c', roughness: 0.05, coat: {} },
                iron: { fill: '#22252a', roughness: 0.5, metalness: 0.8 },
                door: { fill: '#26483c', roughness: 0.6, coat: { roughness: 0.15 } },
            },
        }));
    },
});

/** A turned glass bottle with a label pressed in and a screw cap. */
export const SolidBottle = component3d({
    key: 'solidBottle',
    render: (ctx) => {
        const outside: [number, number][] = [[0, 0], [0.42, 0], [0.42, 0], [0.5, 0.1], [0.5, 0.2], [0.5, 1.1], [0.5, 1.2], [0.42, 1.5], [0.17, 1.85], [0.16, 2.3], [0.16, 2.3], [0, 2.3]];
        const glass = Solid.lathe({ points: outside, smooth: true, segments: 64, part: 'glass' })
            .shell({ thickness: 0.04 })
            .subtract(Solid.cylinder({ radius: 0.1, height: 0.4, position: [0, 2.3, 0] }));
        const label = Solid.cylinder({ radius: 0.512, height: 0.7, segments: 64, position: [0, 0.65, 0], capped: false, part: 'label' });
        const ridge = Solid.box({ width: 0.03, height: 0.24, depth: 0.03, position: [0.21, 0, 0] });
        const cap = Solid.cylinder({ radius: 0.21, height: 0.26 }).bevel(0.02)
            .union(ridge.radial({ count: 28 }))
            .move([0, 2.36, 0])
            .part('cap');
        ctx.draw(new Graphics3D().shape(Solid.group(glass, label, cap), {
            fill: '#c23b2e', roughness: 0.4, material: { coat: { roughness: 0.1 } },
            parts: {
                glass: { fill: '#8fc9a4', roughness: 0.05, glass: { amount: 0.9, thickness: 0.05 } },
                label: { fill: '#f4ead2', roughness: 0.8, coat: { amount: 0 } },
            },
        }));
    },
});

/** A wooden chair with splayed legs and a cushion. */
export const SolidChair = component3d({
    key: 'solidChair',
    render: (ctx) => {
        const leg = Solid.cylinder({ radius: [0.05, 0.03], height: 0.92 }).rotate([-6, 0, 6]).move([0.4, 0.44, 0.38]);
        const seat = Solid.box({ width: 1, height: 0.08, depth: 0.96, position: [0, 0.92, 0] }).bevel(0.03);
        const slat = Solid.box({ width: 0.09, height: 0.8, depth: 0.03 });
        const back = Solid.group(
            slat.array({ count: 5, step: [0.18, 0, 0], centered: true }).move([0, 1.36, 0]),
            Solid.box({ width: 0.14, height: 1, depth: 0.06 }).rotate([0, 0, 90]).move([0, 1.8, 0]).bevel(0.025),
        ).bend({ axis: 'x', towards: 'z', angle: -35 }).rotate([-8, 0, 0]).move([0, 0, -0.42]);
        const cushion = Solid.box({ width: 0.9, height: 0.14, depth: 0.86, segments: [3, 1, 3] }).subdivide(3).move([0, 1.02, 0.02]).part('cushion');
        const chair = Solid.group(leg.mirror('x').mirror('z'), seat, back).part('wood');
        ctx.draw(new Graphics3D().shape(Solid.group(chair, cushion), {
            roughness: 0.6, material: { maps: { color: GRAIN, size: 0.5, rotation: 90 }, coat: { amount: 0.6, roughness: 0.25 } },
            parts: {
                cushion: { fill: '#2f5d62', roughness: 0.95, maps: { color: undefined, normal: WEAVE, size: 0.04 }, coat: { amount: 0 }, sheen: { amount: 0.3, color: '#8fc4c4' } },
            },
        }));
    },
});

/** A phone: a rounded body, a screen set into it, a camera plate, buttons and a port. */
export const SolidPhone = component3d({
    key: 'solidPhone',
    render: (ctx) => {
        const outline = (inset: number) => ({ rect: [1.5 - inset * 2, 3.1 - inset * 2] as const, cornerRadius: 0.24 - inset });
        const slab = (inset: number, depth: number, part: string) => Solid.extrude({ path: outline(inset), depth, part }).move([0, 0, -depth / 2]);
        const lens = Solid.cylinder({ radius: 0.15, height: 0.1, part: 'plate' }).bevel(0.02)
            .subtract(Solid.cylinder({ radius: 0.11, height: 0.1, position: [0, 0.06, 0], part: 'lens' }))
            .rotate([-90, 0, 0]);
        const phone = slab(0, 0.18, 'body')
            .bevel({ width: 0.04, segments: 4 })
            .subtract(
                slab(0.05, 0.1, 'body').move([0, 0, 0.12]),
                Solid.capsule({ radius: 0.03, height: 0.18 }).rotate([0, 0, 90]).move([0, -1.55, 0]).part('dark'),
                Solid.cylinder({ radius: 0.012, height: 0.2 }).array({ count: 6, step: [0.05, 0, 0] }).move([0.25, -1.55, 0]).part('dark'),
            )
            .group(
                slab(0.055, 0.02, 'screen').move([0, 0, 0.075]),
                Solid.extrude({ path: { rect: [0.62, 0.62], cornerRadius: 0.15 }, depth: 0.05, part: 'plate' }).bevel(0.015).move([0.38, 1.15, -0.13]),
                lens.move([0.24, 1.29, -0.16]),
                lens.move([0.52, 1.01, -0.16]),
                Solid.box({ width: 0.03, height: 0.3, depth: 0.07, part: 'body' }).bevel(0.01).array({ count: 2, step: [0, 0.42, 0] }).move([-0.76, 0.35, 0]),
            );
        ctx.draw(new Graphics3D().shape(phone, {
            fill: '#8b93a1', metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.6, angle: 90 } },
            parts: {
                screen: { fill: '#1b2a6b', roughness: 0.05, metalness: 0, brushed: { amount: 0 } },
                plate: { fill: '#6d7482' },
                lens: { fill: '#05070c', roughness: 0.02, metalness: 0, brushed: { amount: 0 }, film: { thickness: 320 } },
                dark: { fill: '#111318', metalness: 0, brushed: { amount: 0 } },
            },
        }));
    },
});

/** A gear with a hub, a keyway and holes to save weight. */
export const SolidGear = component3d({
    key: 'solidGear',
    state: { teeth: Types.number(18, { min: 6, max: 60 }) },
    render: (ctx, { teeth }) => {
        const n = Math.round(teeth), pitch = (2 * Math.PI) / n;
        const tooth = Solid.extrude({ path: [[-pitch * 0.32, -0.1], [pitch * 0.32, -0.1], [pitch * 0.16, 0.2], [-pitch * 0.16, 0.2]], depth: 0.3 })
            .move([0, 1, -0.15])
            .radial({ count: n, axis: 'z' });
        const round = (radius: number, height: number) => Solid.cylinder({ radius, height, segments: 72 }).rotate([90, 0, 0]);
        const gear = round(1, 0.3)
            .union(tooth, round(0.36, 0.5))
            .subtract(
                round(0.17, 1).union(Solid.box({ width: 0.1, height: 0.12, depth: 1, position: [0, 0.18, 0] })).part('bore'),
                round(0.15, 1).move([0, 0.65, 0]).radial({ count: 6, axis: 'z' }).part('bore'),
            )
            .bevel(0.02);
        ctx.draw(new Graphics3D().shape(gear, {
            fill: '#c9a35a', metalness: 1, roughness: 0.35,
            parts: { bore: { fill: '#8a6a30' } },
        }));
    },
});

/** A brass plate with its letters cut in, and two screws. */
export const SolidNamePlate = component3d({
    key: 'solidNamePlate',
    state: { text: Types.text('ADA B.') },
    render: (ctx, { text }) => {
        const plate = Solid.box({ width: 3, height: 1, depth: 0.12, part: 'brass' }).bevel(0.03);
        const letters = Solid.extrude({ path: { text, fontSize: 0.62, fontFamily: 'Inter', fontWeight: 700 }, depth: 0.2, part: 'paint' }).move([0, 0, 0.03]);
        const screw = Solid.sphere({ radius: 0.09, scale: [1, 1, 0.4] })
            .subtract(Solid.box({ width: 0.3, height: 0.02, depth: 0.05, position: [0, 0, 0.03] }).rotate([0, 0, 35]))
            .move([1.33, 0, 0.06])
            .part('steel');
        ctx.draw(new Graphics3D().shape(plate.subtract(letters).group(screw.mirror('x')), {
            fill: '#d2a84f', metalness: 1, roughness: 0.32, material: { brushed: { amount: 0.6, angle: 90 } },
            parts: {
                paint: { fill: '#1b1b1e', metalness: 0, roughness: 0.7, brushed: { amount: 0 }, coat: { roughness: 0.1 } },
                steel: { fill: '#b9bec4', roughness: 0.25, brushed: { amount: 0 } },
            },
        }));
    },
});

/** A flask that opens: `cut` is where the plane that opens it stands, from its right side to its left. */
export const SolidFlask = component3d({
    key: 'solidFlask',
    state: { cut: Types.number(0, { min: -1.2, max: 1.2 }) },
    render: (ctx, { cut }) => {
        const shell = Solid.cylinder({ radius: 0.9, height: 2.6, segments: 64 }).bevel({ width: 0.12, segments: 4 }).shell({ thickness: 0.08 }).part('steel');
        const liner = Solid.cylinder({ radius: 0.68, height: 2.3, segments: 64 }).bevel({ width: 0.1, segments: 4 }).shell({ thickness: 0.06 }).part('liner');
        const neck = Solid.cylinder({ radius: 0.42, height: 0.5, position: [0, 1.4, 0] });
        const bore = Solid.cylinder({ radius: 0.34, height: 1, position: [0, 1.4, 0] });
        const cap = Solid.cylinder({ radius: 0.55, height: 0.5, position: [0, 1.62, 0] }).bevel(0.06).subtract(Solid.cylinder({ radius: 0.44, height: 0.4, position: [0, 1.5, 0] })).part('cap');
        const flask = Solid.group(shell.union(neck.part('steel')).subtract(bore), liner.subtract(bore), cap).cutaway({ axis: 'x', at: cut });
        ctx.draw(new Graphics3D().shape(flask, {
            roughness: 0.35, metalness: 1,
            parts: {
                steel: { fill: '#2f6f8f', metalness: 0.4, roughness: 0.5, coat: { roughness: 0.12 } },
                liner: { fill: '#c7ccd1', roughness: 0.2 },
                cap: { fill: '#1f2328', metalness: 0, roughness: 0.6 },
                cut: { fill: '#e8792b', metalness: 0, roughness: 0.8 },
            },
        }));
    },
});
