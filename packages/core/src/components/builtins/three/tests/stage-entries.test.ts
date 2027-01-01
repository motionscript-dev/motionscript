import { Solid } from '@/render3d/solid/solid';
import { describe, expect, it } from 'vitest';
import { Canvas3D as Canvas3DComponent } from "@/components/builtins/three/canvas3d";
import { Box3D, Model3D } from "@/components/builtins/three/three";
import { environmentData, environmentToFrame, lerpEnvironment, resolveEnvironment, type EnvironmentEntryValue3D } from "@/components/modules/environment3d";
import { STUDIO_LAYOUTS } from "@/render3d/studio";
import { fogToFrame, type FogEntryValue3D } from "@/components/modules/fog3d";
import { indirectToFrame } from "@/components/modules/indirect3d";
import { postToFrame } from "@/components/modules/post3d";
import { parseColor } from '@/attributes/shape/fill/color/parser';
import { Post } from '@/render3d/builders';
import { Graphics3D, resolveMaterialShorthand3D } from '@/render3d/graphics3d';
import type { PostEffect3D } from '@/render3d/scene-settings';
import { looksOf3D } from '@/render3d/looks';
import { resolveLitMaterial3D } from '@/render3d/material-lit';
import { Scene3D } from '@/render3d/scene3d';
import { forEachTexture3D } from '@/render3d/walk';

type Canvas3D = Canvas3DComponent & { _scene3D(): Scene3D };
const scene = (props: Record<string, unknown>, children = [new Box3D()]) =>
    (new (Canvas3DComponent as unknown as new (p: object) => Canvas3D)({ ...props, children }))._scene3D();

const AIR = 'fn medium(in: VolumeIn) -> Medium { return new_medium(in); }';
const SKY = 'fn sky(dir: vec3f) -> vec3f { return dir; }';

describe('fog', () => {
    it('is an object of a kind, and says so to a colour', () => {
        expect(() => scene({ fog: '#ff0000' })).toThrow(/`fog`: it is an object with a `type`/);
        expect(scene({}).fogDescriptor()).toBeNull();
    });

    it('thickens over a distance, or by a density, and follows how far off the scene is', () => {
        expect(scene({ fog: { type: 'distance', color: '#ff0000' } }).fogDescriptor()).toEqual({ type: 'distance', color: parseColor('#ff0000'), near: 8, far: 32 });
        expect(scene({ distance: 80, fog: { type: 'distance' } }).fogDescriptor()).toMatchObject({ near: 80, far: 320 });
        expect(scene({ fog: { type: 'thick', color: '#ff0000', density: 0.2 } }).fogDescriptor()).toEqual({ type: 'thick', color: parseColor('#ff0000'), density: 0.2 });
        expect(scene({ fog: { type: 'thick', density: 0 } }).fogDescriptor()).toBeNull();
    });

    it('takes the background where it names no colour', () => {
        expect(scene({ fill: '#00ff00', fog: { type: 'thick' } }).fogDescriptor()).toEqual({ type: 'thick', color: parseColor('#00ff00'), density: expect.closeTo(0.0504, 4) });
    });

    it('is a volume with a source, and nothing without one', () => {
        const fog = scene({ fog: { type: 'volume', source: AIR, uniforms: { amount: 2 }, textures: [{ name: 'noise', src: 'n.png' }] } }).fogDescriptor();
        expect(fog).toMatchObject({ type: 'volume', steps: 48, source: AIR, language: 'wgsl', uniforms: { amount: 2 }, textures: { noise: 'n.png' } });
        expect(scene({ fog: { type: 'volume', source: ' ' } }).fogDescriptor()).toBeNull();
    });

    it('moves only the fields given, and only those its kind has', () => {
        const fog: FogEntryValue3D = { type: 'distance', near: 0, far: 10 };
        expect(fogToFrame(fog, { far: 30, density: 4 }, 0.5)).toMatchObject({ type: 'distance', near: 0, far: 20 });
        expect(fogToFrame(null, { far: 30 }, 0.5)).toBeNull();
    });
});

describe('lighting', () => {
    it('is the scene\'s for what says none of its own, and a value of a kind', () => {
        const lighting = { type: 'toon', ramp: 'bands.png' };
        const stage = scene({ lighting }, [new Box3D(), new Box3D({ lighting: { type: 'unlit' } } as never)]);
        expect(stage.lightingDescriptor()).toEqual(lighting);
        const drawn = stage.ops().flatMap((op) => (op.kind === 'mesh' ? [resolveLitMaterial3D(op.material as never, stage.lightingDescriptor()).lighting.type] : []));
        expect(drawn).toEqual(['toon', 'unlit']);
        expect(scene({}).lightingDescriptor()).toBeNull();
        expect(() => scene({ lighting: 'toon' })).toThrow(/`lighting`: it is a lighting and its settings, not "toon": write `Lighting.realistic\(\)`/);
    });

    it('asks for its ramp, and turns the light all around off where nothing is lit', () => {
        const stage = scene({ lighting: { type: 'toon', ramp: 'bands.png' } }, [new Box3D()]);
        const textures: unknown[] = [];
        forEachTexture3D(stage, (texture) => textures.push(texture));
        expect(textures).toEqual(['bands.png']);
        expect(stage.indirectSettings()).toBeNull();
        expect(looksOf3D(stage).find((look) => look.kind === 'mesh')).toMatchObject({ material: { lighting: { type: 'toon' } } });
    });
});

describe('indirect light', () => {
    it('is on unless turned off, or where colours are to stay as written', () => {
        expect(scene({}).indirectSettings()).toEqual({});
        expect(scene({ indirect: false }).indirectSettings()).toBeNull();
        expect(scene({ tone: null }).indirectSettings()).toBeNull();
        expect(scene({ tone: null, indirect: true }).indirectSettings()).not.toBeNull();
        for (const type of ['toon', 'unlit'] as const) {
            const flat = () => new Box3D({ material: { lighting: { type } } } as never);
            expect(scene({}, [flat()]).indirectSettings(), type).toBeNull();
            expect(scene({}, [flat(), new Box3D()]).indirectSettings(), type).not.toBeNull();
        }
    });

    it('takes its settings', () => {
        expect(scene({ indirect: { reach: 0.4, bounce: 0 } }).indirectSettings()).toMatchObject({ reach: 0.4, bounce: 0 });
    });

    it('moves only the fields given, and comes up from nothing', () => {
        expect(indirectToFrame({ strength: 1, reach: 0.4, bounce: 1 }, { reach: 0.8 }, 0.5)).toEqual({ strength: 1, reach: expect.closeTo(0.6, 9), bounce: 1 });
        expect(indirectToFrame(false, { strength: 1 }, 0.5)).toMatchObject({ strength: 0.5 });
        expect(indirectToFrame(true, { bounce: 0 }, 1)).toMatchObject({ bounce: 0 });
    });

    it('goes evenly from the reach it has by itself to one that is written, and to none', () => {
        const from = scene({ indirect: true }).indirectSettings()!;
        expect(indirectToFrame(from, { reach: 0.4 }, 0.25)).toMatchObject({ reach: expect.closeTo(0.1, 9), ownReach: expect.closeTo(0.75, 9) });
        // Whatever else moves on from there leaves it at that.
        const between = { reach: 0.1, ownReach: 0.75 };
        expect(indirectToFrame(between, { bounce: 0 }, 1)).toMatchObject({ reach: 0.1, ownReach: 0.75, bounce: 0 });
        expect(scene({ indirect: indirectToFrame(from, { reach: 0 }, 0.5) }).indirectSettings()).toMatchObject({ reach: 0, ownReach: 0.5 });
        expect(scene({ indirect: { reach: 0 } }).indirectSettings()).toMatchObject({ reach: 0 });
    });
});

describe('environment', () => {
    it('is the product studio while unset, which dims beside lights of the scene and stays as given where it states its strength', () => {
        const lights = [{ type: 'sun' }];
        const strength = (props: Record<string, unknown>) => scene(props).environmentDescriptor()?.intensity;
        expect(scene({}).environmentDescriptor()).toEqual({ studio: STUDIO_LAYOUTS.product, intensity: 1, background: false, blur: 0 });
        expect(strength({ lights })).toBeCloseTo(0.35, 9);
        expect(strength({ lights, environment: { type: 'studio', layout: 'rim' } })).toBeCloseTo(0.35, 9);
        expect(strength({ lights, environment: { type: 'studio', intensity: 1 } })).toBe(1);
        expect(strength({ lights, environment: { type: 'image', src: 'sky.hdr' } })).toBe(1);
        expect(scene({ environment: null }).environmentDescriptor()).toBeNull();
        expect(() => scene({ environment: [{ type: 'image', src: 'sky.hdr' }] })).toThrow(/`environment`: it is an object with a `type`/);
    });

    it('gives way by as much as the scene\'s own lights bring, and its shadow four times as fast', () => {
        const left = (...lights: object[]) => {
            const { intensity, shadow = 1 } = scene({ lights }).environmentDescriptor()!;
            return [(1 - intensity!) / 0.65, 1 - shadow];
        };
        const close = (seen: number[], want: number[]) => seen.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 6));
        close(left({ type: 'sun', intensity: 0 }), [0, 0]);
        close(left({ type: 'sun', intensity: 0.1 }), [0.1, 0.4]);
        close(left({ type: 'sun', intensity: 0.1 }, { type: 'spot', intensity: 0.05 }), [0.15, 0.6]);
        close(left({ type: 'sun', intensity: 0.25 }), [0.25, 1]);
        close(left({ type: 'sun', intensity: 4 }), [1, 1]);
        // What casts nothing leaves the studio's shadow.
        close(left({ type: 'ambient', intensity: 0.4 }), [0.4, 0]);
        close(left({ type: 'softBox', intensity: 0.2 }), [0.2, 0.8]);
        close(left({ type: 'sun', intensity: 0.4, shadow: false }), [0.4, 0]);
        // A lamp is measured at what the stage is of, and a dark light brings little.
        close(left({ type: 'lamp', intensity: 0.4, position: [0, 0, 2] }), [0.1, 0.4]);
        expect(left({ type: 'sun', color: '#0000ff' })[0]).toBeLessThan(0.1);
    });

    it('is the studio, a picture or a sky, with its light, turn and background', () => {
        expect(scene({ environment: { type: 'studio', intensity: 0.5 } }).environmentDescriptor()).toEqual({ studio: STUDIO_LAYOUTS.product, intensity: 0.5, background: false, blur: 0 });
        expect(scene({ environment: { type: 'image', src: 'sky.hdr', rotation: 90, background: true, blur: 0.2 } }).environmentDescriptor())
            .toEqual({ src: 'sky.hdr', intensity: 1, rotation: [0, 90, 0], background: true, blur: 0.2 });
        expect(scene({ environment: { type: 'shader', source: SKY, uniforms: { haze: [1, 0, 0] } } }).environmentDescriptor())
            .toMatchObject({ shader: { source: SKY, uniforms: { haze: [1, 0, 0] } }, intensity: 1 });
        expect(scene({ environment: { type: 'image' } }).environmentDescriptor()).toBeNull();
    });

    it('is drawn behind a stage with nothing in it', () => {
        expect(scene({ environment: { type: 'studio', background: true } }, []).isEmpty()).toBe(false);
        expect(scene({ environment: { type: 'studio' } }, []).isEmpty()).toBe(true);
    });

    it('names a studio layout, changes parts of it, and takes the sun out of a picture', () => {
        const panels = [{ position: [0, 4, 0] as const, width: 2, height: 1 }];
        expect(scene({ environment: { type: 'studio', layout: 'rim', floor: '#ffffff' } }).environmentDescriptor()?.studio).toEqual({ ...STUDIO_LAYOUTS.rim, floor: '#ffffff' });
        expect(scene({ environment: { type: 'studio', panels } }).environmentDescriptor()?.studio).toEqual({ ...STUDIO_LAYOUTS.product, panels });
        expect(scene({ environment: { type: 'image', src: 'sky.hdr', sun: true } }).environmentDescriptor()).toMatchObject({ src: 'sky.hdr', sun: true });
    });

    describe('on its way to another', () => {
        const at = (from: object, to: object, t: number) => lerpEnvironment(resolveEnvironment(from as never), resolveEnvironment(to as never), t);
        const panel = (x: number) => ({ type: 'studio', panels: [{ position: [x, 2, 0], width: 1, height: 1, intensity: x }] });

        it('moves the panels of one studio', () => {
            expect(at(panel(0), panel(4), 0.5)).toMatchObject({ type: 'studio', panels: [{ position: { x: 2, y: 2, z: 0 }, intensity: 2 }] });
        });

        it('crosses two sources over, each with its own light and turn, and ends on the second', () => {
            const sky = { type: 'image', src: 'sky.hdr', intensity: 2, rotation: 40 };
            const half = at({ type: 'studio' }, sky, 0.25);
            expect(environmentData(half)).toMatchObject({ src: 'sky.hdr', intensity: 2, rotation: [0, 40, 0], blend: { amount: 0.25, from: { studio: STUDIO_LAYOUTS.product, intensity: 1 } } });
            expect(environmentData(at({ type: 'studio' }, { type: 'studio', layout: 'rim' }, 0.5))?.blend?.from.studio).toEqual(STUDIO_LAYOUTS.product);
            expect(environmentData(at({ type: 'studio' }, sky, 1))).not.toHaveProperty('blend');
            expect(environmentData(environmentToFrame(half, { intensity: 4 }, 1))).toMatchObject({ intensity: 4, blend: { from: { intensity: 4 } } });
        });

        it('fades out what has nothing to give way to', () => {
            expect(environmentData(at({ type: 'studio' }, { type: 'image' }, 0.25))).toMatchObject({ studio: STUDIO_LAYOUTS.product, intensity: 0.75 });
        });
    });

    it('moves its light, turn and blur', () => {
        expect(environmentToFrame(undefined, { intensity: 0.5 }, 1)).toMatchObject({ type: 'studio', intensity: 0.5, own: 1 });
        const from: EnvironmentEntryValue3D = { type: 'studio', intensity: 1, rotation: 0, background: true, blur: 0 };
        expect(environmentToFrame(from, { rotation: 180 }, 0.5)).toEqual({ ...from, rotation: 90, own: 1 });
    });
});

describe('post', () => {
    it('gives a document’s shader pass the form a builder makes', () => {
        const source = 'fn post(in: PostIn) -> vec4f { return in.color; }';
        expect(scene({ post: [{ type: 'bloom' }, { type: 'shader', source, uniforms: { a: 1 } }, { type: 'shader', source: '' }] }).postEffects())
            .toEqual([{ type: 'bloom' }, { type: 'shader', source, language: 'wgsl', contract: 1, uniforms: { a: 1 } }]);
    });

    it('moves one pass, from the renderer’s own value where it states none', () => {
        const list: PostEffect3D[] = [{ type: 'bloom' }, { type: 'ssr', strength: 0.4 }];
        expect(postToFrame(list, 0, { strength: 1.6, reach: 9 }, 0.5)).toEqual([{ type: 'bloom', strength: 1.1, threshold: 1, radius: 0.6 }, list[1]]);
        expect(postToFrame(list, 1, { strength: 0.8 }, 0.5)).toMatchObject([list[0], { type: 'ssr', strength: expect.closeTo(0.6, 9) }]);
    });

    it('records reflections as a pass, and fades them in by their strength', () => {
        expect(scene({ post: [Post.ssr({ reach: 6 })] }).postEffects()).toEqual([{ type: 'ssr', reach: 6 }]);
        const [lines] = postToFrame({ type: 'outline', weight: 4, edge: {} }, 0, { weight: 8 }, 0.5) as Extract<PostEffect3D, { type: 'outline' }>[];
        expect([lines.edge?.weight, lines.crease]).toEqual([6, undefined]);
        const list: PostEffect3D[] = [{ type: 'ssr', thickness: 0.2 }];
        expect(postToFrame(list, 0, { strength: 0.5, reach: 4, radius: 9 }, 1)).toEqual([{ type: 'ssr', strength: 0.5, thickness: 0.2, reach: 4 }]);
    });

    it('takes shadows by quality', () => {
        expect(scene({ shadows: { quality: 'high' } }).shadowSettings()).toEqual({ quality: 'high' });
        expect(scene({ shadows: true }).shadowSettings()).toEqual({});
        expect(scene({ shadows: false }).shadowSettings()).toBeNull();
    });
});

describe('a mesh’s material entries', () => {
    const material = (props: object) => resolveMaterialShorthand3D(props);

    it('is the six values and what `material` says', () => {
        expect(material({ fill: 'red', roughness: 0.2 })).toEqual({ type: 'lit', fill: 'red', roughness: 0.2 });
        expect(material({ roughness: 0.1, material: { mirror: { amount: 0.8, fade: 3 } } })).toEqual({ type: 'lit', roughness: 0.1, mirror: { amount: 0.8, fade: 3 } });
    });

    it('is a WGSL surface where one is given, over the rest', () => {
        const source = 'fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }';
        expect(material({ fill: 'red', opacity: 0.5, surface: { source, uniforms: { k: 1 }, textures: [{ name: 'map', src: 'a.png' }] } }))
            .toEqual({ type: 'surface', opacity: 0.5, source, language: 'wgsl', contract: 1, uniforms: { k: 1 }, textures: { map: 'a.png' } });
        expect(material({ surface: { source: '' } })).toEqual({ type: 'lit' });
    });

    it('keeps the entries out of the geometry', () => {
        const [op] = new Graphics3D().box({ width: 2, material: { coat: {} }, parts: { top: {} } }).ops();
        expect((op as { geometry: object }).geometry).toEqual(Solid.box({ width: 2 }));
    });

    it('leaves a shape the entries that are its own', () => {
        const [op] = new Graphics3D().torus({ radius: 1, thickness: 0.2 }).ops();
        expect((op as { geometry: object }).geometry).toEqual(Solid.torus({ radius: 1, thickness: 0.2 }));
        expect((op as { material: object }).material).toEqual({ type: 'lit' });
    });
});

describe('Model3D', () => {
    const drawn = (props: object) => {
        const children = [new (Model3D as unknown as new (p: object) => Box3D)(props)];
        return scene({}, children).ops().find((op) => op.kind === 'model') as { animation?: unknown } | undefined;
    };

    it('poses one clip by name or index, and is as it was with neither', () => {
        expect(drawn({ src: 'a.glb' })?.animation).toBeUndefined();
        expect(drawn({ src: 'a.glb', clip: 'Walk', clipTime: 1.5 })?.animation).toEqual([{ clip: 'Walk', time: 1.5 }]);
        expect(drawn({ src: 'a.glb', clip: '1' })?.animation).toEqual([{ clip: 1, time: 0 }]);
        expect(drawn({ src: 'a.glb', clip: 'Walk', animation: { clip: 'Run', time: 2 } })?.animation).toEqual([{ clip: 'Run', time: 2 }]);
        expect(drawn({})).toBeUndefined();
    });
});
