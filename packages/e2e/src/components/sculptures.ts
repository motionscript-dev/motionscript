import { component3d, Graphics3D, Solid, Types } from '@motionscript/sdk';

/** One solid out of forms that flow into each other, with eyes and a nose of their own. Its chest is wider as it breathes in. */
export const SculptedCat = component3d({
    key: 'sculptedCat',
    state: { breath: Types.number(0, { min: 0, max: 1 }) },
    render: (ctx, { breath }) => {
        const cat = Solid.sculpt({
            symmetry: 'x', blend: 0.05,
            edits: [
                { op: 'tube', name: 'body', points: [[0, 0.17, -0.15], [0, 0.36, -0.1], [0, 0.53, 0.0], [0, 0.68, 0.04]], radius: [0.17, 0.165, 0.125, 0.085] },
                { op: 'sphere', name: 'chest', radius: [0.105 + 0.02 * breath, 0.16, 0.095 + 0.015 * breath], position: [0, 0.45, 0.055], rotation: [-12, 0, 0], blend: 0.08 },
                { op: 'sphere', name: 'thigh', radius: [0.078, 0.14, 0.15], position: [0.118, 0.16, -0.1], rotation: [-25, 8, 0], blend: 0.07 },
                { op: 'tube', name: 'front_leg', points: [[0.058, 0.41, 0.06], [0.066, 0.25, 0.105], [0.062, 0.1, 0.125], [0.062, 0.035, 0.135]], radius: [0.075, 0.045, 0.033, 0.034], blend: [0.07, 0.02] },
                { op: 'sphere', name: 'front_paw', radius: [0.042, 0.03, 0.055], position: [0.064, 0.028, 0.165], blend: 0.03 },
                { op: 'tube', name: 'hind_foot', points: [[0.155, 0.032, -0.08], [0.165, 0.03, 0.03], [0.165, 0.028, 0.095]], radius: [0.035, 0.036, 0.04], thickness: [0.03, 0.028, 0.028], facing: [0, 1, 0], blend: 0.03 },
                { op: 'tube', name: 'tail', once: true, points: [[0, 0.07, -0.28], [0.15, 0.045, -0.3], [0.26, 0.04, -0.17], [0.285, 0.04, 0.0], [0.235, 0.036, 0.13], [0.13, 0.034, 0.225]], radius: [0.05, 0.045, 0.04, 0.038, 0.034, 0.022], blend: [0.06, 0] },
                { op: 'group', name: 'head', position: [0, 0.785, 0.075], rotation: [4, 0, 0], blend: 0.05, edits: [
                    { op: 'sphere', name: 'skull', radius: [0.118, 0.105, 0.115] },
                    { op: 'sphere', name: 'cheek', radius: [0.06, 0.055, 0.06], position: [0.062, -0.035, 0.045], blend: 0.05 },
                    { op: 'sphere', name: 'muzzle', radius: [0.05, 0.036, 0.05], position: [0, -0.038, 0.09], blend: 0.035 },
                    { op: 'sphere', name: 'muzzle_pad', radius: [0.027, 0.023, 0.024], position: [0.019, -0.04, 0.128], blend: 0.008 },
                    { op: 'sphere', name: 'chin', radius: [0.024, 0.016, 0.02], position: [0, -0.068, 0.115], blend: 0.012 },
                    { op: 'tube', name: 'nose_bridge', points: [[0, 0.045, 0.085], [0, 0.005, 0.115], [0, -0.018, 0.13]], radius: [0.03, 0.022, 0.015], blend: 0.05 },
                    { op: 'sphere', name: 'nose', radius: [0.014, 0.009, 0.009], position: [0, -0.018, 0.146], blend: 0.004, part: 'nose' },
                    { op: 'tube', name: 'ear', points: [[0.068, 0.065, -0.005], [0.092, 0.135, 0.0], [0.106, 0.185, 0.005]], radius: [0.052, 0.032, 0.006], thickness: [0.03, 0.016, 0.005], facing: [0.35, 0, 1], blend: [0.03, 0] },
                    { op: 'tube', name: 'ear_hollow', mode: 'carve', points: [[0.074, 0.075, 0.035], [0.095, 0.132, 0.022], [0.105, 0.168, 0.012]], radius: [0.032, 0.02, 0.004], thickness: [0.026, 0.015, 0.004], facing: [0.35, 0, 1], blend: 0.006 },
                    { op: 'sphere', name: 'eye_socket', mode: 'carve', radius: [0.032, 0.022, 0.018], position: [0.049, 0.012, 0.01], rotation: [0, 0, 16], onto: 'front', blend: 0.02 },
                    { op: 'sphere', name: 'eye', radius: [0.025, 0.019, 0.016], position: [0.048, 0.012, -0.006], rotation: [0, 22, 16], onto: 'front', blend: 0, part: 'eye' },
                    { op: 'tube', name: 'upper_lid', points: [[0.024, 0.004, -0.001], [0.04, 0.025, -0.001], [0.06, 0.031, -0.001], [0.077, 0.022, -0.002]], radius: [0.005, 0.008, 0.008, 0.005], onto: 'front', blend: 0.01 },
                ] },
                { op: 'inflate', name: 'shoulder_blade', position: [0.1, 0.47, -0.02], radius: [0.1, 0.13, 0.09], amount: 0.012 },
                { op: 'inflate', name: 'flank_hollow', position: [0.15, 0.3, 0.02], radius: [0.09, 0.09, 0.09], amount: -0.01 },
                { op: 'crease', name: 'mouth', points: [[0, 0.732, 0], [0.018, 0.722, 0], [0.038, 0.727, 0]], radius: 0.008, depth: 0.006, onto: 'front' },
                { op: 'crease', name: 'toe', points: [[0.054, 0.05, 0], [0.053, 0.008, 0]], radius: 0.009, depth: 0.008, onto: 'front' },
                { op: 'crease', name: 'toe', points: [[0.076, 0.05, 0], [0.077, 0.008, 0]], radius: 0.009, depth: 0.008, onto: 'front' },
                { op: 'flatten', name: 'ground', position: [0, 0, 0], radius: [0.6, 0.05, 0.6], facing: [0, -1, 0], soft: 0.1 },
            ],
        });
        ctx.draw(new Graphics3D().shape(cat, { fill: '#a8703f', metalness: 1, roughness: 0.36, parts: { eye: { fill: '#e8dcc0', metalness: 0, roughness: 0.2 }, nose: { fill: '#3a2418' } } }));
    },
});

export const boulder = Solid.sculpt({
    edits: [
        { op: 'sphere', name: 'mass', radius: [0.54, 0.38, 0.42], position: [0, 0.24, 0] },
        { op: 'sphere', name: 'shoulder', radius: [0.32, 0.32, 0.3], position: [0.24, 0.38, -0.06], blend: 0.15 },
        { op: 'sphere', name: 'foot', radius: [0.28, 0.18, 0.26], position: [-0.38, 0.1, 0.16], blend: 0.1 },
        { op: 'noise', name: 'lumps', size: 0.5, amount: 0.06, octaves: 2, seed: 4 },
        { op: 'flatten', name: 'front_face', position: [-0.1, 0.3, 0.3], radius: 2, facing: [-0.25, 0.3, 1], blend: 0.05 },
        { op: 'flatten', name: 'front_corner', position: [0.32, 0.3, 0.24], radius: 2, facing: [0.75, 0.1, 1], blend: 0.03 },
        { op: 'flatten', name: 'right_face', position: [0.44, 0.35, 0.05], radius: 2, facing: [1, 0.35, 0.15], blend: 0.04 },
        { op: 'flatten', name: 'top', position: [0.18, 0.6, 0], radius: 2, facing: [-0.12, 1, 0.22], blend: 0.04 },
        { op: 'flatten', name: 'top_left', position: [-0.22, 0.46, 0], radius: 2, facing: [-0.65, 1, 0.05], blend: 0.05 },
        { op: 'flatten', name: 'back', position: [0, 0.3, -0.3], radius: 2, facing: [0.15, 0.2, -1], blend: 0.05 },
        { op: 'flatten', name: 'back_left', position: [-0.34, 0.3, -0.18], radius: 2, facing: [-1, 0.4, -0.75], blend: 0.05 },
        { op: 'flatten', name: 'broken_off', position: [0.3, 0.52, 0.2], radius: 0.24, facing: [0.55, 0.75, 0.8], soft: 0.4, blend: 0.01 },
        { op: 'noise', name: 'chips', noise: 'cellular', size: 0.22, amount: 0.02, octaves: 2, seed: 9 },
        { op: 'crease', name: 'crack', points: [[-0.1, 0.66, 0], [-0.03, 0.5, 0], [-0.07, 0.34, 0], [0.04, 0.2, 0], [0.02, 0.02, 0]], radius: [0.03, 0.04, 0.03, 0.024, 0.01], depth: 0.045, onto: 'front' },
        { op: 'crease', name: 'crack', points: [[-0.04, 0.44, 0], [0.1, 0.38, 0], [0.18, 0.41, 0], [0.3, 0.37, 0]], radius: [0.03, 0.026, 0.02, 0.008], depth: 0.03, onto: 'front' },
        { op: 'crease', name: 'crack', points: [[-0.1, 0, 0.25], [0.02, 0, 0.08], [-0.02, 0, -0.1], [0.09, 0, -0.26]], radius: [0.03, 0.04, 0.03, 0.012], depth: 0.04, onto: 'top' },
        { op: 'groove', name: 'layer', points: [[-0.7, 0.215, 0], [-0.2, 0.235, 0], [0.2, 0.225, 0], [0.7, 0.25, 0]], radius: 0.035, depth: 0.014, onto: 'front' },
        { op: 'groove', name: 'layer', points: [[-0.7, 0.33, 0], [-0.2, 0.345, 0], [0.2, 0.34, 0], [0.7, 0.36, 0]], radius: 0.028, depth: 0.01, onto: 'front' },
        { op: 'groove', name: 'washed_out', points: [[-0.8, 0.085, 0], [-0.2, 0.07, 0], [0.2, 0.08, 0], [0.8, 0.075, 0]], radius: 0.075, depth: 0.035, onto: 'front' },
        { op: 'noise', name: 'grain', noise: 'ridged', size: 0.08, amount: 0.009, octaves: 4, seed: 2 },
        { op: 'box', name: 'ground', mode: 'carve', width: 3, height: 1, depth: 3, position: [0, -0.5, 0] },
    ],
});

/** Broken flat on its sides, then worn. */
export const SculptedBoulder = component3d({
    key: 'sculptedBoulder',
    state: {},
    render: (ctx) => ctx.draw(new Graphics3D().shape(boulder, { fill: '#8c857a', roughness: 0.95 })),
});
