import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Canvas3D as Canvas3DComponent } from "@/components/builtins/three/canvas3d";
import { Box3D } from "@/components/builtins/three/three";
import { SceneCamera, SceneFog, SceneLight } from "@/components/builtins/three/tests/scene-wide.fixtures";
import { component2d } from "@/components/factory/component2d";
import { component3d } from "@/components/factory/component3d";
import * as Corners from "@/components/modules/corners";
import * as Flow from "@/components/modules/flow";
import * as Paint from "@/components/modules/paint";
import * as View3D from "@/components/modules/view3d";
import { lightToFrame } from "@/components/modules/lights3d";
import { Graphics3D } from '@/render3d/graphics3d';
import { Scene3D, type Scene3DOp } from '@/render3d/scene3d';
import type { AssetScope } from '@/assets/scope';
import { Fog, Post, Tex } from '@/render3d/builders';
import type { DistanceFog3D } from '@/render3d/scene-settings';
import { Tone } from '@/render3d/tone';
import { Fills } from '@/attributes/shape/fill/chain';
import { canvas3DFill, type Canvas3DFillResolved } from '@/attributes/shape/fill/implementations/canvas3d';
import { parseColor } from '@/attributes/shape/fill/color/parser';
import { Rect } from "@/components/builtins/geometry/geometry";
import { Text } from "@/components/builtins/text/text";
import { NullRenderContext } from '@/render/null-render-context';
import type { Graphics2D } from '@/render/graphics2d';
import { attachScope } from '@/components/trees/node/node.fixtures';
import { FakeMeasureContext } from '@/runtime/runtime.fixtures';

/** The viewport, with the scene its render builds now: what these tests read. */
type Canvas3D = Canvas3DComponent & { _scene3D(): Scene3D };
const Canvas3D = Canvas3DComponent as unknown as new (props?: ConstructorParameters<typeof Canvas3DComponent>[0]) => Canvas3D;

/** A viewport of the built-in's state that adds to its scene: how a component extends the one Canvas3D builds. */
function viewExtending(key: string, extend: (scene: Scene3D) => void) {
    const View = component2d({
        key,
        state: { ...Paint.state, ...Flow.state, ...Corners.state, ...View3D.state },
        allowedChildren: ["2d", "3d"],
        render: (ctx, state) => View3D.draw(ctx, state, extend),
    });
    return View as unknown as new (props?: Record<string, unknown>) => Canvas3D;
}

/** A render context that keeps what the node handed it to draw. */
class CaptureContext extends NullRenderContext {
    readonly drawn: Graphics2D[] = [];
    protected override drawGraphics(graphics: Graphics2D): void {
        this.drawn.push(graphics);
    }
}

/** Lay `canvas` out and render it once, returning what it drew. */
function paint(canvas: Canvas3D): Graphics2D[] {
    canvas.attach(attachScope());
    canvas.layout({ x: 0, y: 0, width: 200, height: 100 }, new FakeMeasureContext());
    const ctx = new CaptureContext();
    canvas.render(ctx);
    return ctx.drawn;
}

const kinds = (ops: readonly Scene3DOp[]) => ops.map((op) => op.kind);
const lights = (scene: Scene3D) => scene.ops().filter((op): op is Extract<Scene3DOp, { kind: 'light' }> => op.kind === 'light');
const cameras = (scene: Scene3D) => scene.ops().filter((op) => op.kind === 'camera');

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
});
afterEach(() => warn.mockRestore());

describe('Canvas3D defaults', () => {
    it('declares the documented prop defaults', () => {
        const canvas = new Canvas3D();
        expect(canvas.maxPixelRatio).toBe(2);
        expect(canvas.antialias).toBe(true);
        expect(canvas.shadows).toBe(true);
        expect(canvas.tone).toBeUndefined();
        expect(canvas.exposure).toBe(0);
        expect(canvas.post).toBeUndefined();

        expect([canvas.orbit, canvas.elevation, canvas.distance]).toEqual([35, 20, 8]);
        expect([canvas.lens, canvas.sensor, canvas.fov, canvas.fStop, canvas.focus]).toEqual([50, 36, undefined, undefined, undefined]);
        expect([canvas.lights, canvas.ground]).toEqual([[], true]);
        expect([canvas.projection, canvas.frustumHeight, canvas.target]).toEqual(['perspective', 10, undefined]);
        expect([canvas.fog, canvas.environment]).toEqual([null, undefined]);

        expect([canvas.showGrid, canvas.gridSize, canvas.gridDivisions, canvas.gridMajorEvery]).toEqual([false, 40, 40, 5]);
        expect([canvas.showAxes, canvas.gridFade]).toEqual([false, 0.55]);
        expect(canvas.gridColor).toEqual(parseColor('#26292f'));
        expect(canvas.gridMajorColor).toEqual(parseColor('#363a42'));
        expect(canvas.axisXColor).toEqual(parseColor('#c8404f'));
        expect(canvas.axisZColor).toEqual(parseColor('#2f6fd0'));
        expect(canvas.gridFadeColor).toEqual(parseColor('#0b0d12'));
    });

    it('fills its parent unless it is given a size, with or without children', () => {
        expect(new Canvas3D().width).toBe('fill');
        expect(new Canvas3D().height).toBe('fill');
        expect(new Canvas3D({ children: [new Box3D()] }).width).toBe('fill');
        const sized = new Canvas3D({ width: 320 });
        expect(sized.width).toBe(320);
        expect(sized.height).toBe('fill');
    });
});

describe('Canvas3D scene composition', () => {
    it('records children first, then the default camera; the studio lights it', () => {
        const scene = new Canvas3D({ children: [new Box3D()] })._scene3D();
        expect(kinds(scene.ops())).toEqual(['push', 'mesh', 'pop', 'camera']);
        expect(scene.environmentDescriptor()).toMatchObject({ intensity: 1, studio: { floor: expect.anything() } });
        expect(scene.groundLevel()).toBe('auto');
    });

    it('records its lights and the grid after the children and before the camera', () => {
        const scene = new Canvas3D({ showGrid: true, lights: [{ type: 'sun' }], children: [new Box3D()] })._scene3D();
        expect(kinds(scene.ops())).toEqual(['push', 'mesh', 'pop', 'light', 'line', 'camera']);
    });

    it('builds the default camera from orbit, elevation, distance and lens, with the stored orbit turned a quarter', () => {
        const scene = new Canvas3D({ children: [new Box3D()] })._scene3D();
        expect(scene.cameraDescriptor()).toEqual({
            type: 'perspective', lens: 50, sensor: 36, orbit: 90 - 35, elevation: 20, distance: 8,
        });

        const custom = new Canvas3D({ orbit: 0, elevation: -10, distance: 3, fov: 70, children: [new Box3D()] })._scene3D();
        expect(custom.cameraDescriptor()).toEqual({
            type: 'perspective', fov: 70, sensor: 36, orbit: 90, elevation: -10, distance: 3,
        });
    });

    it('focuses on what it looks at, a distance, a point or a node', () => {
        const focus = (props: object) => {
            const camera = new Canvas3D({ orbit: 90, elevation: 0, fStop: 2, ...props, children: [new Box3D({ id: 'near', position: [1, 0, 3] } as never)] } as never)._scene3D().cameraDescriptor();
            return camera?.type === 'perspective' ? [camera.fStop, camera.focus] : undefined;
        };
        expect(focus({})).toEqual([2, undefined]);
        expect(focus({ focus: 4 })).toEqual([2, 4]);
        // How far in front of the camera, not how far away.
        expect(focus({ focus: [5, 0, 2] })).toEqual([2, expect.closeTo(6, 9)]);
        expect(focus({ focus: 'near' })).toEqual([2, expect.closeTo(5, 9)]);
        expect(focus({ focus: 'nobody' })).toEqual([2, undefined]);
        expect(focus({ fStop: undefined, focus: 4 })).toEqual([undefined, undefined]);
    });

    it('does not add a default camera when a child states one', () => {
        const scene = new Canvas3D({
            children: [new Box3D(), new SceneCamera({ fov: 30, position: [0, 0, 9] })],
        })._scene3D();
        expect(cameras(scene)).toHaveLength(1);
        expect(scene.cameraDescriptor()).toMatchObject({ type: 'perspective', fov: 30 });
    });

    it('lights the scene with each kind of stage light', () => {
        const scene = new Canvas3D({
            lights: [
                { type: 'sky', sky: '#88aaff', ground: '#443322', intensity: 0.5 },
                { type: 'lamp', position: [1, 2, 3] },
                { type: 'spot', position: [0, 5, 0], angle: 20, shadow: true },
                { type: 'softBox', position: [0, 3, 3] },
                { type: 'nope' } as never,
            ],
            children: [new Box3D()],
        })._scene3D();
        const recorded = lights(scene).map((l) => l.light);
        // One of no known type is recorded as it is, for the renderer to report.
        expect(recorded.map((l) => l.type)).toEqual(['sky', 'lamp', 'spot', 'softBox', 'nope']);
        expect(recorded[1]).toMatchObject({ position: { x: 1, y: 2, z: 3 }, intensity: 10, shadow: true });
        expect(recorded[2]).toMatchObject({ angle: 20, target: { x: 0, y: 0, z: 0 }, shadow: true });
        expect(recorded[3]).toMatchObject({ position: { x: 0, y: 3, z: 3 }, target: { x: 0, y: 0, z: 0 } });
    });

    it('draws an orthographic camera when asked', () => {
        const scene = new Canvas3D({ projection: 'orthographic', frustumHeight: 6, children: [new Box3D()] })._scene3D();
        expect(scene.cameraDescriptor()).toMatchObject({ type: 'orthographic', frustumHeight: 6 });
    });

    it('moves one light with lightTo, from where it stands', () => {
        const from = new Canvas3D({ lights: [{ type: 'ambient' }, { type: 'sun', orbit: 36.87, intensity: 2.4 }] }).lights;
        const mid = View3D.commands.lightTo;
        expect(mid.args.light).toBeDefined();
        const half = lightToFrame(from, 1, { orbit: 36.87 + 90, intensity: 0 }, 0.5);
        expect(half[1]).toMatchObject({ type: 'sun', orbit: 36.87 + 45, intensity: 1.2 });
        expect(half[0]).toBe(from[0]);
    });

    it('leaves its own lights out as soon as any child records one', () => {
        const lightsOf = (child: Box3D) => lights(new Canvas3D({ lights: [{ type: 'sun' }], children: [new Box3D(), child] })._scene3D()).map((l) => l.light);
        expect(lightsOf(new Box3D())).toMatchObject([{ type: 'sun' }]);
        expect(lightsOf(new SceneLight({ type: 'lamp', intensity: 3 }) as unknown as Box3D)).toEqual([{ type: 'lamp', intensity: 3 }]);
    });

    it('a view that adds to its scene still gets the default camera and studio', () => {
        const Custom = viewExtending('customView', (scene) => scene.draw(new Graphics3D().box()));
        const scene = new Custom()._scene3D();
        expect(scene.isEmpty()).toBe(false);
        expect(cameras(scene)).toHaveLength(1);
        expect(scene.environmentDescriptor()?.studio).toBeDefined();
        expect(kinds(scene.ops()).at(-1)).toBe('mesh');
    });

    it('an HUD-only viewport has nothing to frame or light: no camera', () => {
        const scene = new Canvas3D({ children: [new Text({ text: 'hud' })] })._scene3D();
        expect(scene.ops()).toEqual([]);
        expect(scene.cameraDescriptor()).toBeNull();
    });
});

describe('Canvas3D render settings', () => {
    const scene = (props: Record<string, unknown>) =>
        new Canvas3D({ ...props, children: [new Box3D()] } as never)._scene3D();

    it('has soft shadows, and leaves tone and post to the renderer, by default', () => {
        const built = scene({});
        expect(built.shadowSettings()).toEqual({});
        expect(built.toneSettings()).toBeNull();
        expect(built.postEffects()).toEqual([]);
    });

    it('takes shadows as a switch or a quality', () => {
        expect(scene({ shadows: true }).shadowSettings()).toEqual({});
        expect(scene({ shadows: { quality: 'high' } }).shadowSettings()).toEqual({ quality: 'high' });
        expect(scene({ shadows: false }).shadowSettings()).toBeNull();
    });

    it('records tone mapping and exposure, in stops, when either is set', () => {
        expect(scene({ tone: Tone.aces() }).toneSettings()).toEqual({ mapping: { type: 'aces' }, exposure: 0 });
        expect(scene({ exposure: 1 }).toneSettings()).toEqual({ mapping: undefined, exposure: 1 });
        expect(scene({ tone: null, exposure: -0.5 }).toneSettings()).toEqual({ mapping: null, exposure: -0.5 });
    });

    it('records a single post pass or a chain, in order', () => {
        expect(scene({ post: { type: 'bloom' } }).postEffects().map((e) => e.type)).toEqual(['bloom']);
        expect(scene({ post: [{ type: 'ssr' }, { type: 'bloom' }] }).postEffects().map((e) => e.type))
            .toEqual(['ssr', 'bloom']);
        expect(warn).not.toHaveBeenCalled();
    });

    it('takes the Post builders, and loads what a pass reads', () => {
        const post = [Post.bloom({ strength: 0.6 }), Post.shader('fn post(in: PostIn) -> vec4f { }', { textures: { lut: '/lut.png' } })];
        expect(scene({ post }).postEffects()).toEqual(post);
        expect(warn).not.toHaveBeenCalled();

        const images: string[] = [];
        // Any other declaration is none of this test's.
        const assets = new Proxy({}, {
            get: (_, kind) => (kind === 'loader' ? (key: string) => { if (key.startsWith('3d:image:')) images.push(key.slice('3d:image:'.length)); }
                : kind === 'fill' ? (fill: Canvas3DFillResolved) => { if (fill.type === 'canvas3D') canvas3DFill.declare!(fill, assets); } : () => { }),
        }) as AssetScope;
        new Canvas3D({ post }).declareAssets(assets);
        expect(images).toEqual(['/lut.png']);
        new Canvas3D({ children: [new Box3D()] }).declareAssets(assets);
        expect(images).toEqual(['/lut.png']);
    });
});

describe('Canvas3D fog colour', () => {
    const fogOf = (props: Record<string, unknown>, fog = new SceneFog({ near: 5, far: 30 })) =>
        new Canvas3D({ ...props, children: [fog, new Box3D()] } as never)._scene3D().fogDescriptor() as DistanceFog3D | null;

    it('gives a fog with no colour the first solid layer of the viewport fill', () => {
        expect(fogOf({ fill: '#102030' })).toEqual({ type: 'distance', near: 5, far: 30, color: parseColor('#102030') });
    });

    it('leaves an air written in WGSL its own colour', () => {
        const Air = component3d({ key: 'testAir', render: (ctx) => ctx.fog(Fog.volume('fn medium(in: VolumeIn) -> Medium { }')) });
        const fog = new Canvas3D({ fill: '#102030', children: [new Air(), new Box3D()] } as never)._scene3D().fogDescriptor();
        expect(fog).toMatchObject({ type: 'volume', source: expect.stringContaining('fn medium') });
        expect(fog).not.toHaveProperty('color');
    });

    it('reads past a gradient to the first solid layer of a stack', () => {
        const fill = [Fills.linearGradient(['red', 'blue']).list[0], { type: 'solid', color: '#336699' }];
        expect(fogOf({ fill })?.color).toEqual(parseColor('#336699'));
    });

    it('leaves the fog colourless when the fill has no solid layer', () => {
        expect(fogOf({ fill: Fills.linearGradient(['red', 'blue']) })?.color).toBeUndefined();
    });

    it('keeps a fog colour the author stated', () => {
        const fog = fogOf({ fill: '#102030' }, new SceneFog({ color: '#ffffff', near: 1, far: 2 }));
        expect(fog?.color).toEqual(parseColor('#ffffff'));
    });

    it('records no fog at all when no child sets one, whatever the fill', () => {
        expect(new Canvas3D({ fill: '#102030', children: [new Box3D()] })._scene3D().fogDescriptor()).toBeNull();
    });
});

describe('Canvas3D grid', () => {
    const gridOp = (canvas: Canvas3D) => {
        const op = canvas._scene3D().ops().find((o) => o.kind === 'line');
        if (op?.kind !== 'line') throw new Error('no grid recorded');
        return op;
    };
    /** The vertex buffers of the recorded grid. */
    const buffers = (canvas: Canvas3D) =>
        gridOp(canvas).geometry as unknown as { position: Float32Array; color: Float32Array };
    const grid = (props: Record<string, unknown> = {}) =>
        new Canvas3D({ showGrid: true, gridSize: 8, gridDivisions: 4, gridMajorEvery: 2, ...props } as never);

    it('is absent unless showGrid is set', () => {
        expect(new Canvas3D({ children: [new Box3D()] })._scene3D().ops().some((o) => o.kind === 'line')).toBe(false);
    });

    it('is one segments line over a static buffer, drawn with an unlit vertex-coloured material', () => {
        const op = gridOp(grid());
        expect(op.mode).toBe('segments');
        expect(op.material).toEqual({ type: 'lineBasic', toneMapped: false });
        expect(op.geometry).toMatchObject({ type: 'buffer', color: expect.any(Float32Array) });
    });

    it('lays out divisions + 1 lines each way, as segments of two vertices', () => {
        const { position, color } = buffers(grid());
        // 5 lines across and 5 deep, 2 vertices each, 3 floats per vertex.
        expect(position.length).toBe(5 * 2 * 2 * 3);
        expect(color.length).toBe(position.length);
    });

    it('spans +-size/2 on the ground plane, y = 0', () => {
        const { position } = buffers(grid());
        let extent = 0;
        for (let i = 0; i < position.length; i += 3) {
            expect(position[i + 1]).toBe(0);
            extent = Math.max(extent, Math.abs(position[i]), Math.abs(position[i + 2]));
        }
        expect(extent).toBe(4);
    });

    it('rounds and floors the division and major-every counts at 1', () => {
        const rounded = buffers(grid({ gridDivisions: 3.6 }));
        expect(rounded.position.length).toBe(5 * 2 * 2 * 3);
        const floored = buffers(grid({ gridDivisions: 0, gridMajorEvery: 0 }));
        expect(floored.position.length).toBe(2 * 2 * 2 * 3);
    });

    it('fades the far corner fully into the colour of the fill behind it, in linear light', () => {
        // sRGB 1.0 and 0.0 are fixed points of the transfer function.
        const { color } = buffers(grid({ fill: '#ff0000', gridFade: 1 }));
        expect([color[0], color[1], color[2]]).toEqual([1, 0, 0]);
    });

    it('falls back to gridFadeColor when the fill has no solid layer', () => {
        const fill = Fills.linearGradient(['white', 'black']);
        const { color } = buffers(grid({ fill, gridFade: 1, gridFadeColor: '#00ff00' }));
        expect([color[0], color[1], color[2]]).toEqual([0, 1, 0]);
    });

    it('passes over a fully transparent solid layer rather than fading into nothing', () => {
        const fill = [{ type: 'solid', color: [1, 0, 0, 0] }, { type: 'solid', color: '#0000ff' }];
        const { color } = buffers(grid({ fill, gridFade: 1 }));
        expect([color[0], color[1], color[2]]).toEqual([0, 0, 1]);
    });

    it('draws the minor lines in gridColor, converted to linear, where the fade has not started', () => {
        const { color } = buffers(grid({ gridFade: 0, gridColor: '#ff0000', gridMajorColor: '#ff0000' }));
        expect([color[0], color[1], color[2]]).toEqual([1, 0, 0]);
        // 0x80/255 = 0.50196 in sRGB is about 0.2158 in linear light, not 0.50196.
        const mid = buffers(grid({ gridFade: 0, gridColor: '#808080', gridMajorColor: '#808080' }));
        expect(mid.color[0]).toBeCloseTo(0.2158, 3);
    });

    it('caches the buffer across scenes until one of its fields moves', () => {
        const canvas = grid({ children: [new Box3D()] });
        const first = gridOp(canvas).geometry;
        expect(gridOp(canvas).geometry).toBe(first);

        // Unrelated fields do not rebuild it.
        canvas.set({ orbit: 80, exposure: 1.2 } as never);
        expect(gridOp(canvas).geometry).toBe(first);

        // One of its own does, so a tween through gridFade needs no invalidation.
        canvas.set({ gridFade: 0.2 } as never);
        const rebuilt = gridOp(canvas).geometry;
        expect(rebuilt).not.toBe(first);
        expect(gridOp(canvas).geometry).toBe(rebuilt);
    });

    it('keys the cache on the fade colour too, so a new background rebuilds it', () => {
        const canvas = grid({ fill: '#101010' });
        const first = gridOp(canvas).geometry;
        canvas.set({ fill: '#202020' } as never);
        expect(gridOp(canvas).geometry).not.toBe(first);
    });

    it('lets the axes replace the two centre lines with their own colours', () => {
        const withoutAxes = buffers(grid({ gridFade: 0 }));
        const withAxes = buffers(grid({
            gridFade: 0, showAxes: true, axisXColor: '#ff0000', axisZColor: '#0000ff',
        }));

        // The centre lines are swapped for the axes, so the vertex count is unchanged.
        expect(withAxes.position.length).toBe(withoutAxes.position.length);

        const colours = new Set<string>();
        for (let i = 0; i < withAxes.color.length; i += 3) {
            colours.add(`${withAxes.color[i]},${withAxes.color[i + 1]},${withAxes.color[i + 2]}`);
        }
        expect(colours.has('1,0,0')).toBe(true);
        expect(colours.has('0,0,1')).toBe(true);
    });
});

describe('Canvas3D render', () => {
    it('draws the shape filled with its own fill and nothing else when the scene is empty', () => {
        const canvas = new Canvas3D({ fill: '#102030', children: [new Text({ text: 'hud' })] });
        const [graphics] = paint(canvas);

        const fills = graphics.ops().find((op) => op.kind === 'fill');
        expect(fills?.kind === 'fill' && fills.fills).toBe(canvas.fill);
        expect(JSON.stringify(graphics.ops())).not.toContain('canvas3D');
    });

    it('paints the 3D as one more layer on top of the fill, with the pixel ratio and antialias options', () => {
        const canvas = new Canvas3D({
            fill: '#102030', maxPixelRatio: 1, antialias: false, children: [new Box3D()],
        });
        const [graphics] = paint(canvas);

        const op = graphics.ops().find((o) => o.kind === 'fill');
        if (op?.kind !== 'fill') throw new Error('no fill drawn');
        const layers = op.fills as unknown as { type: string; scene?: Scene3D; maxPixelRatio?: number; antialias?: boolean }[];
        expect(layers.map((layer) => layer.type)).toEqual(['solid', 'canvas3D']);
        expect(layers[1]).toMatchObject({ maxPixelRatio: 1, antialias: false });
        expect(layers[1].scene).toBeInstanceOf(Scene3D);
        expect(layers[1].scene?.isEmpty()).toBe(false);
    });

    it('defaults the pixel ratio to 2 and antialiasing on', () => {
        const [graphics] = paint(new Canvas3D({ children: [new Box3D()] }));
        const op = graphics.ops().find((o) => o.kind === 'fill');
        const layers = (op?.kind === 'fill' ? op.fills : []) as unknown as { type: string; maxPixelRatio?: number; antialias?: boolean }[];
        expect(layers.at(-1)).toMatchObject({ type: 'canvas3D', maxPixelRatio: 2, antialias: true });
    });

    it('binds a Node2D surface source of its scene to itself, so it has a catalog, context and clock', () => {
        const source = new Rect({ width: 16, height: 16 });
        const canvas = new Canvas3D({
            children: [new (component3d({
                key: 'surfacePlane',
                render: (ctx) => ctx.draw(new Graphics3D().plane({ fill: Tex.surface(source, { width: 16, height: 16 }) })),
            }))()],
        });

        expect(source.mounted).toBe(false);
        paint(canvas);
        expect(source.mounted).toBe(true);
    });

    it('throws at the author when a scene is left unbalanced', () => {
        const Unbalanced = viewExtending('unbalancedView', (scene) => {
            scene.begin({ id: 'leak' });
            scene.draw(new Graphics3D().box());
        });
        expect(() => paint(new Unbalanced())).toThrow(/unclosed begin/);
    });
});
