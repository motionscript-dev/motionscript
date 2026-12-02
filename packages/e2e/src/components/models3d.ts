import { component3d, Env, Geo, Graphics3D, Mat, Post, Types } from '@motionscript/sdk';

/** A row of spheres, mirror to matt, in a panorama that turns. */
export const PanoramaBalls = component3d({
    key: 'panoramaBalls',
    state: { turn: Types.number(0) },
    render: (ctx, s) => {
        ctx.environment(Env.image('room.hdr', { background: true, rotation: [0, s.turn, 0], blur: 0.15 }));
        const g3 = new Graphics3D();
        [0, 0.25, 0.5, 0.75, 1].forEach((roughness, i) => g3
            .sphere({ radius: 0.8, position: [-4 + i * 2, 0.9, 0], fill: '#ffffff', metalness: 1, roughness })
            .sphere({ radius: 0.8, position: [-4 + i * 2, -0.9, 0], fill: '#c0c0c0', roughness }));
        ctx.draw(g3);
    },
});

/** A glTF file: textures, a quantized and coloured box, cut-out copies, a skinned arm, a morph, a part of it as geometry. */
export const ModelKit = component3d({
    key: 'modelKit',
    state: { time: Types.number(0) },
    render: (ctx, s) => {
        ctx.environment(Env.studio());
        ctx.draw(new Graphics3D()
            .plane({ width: 30, height: 30, rotation: [-90, 0, 0], fill: '#d8d2c8', roughness: 1 })
            .model({ src: 'kit.glb', animation: [{ clip: 'Bend', time: s.time }, { clip: 'Twist', time: s.time, weight: 0.5 }], override: { wedge: Mat.physical({ color: '#8a5bc9', clearcoat: 1, roughness: 0.4 }) } })
            .mesh(Geo.model('kit.glb', { node: 'letterbox' }), Mat.standard({ color: '#4da58a', roughness: 0.5 }), { position: [5.2, 0.5, 0], rotation: [0, 30, 0] }));
    },
});

/** What the post passes have to work on. */
export const Blocks = component3d({
    key: 'blocks',
    render: (ctx) => {
        ctx.environment(Env.studio());
        const g3 = new Graphics3D().plane({ width: 30, height: 30, rotation: [-90, 0, 0], fill: '#d8d2c8', roughness: 1 });
        ['#c94f3d', '#e0b24a', '#4da58a', '#3d74c9', '#8a5bc9'].forEach((fill, i) => g3
            .box({ width: 1, height: 1, depth: 1, position: [-5 + i * 2, 0.5, 4 - i * 2.4], rotation: [0, i * 17, 0], fill, roughness: 0.7 })
            .sphere({ radius: 0.5, position: [-4 + i * 2, 0.5, 4 - i * 2.4], fill: '#f3efe6', roughness: 0.5 }));
        ctx.draw(g3.torus({ radius: 0.7, thickness: 0.22, position: [-5, 0.9, 1], fill: '#333333' }));
    },
});

export const BLOCKS_POST = [Post.ssao({ radius: 0.6, intensity: 1.2 }), Post.dof({ focus: 9, aperture: 0.04 }), Post.outline({ color: '#16324f', thickness: 3 })];
