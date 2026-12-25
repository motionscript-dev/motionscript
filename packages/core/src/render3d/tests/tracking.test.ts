import { describe, expect, it, vi } from 'vitest';
import type { AssetScope } from '@/assets/scope';
import type { LoaderFn } from '@/assets/record';
import { Graphics2D } from '@/render/graphics2d';
import { declareFill } from '@/attributes/shape/fill/registry';
import type { FillResolved } from '@/attributes/shape/fill/union';
import { Rect } from "@/components/builtins/geometry/geometry";
import { Graphics3D } from '@/render3d/graphics3d';
import { Scene3D } from '@/render3d/scene3d';
import { declare3DResources, declareEnvironment } from '@/render3d/tracking';
import { Env, Fog, Geo, Mat, Post, Tex } from '@/render3d/builders';
import { Solid } from '@/render3d/solid/solid';
import { Gpu } from '@/render3d/gpu';
import { canvas3DResourceKey } from '@/render3d/resources';

/** What a recording scope was asked to declare, in call order. */
interface Recorded {
    images: string[];
    videos?: string[];
    subtrees: unknown[];
    /** Without what there is to compile (`looks.test.ts`). */
    loaders: { key: string; load: LoaderFn }[];
    fonts?: string[];
}

function recordingScope(): { scope: AssetScope; recorded: Recorded } {
    const recorded: Recorded = { images: [], subtrees: [], loaders: [] };
    const scope = {
        image: (src: string) => { recorded.images.push(src); },
        subtree: (node: unknown) => { recorded.subtrees.push(node); },
        loader: (key: string, load: LoaderFn) => {
            if (key.startsWith('3d:image:')) recorded.images.push(key.slice('3d:image:'.length));
            else if (!key.startsWith('look3d:')) recorded.loaders.push({ key, load });
        },
        font: (family: string) => { (recorded.fonts ??= []).push(family); },
        video: (src: string) => { (recorded.videos ??= []).push(src); },
        fill: (fills: FillResolved | readonly FillResolved[]) => {
            for (const fill of Array.isArray(fills) ? fills : [fills]) declareFill(fill as FillResolved, scope);
        },
    } as unknown as AssetScope;
    return { scope, recorded };
}

describe('declare3DResources: surface textures', () => {
    it('declares a Node2D surface source as a subtree of the declaring node', () => {
        const source = new Rect({ width: 20, height: 20 });
        const { scope, recorded } = recordingScope();
        const g3 = new Graphics3D().plane({ fill: Tex.surface(source, { width: 8, height: 8 }) });

        declare3DResources(g3, scope);

        expect(recorded.subtrees).toEqual([source]);
        expect(recorded.images).toEqual([]);
    });

    it('declares nothing for a Graphics2D surface source that paints with no asset', () => {
        const { scope, recorded } = recordingScope();
        const source = new Graphics2D().rect({ width: 8, height: 8 }).fill('red');
        const g3 = new Graphics3D().plane({ fill: Tex.surface(source, { width: 8, height: 8 }) });

        declare3DResources(g3, scope);

        expect(recorded).toEqual({ images: [], subtrees: [], loaders: [] });
    });

    it("declares the pictures a Graphics2D surface source's fills and strokes paint with", () => {
        const { scope, recorded } = recordingScope();
        const source = new Graphics2D()
            .rect({ width: 8, height: 8 })
            .fill([{ type: 'image', src: '/wood.png' }, { type: 'video', src: '/clip.mp4' }])
            .stroke({ weight: 1, fill: { type: 'image', src: '/edge.png' } });
        const g3 = new Graphics3D().plane({ fill: Tex.surface(source, { width: 8, height: 8 }) });

        declare3DResources(g3, scope);

        expect(recorded.images).toEqual(['/wood.png', '/edge.png']);
        expect(recorded.videos).toEqual(['/clip.mp4']);
    });

    it("declares a mesh's rasterized image fill", () => {
        const { scope, recorded } = recordingScope();
        const g3 = new Graphics3D().box({ width: 1, height: 1, depth: 1, fill: [{ type: 'image', src: '/cat.jpg' }] });

        declare3DResources(g3, scope);

        expect(recorded.images).toEqual(['/cat.jpg']);
    });

    it('declares both a surface node and an image map on the same mesh', () => {
        const source = new Rect({ width: 20, height: 20 });
        const { scope, recorded } = recordingScope();
        const g3 = new Graphics3D().plane({
            material: Mat.lit({
                fill: Tex.surface(source, { width: 8, height: 8 }),
                maps: { normal: '/normal.png' },
            }),
        });

        declare3DResources(g3, scope);

        expect(recorded.subtrees).toEqual([source]);
        expect(recorded.images).toEqual(['/normal.png']);
    });

    it('declares nothing for a data texture', () => {
        const { scope, recorded } = recordingScope();
        const g3 = new Graphics3D().plane({
            material: Mat.lit({ fill: { data: new Uint8Array(4), width: 1, height: 1 } }),
        });

        declare3DResources(g3, scope);

        expect(recorded).toEqual({ images: [], subtrees: [], loaders: [] });
    });

    it('reaches a surface node on a scene, not only on a drawable list', () => {
        const source = new Rect({ width: 20, height: 20 });
        const { scope, recorded } = recordingScope();
        const scene = new Scene3D().draw(
            new Graphics3D().plane({ fill: Tex.surface(source, { width: 8, height: 8 }) }),
        );

        declare3DResources(scene, scope);

        expect(recorded.subtrees).toEqual([source]);
    });
});

describe('declare3DResources: shaders', () => {
    it('declares the images a scene’s shaders, passes and programs read', () => {
        const source = 'fn any() { }';
        const program = Gpu.program({
            buffers: { agents: Gpu.buffer({ type: 'vec4f', count: 4 }), verts: Gpu.buffer({ type: 'vec4f', count: 4 }) },
            inputs: { textures: { field: '/field.png' } },
            passes: [Gpu.kernel(source, { over: 'agents' })],
        });
        const scene = new Scene3D()
            .draw(new Graphics3D()
                .box({ material: Mat.shader(source, { textures: { wood: '/wood.png' } }) })
                .volume({ material: Mat.volume(source, { textures: { dye: '/dye.png' } }) })
                .particles({ count: 4, material: Mat.lit(), from: program.buffers.agents }))
            .draw(new Graphics3D().mesh(Geo.gpu({ vertices: program.buffers.verts })))
            .environment(Env.shader(source, { textures: { stars: '/stars.png' } }))
            .fog(Fog.volume(source, { textures: { haze: '/haze.png' } }))
            .post(Post.shader(source, { textures: { lut: '/lut.png' } }));
        const { scope, recorded } = recordingScope();

        declare3DResources(scene, scope);

        // Followed into the program once, however many of its buffers are read.
        expect(recorded.images).toEqual(['/wood.png', '/dye.png', '/field.png', '/haze.png', '/stars.png', '/lut.png']);
    });
});

describe('declare3DResources: loaders', () => {
    it('declares a model as a file the storage adapter loads by its kind', async () => {
        const { scope, recorded } = recordingScope();
        declare3DResources(new Graphics3D().model({ src: '/crate.glb' }), scope);

        expect(recorded.loaders.map((l) => l.key)).toEqual(['3d:gltf:/crate.glb']);
        const loadResource3D = vi.fn(async () => { });
        await recorded.loaders[0].load({ loadResource3D } as never);
        expect(loadResource3D).toHaveBeenCalledWith('gltf', '/crate.glb');
    });

    it('declares a modelGeometry on a mesh, a line, points and instances', async () => {
        const { scope, recorded } = recordingScope();
        const geometry = (src: string) => ({ type: 'modelGeometry' as const, src });

        declare3DResources(
            new Graphics3D()
                .mesh(geometry('/a.glb'), Mat.lit())
                .line({ geometry: geometry('/b.glb') })
                .points(geometry('/c.glb'))
                .instances(geometry('/d.glb'), Mat.lit(), [{ position: [0, 0, 0] }]),
            scope,
        );

        expect(recorded.loaders.map((l) => l.key)).toEqual([
            '3d:gltf:/a.glb', '3d:gltf:/b.glb', '3d:gltf:/c.glb', '3d:gltf:/d.glb',
        ]);
    });

    it('looks through edges and wireframe to the model geometry they derive from', async () => {
        const { scope, recorded } = recordingScope();

        declare3DResources(
            new Graphics3D()
                .mesh(Geo.edges(Geo.model('/a.glb')), Mat.lit())
                .mesh(Geo.wireframe(Geo.wireframe(Geo.model('/b.glb'))), Mat.lit())
                .mesh(Geo.edges(Solid.box()), Mat.lit()),
            scope,
        );

        // A plain box under an edges wrapper needs nothing.
        expect(recorded.loaders.map((l) => l.key)).toEqual(['3d:gltf:/a.glb', '3d:gltf:/b.glb']);
    });

    it('hands the scope the same function each time a key is declared, so the conflicting-loader check stays quiet', async () => {
        const { scope, recorded } = recordingScope();

        declare3DResources(new Graphics3D().model({ src: '/crate.glb' }).model({ src: '/crate.glb' }), scope);
        declare3DResources(new Graphics3D().model({ src: '/crate.glb' }), scope);

        expect(recorded.loaders).toHaveLength(3);
        expect(new Set(recorded.loaders.map((l) => l.load)).size).toBe(1);
    });

    it('declares a scene environment src as hdr, a .EXR as exr, and each cube face by extension', async () => {
        const keys = (environment: Parameters<Scene3D['environment']>[0]) => {
            const { scope, recorded } = recordingScope();
            declare3DResources(new Scene3D().environment(environment), scope);
            return recorded.loaders.map((l) => l.key);
        };

        expect(keys({ src: '/sky.hdr' })).toEqual(['3d:hdr:/sky.hdr']);
        expect(keys({ src: '/sky.EXR' })).toEqual(['3d:exr:/sky.EXR']);
        expect(keys({ faces: ['/px.exr', '/nx.hdr', '/py.png', '/ny.png', '/pz.png', '/nz.png'] })).toEqual([
            '3d:exr:/px.exr', '3d:hdr:/nx.hdr', '3d:hdr:/py.png',
            '3d:hdr:/ny.png', '3d:hdr:/pz.png', '3d:hdr:/nz.png',
        ]);
    });

    it('declares nothing for a studio or a scene without one', async () => {
        const { scope, recorded } = recordingScope();

        declare3DResources(new Scene3D().environment(Env.studio()), scope);
        declare3DResources(new Scene3D(), scope);

        expect(recorded.loaders).toEqual([]);
    });

    it('does not read an environment off a bare drawable list', async () => {
        const { scope, recorded } = recordingScope();

        declare3DResources(new Graphics3D().box(), scope);

        expect(recorded.loaders).toEqual([]);
    });
});

describe('a file that does not load', () => {
    const scoped = (g3: Graphics3D | Scene3D) => {
        const loads: LoaderFn[] = [];
        declare3DResources(g3, {
                loader: (key: string, load: LoaderFn) => { if (!key.startsWith('look3d:')) loads.push(load); },
        } as unknown as AssetScope);
        return loads;
    };
    const offline = {
        loadAsset: async () => { throw new Error('Failed to fetch'); },
        loadResource3D: async () => { throw new Error('HTTP 404'); },
    } as never;

    it.each([
        ['a picture', new Graphics3D().box({ material: { maps: { normal: '/n.png' } } }), '3d:image:/n.png', 'The picture "/n.png" could not be loaded (Failed to fetch), so what it is on is drawn without it.', 'detail'],
        ['a sky', new Scene3D().environment({ src: '/s.hdr' }), '3d:sky:/s.hdr', 'The sky "/s.hdr" could not be loaded (HTTP 404), so a studio lights the scene in its place.', 'detail'],
        ['a model', new Graphics3D().model({ src: '/m.glb' }), '3d:model:/m.glb', 'The model "/m.glb" could not be loaded (HTTP 404), so it is left out.', 'object'],
    ])('leaves the frame without %s, and says why', async (_, drawn, feature, message, lacks) => {
        const report = vi.fn();
        for (const load of scoped(drawn)) await load(offline, report);
        expect(report.mock.calls).toEqual([[{ feature, lacks, message }]]);
    });
});

describe('declareEnvironment', () => {
    it('does nothing for a null environment', async () => {
        const { scope, recorded } = recordingScope();

        declareEnvironment(null, scope);

        expect(recorded.loaders).toEqual([]);
    });

    it('declares a src and every face when both are present', async () => {
        const { scope, recorded } = recordingScope();

        declareEnvironment({ src: '/a.hdr', faces: ['/b.exr'] }, scope);

        expect(recorded.loaders.map((l) => l.key)).toEqual(['3d:hdr:/a.hdr', '3d:exr:/b.exr']);
    });
});

it('keys a file by its kind and address', () => {
    expect(canvas3DResourceKey('gltf', 'https://cdn.example:8080/m.glb?a=b:c')).toBe('3d:gltf:https://cdn.example:8080/m.glb?a=b:c');
});

describe('solids', () => {
    const declared = (...solids: Solid[]) => {
        const { scope, recorded } = recordingScope();
        const g3 = new Graphics3D();
        for (const s of solids) g3.shape(s);
        declare3DResources(g3, scope);
        return recorded;
    };

    it('asks for no modeler where every solid is a plain shape', () => {
        expect(declared(Solid.box(), Solid.sphere({ part: 'ball' }).move([1, 0, 0])).loaders).toEqual([]);
    });

    it('waits for the modeler, and hands the solid over to be made ahead without waiting', async () => {
        const cut = Solid.box().subtract(Solid.sphere());
        const loaders = [...declared(cut, cut.move([1, 0, 0])).loaders, ...declared(Solid.box().subtract(Solid.sphere())).loaders];
        expect(loaders.map((l) => l.key)).toEqual(['3d:modeler', `3d:solid:|0:${cut.key}`, '3d:modeler', `3d:solid:|1:${cut.move([1, 0, 0]).key}`, '3d:modeler', `3d:solid:|0:${cut.key}`]);
        // The same functions, or the scope refuses the second.
        expect(loaders[2].load).toBe(loaders[0].load);
        expect(loaders[5].load).toBe(loaders[1].load);
        const storage = { loadModeler: vi.fn(async () => { }), prepareSolid: vi.fn() };
        for (const l of loaders) await l.load(storage as never);
        expect(storage.loadModeler).toHaveBeenCalled();
        expect(storage.prepareSolid).toHaveBeenCalledWith(cut, '|0', null);
    });

    it('measures edges and creases ahead, and only for a material that asks', async () => {
        const layers = (where: 'edges' | 'top') => ({ layers: [{ where, changes: [{ slot: 'metal' as const }] }] });
        const of = (draw: (g3: Graphics3D) => unknown) => {
            const { scope, recorded } = recordingScope();
            const g3 = new Graphics3D();
            draw(g3);
            declare3DResources(g3, scope);
            return recorded.loaders;
        };
        const model = (where: 'edges' | 'top') => of((g3) => g3.model({ src: 'a.glb', parts: { lid: layers(where) } }));
        expect(of((g3) => g3.box({ material: layers('top') }))).toEqual([]);
        expect(of((g3) => g3.shape(Solid.box(), { material: layers('top') }))).toEqual([]);
        expect(model('top').map((l) => l.key)).toEqual(['3d:gltf:a.glb']);
        expect(of((g3) => g3.mesh(Geo.buffer({ position: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), layers('edges'))).map((l) => l.key)).toEqual(['3d:modeler']);

        const wear = { edges: 0.02, creases: 0 };
        const solid = of((g3) => g3.shape(Solid.box(), { material: { fill: 'red' }, parts: { box: layers('edges') } }));
        expect(solid.map((l) => l.key)).toEqual(['3d:modeler', `3d:solid:|0:${Solid.box().key}:0.02,0`]);
        const storage = { prepareSolid: vi.fn(), prepareWear: vi.fn(async () => { }) };
        await solid[1].load(storage as never);
        expect(storage.prepareSolid).toHaveBeenCalledWith(expect.anything(), '|0', wear);
        const parts = model('edges');
        expect(parts[1].key).toBe('3d:modeler');
        await parts[2].load(storage as never);
        expect(storage.prepareWear).toHaveBeenCalledWith('a.glb', { lid: layers('edges') });
        expect(model('edges')[2].load).toBe(parts[2].load);
    });

    it('draws on without a modeler that does not load, and says so', async () => {
        const { loaders } = declared(Solid.box().shell(0.1));
        const report = vi.fn();
        await loaders[0].load({ loadModeler: async () => { throw new Error('aborted'); } } as never, report);
        expect(report).toHaveBeenCalledWith({ feature: '3d:modeler', lacks: 'object', message: expect.stringMatching(/left out.*aborted/) });
    });

    it('loads the fonts its letters are cut from', () => {
        expect(declared(Solid.extrude({ path: { text: 'A', fontFamily: 'Inter' } })).fonts).toEqual(['Inter']);
    });
});
