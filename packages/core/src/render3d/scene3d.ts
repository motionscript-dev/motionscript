import { lightingOf, type LightingData3D } from "./lighting";
import { settleOn3D, type Meshes3D } from "./on3d";
import { DRAWABLE_KINDS, Graphics3D, type Graphics3DOp } from "./graphics3d";
import { RenderContext3D, type Node3DRenderState } from "./render-context3d";
import type { CameraData3D, OrthographicCameraData3D, PerspectiveCameraData3D } from "./camera";
import { fitLight3D, LIGHT_DEFAULTS, lightScripts3D, type LightData3D } from "./light";
import {
    resolveIndirect3D,
    resolveShadows3D,
    isFog3D, isShadows3D, type EnvironmentData3D, type FogData3D, type Indirect3D, type MovingIndirect3D, type PostEffect3D,
    type ShadowSettings3D, type Shadows3D, type ToneSettings3D,
} from "./scene-settings";
import { recordedSims3D, type Sim3D, type SimPast3D } from "./sims";
import { toneIssue3D } from "./tone";
import { environmentData3D, type Environment3D } from "./environment";
import type { Shadow3D, Transform3D } from "./transform";
import { readsMotion3D } from "./shader";
import { AssetNotLoadedError } from "@/assets/errors";
import type { RenderIssue } from "@/render/render-issue";
import type { Color } from "@/attributes/shape/fill/color/parser";
import type { Node } from "@/components/trees/node/node";

/** Options accepted by {@link Scene3D.perspective}. */
type ParamsOf<T extends { type: string }> = Omit<T, "type">;

/** One recorded operation: everything a node draws ({@link Graphics3DOp}) plus `push`/`pop` nesting, lights and the camera. */
export type Scene3DOp =
    | { kind: "push"; transform?: Transform3D }
    | { kind: "pop" }
    | { kind: "light"; light: LightData3D }
    /** `shot`: the picture's width over its height, on the shot's own camera where a host's view of the scene has another beside it. Shadows are made for the shot, and never change with the view. */
    | { kind: "camera"; camera: CameraData3D; shot?: number }
    | Graphics3DOp;

/**
 * A recorded 3D scene and the {@link RenderContext3D} that records it (as `Graphics2D` is both builder and thing
 * handed to a backend): a `Node3D` tree draws into it, yielding a flat op list plus scene-wide settings that a
 * renderer replays. A `Canvas3D` normally opens one per frame; building one by hand lets a scene be shaded
 * through any 2D shape:
 *
 *   const scene = new Scene3D().perspective({ distance: 6 }).draw(new Graphics3D().box({ fill: "tomato" }));
 *   Text({ text: "DEPTH", fontSize: 320, fill: scene })
 *
 * A bare `Scene3D` coerces to a `canvas3D` fill, so `fill={scene}` and `fill={["#0b0d12", scene]}` both work.
 */
export class Scene3D extends RenderContext3D {
    /** The viewport's seconds into its span: the clock of a sky, an air, a post pass and anything drawn outside a node. @internal */
    elapsed?: number;
    /** What the viewport paints under the scene, for glass to look through to and edges to be mixed with: a plain colour and how much of it there is, or no colour where it paints anything else. @internal */
    under?: { readonly color?: Color; readonly opacity: number };
    /** The viewport that recorded it and its clip's simulations. Private to the language: a scene compares as what it records, and these reach the whole clip. */
    #origin: { readonly viewport: Node; readonly past: SimPast3D } | null = null;
    #host: Node | null = null;

    private _ops: Scene3DOp[] = [];
    private _camera: CameraData3D | null = null;
    private _fog: FogData3D | null = null;
    private _environment: EnvironmentData3D | null = null;
    private _shadows: ShadowSettings3D | false | null = null;
    private _ground: number | "auto" | null = null;
    private _indirect: MovingIndirect3D | null = null;
    private _tone: ToneSettings3D | null = null;
    private _lighting: LightingData3D | null = null;
    private _post: PostEffect3D[] = [];
    private _reads = false;
    /** Something in it stands on something, and isn't put there yet. */
    private _waits = false;
    /** Open `push` count, so {@link assertBalanced} can report a leak. */
    private _depth = 0;
    /** The `shadow` of each open node scope, innermost last; what a drawable stating none of its own takes. */
    private _shadowScopes: (Shadow3D | undefined)[] = [];

    /** Whether anything drawn in it may read a picture or a GPU program. @internal */
    reads(): boolean {
        return this._reads;
    }

    override begin(state: Node3DRenderState): void {
        // The node's id rides on the transform's `key` (the renderer's identity slot), so a group is cached against the node that opened it, not its index among siblings.
        const transform: Transform3D = { ...state.transform, key: state.id };
        if (state.name !== undefined) transform.name = state.name;
        if (state.time !== undefined) transform.time = state.time;
        if (state.motionBlur) transform.motionBlur = state.motionBlur;
        this._waits ||= !!transform.on;
        this._ops.push({ kind: "push", transform });
        this._shadowScopes.push(state.transform?.shadow);
        this._depth++;
    }

    override end(): void {
        this._ops.push({ kind: "pop" });
        this._shadowScopes.pop();
        this._depth--;
    }

    /** What a node's drawing said when it threw. @internal */
    readonly issues: RenderIssue[] = [];

    override recorded(id: string, record: () => void, told: (error: unknown) => string): void {
        const { _camera, _fog, _environment, _shadows, _ground, _tone, _lighting } = this;
        const ops = this._ops.length, post = this._post.length;
        try {
            record();
        } catch (error) {
            // The runtime loads what a picture that isn't here names, and draws again.
            if (error instanceof AssetNotLoadedError) throw error;
            Object.assign(this, { _camera, _fog, _environment, _shadows, _ground, _tone, _lighting });
            this._ops.length = ops;
            this._post.length = post;
            this.issues.push({ kind: "data", feature: "3d:component", lacks: "object", message: told(error), nodeId: id });
        }
    }

    /** Splices what a node draws into the scene at the current scope. Ops are copied: a `Graphics3D` is rebuilt every frame and the renderer walks a flat list. A drawable stating no `shadow` takes its node scope's, since a renderer reads casting/receiving off the mesh, never a group; a `shadow` on the op wins. */
    override draw(graphics: Graphics3D): this {
        const ops = graphics.ops();
        this._reads ||= !graphics.bare();
        const scope = this._shadowScopes[this._shadowScopes.length - 1];
        for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            if (op.transform?.on) this._waits = true;
            if (scope === undefined || op.transform?.shadow !== undefined) {
                this._ops.push(op);
            } else {
                this._ops.push({ ...op, transform: { ...op.transform, shadow: scope } });
            }
        }
        return this;
    }

    override light(light: LightData3D): this {
        this._ops.push({ kind: "light", light });
        this._reads ||= Object.keys(lightScripts3D(light)).length > 0;
        return this;
    }

    override camera(camera: CameraData3D): this {
        this._camera = camera;
        this._ops.push({ kind: "camera", camera });
        return this;
    }

    /** Set a perspective camera. The usual choice. */
    perspective(options?: ParamsOf<PerspectiveCameraData3D>): this {
        return this.camera({ type: "perspective", ...options } as PerspectiveCameraData3D);
    }

    /** Set an orthographic camera — parallel projection, for isometric looks. */
    orthographic(options?: ParamsOf<OrthographicCameraData3D>): this {
        return this.camera({ type: "orthographic", ...options } as OrthographicCameraData3D);
    }

    // Fields, not ops: a scene has one fog and one environment, and recording them positionally would imply an ordering that doesn't exist. Last writer wins.

    override fog(fog: FogData3D | null): this {
        if (fog !== null && !isFog3D(fog)) throw new TypeError(`ctx.fog takes \`Fog.distance({ color })\`, \`Fog.thick({ density })\`, \`Fog.volume(source)\` or null, not ${JSON.stringify(fog)}.`);
        this._fog = fog;
        return this;
    }

    /** `Env`'s, or what a stage already made of its own. */
    override environment(environment: Environment3D | EnvironmentData3D | null): this {
        this._environment = environmentData3D(environment);
        return this;
    }

    override shadows(settings: Shadows3D | null = true): this {
        if (!isShadows3D(settings)) throw new TypeError(`ctx.shadows takes true, false or \`{ quality: "high" }\`, not ${JSON.stringify(settings)}.`);
        this._shadows = settings === false ? false : resolveShadows3D(settings);
        return this;
    }

    /** Something to stand on that shows only the shadows on it: at a height, or (`true`) at 0 or under what reaches lower while the clip has moved nothing. None unless asked. */
    ground(level: boolean | number): this {
        this._ground = level === true ? "auto" : level === false ? null : level;
        return this;
    }

    /** What stands near keeps off a surface of the light from all around, and sends back of its own. None unless asked. */
    indirect(settings: Indirect3D | null): this {
        this._indirect = resolveIndirect3D(settings);
        return this;
    }

    override tone(settings: ToneSettings3D): this {
        const wrong = toneIssue3D(settings.mapping);
        if (wrong) throw new TypeError(`ctx.tone, \`mapping\`: ${wrong}`);
        this._tone = settings;
        return this;
    }

    override lighting(lighting: LightingData3D | null): this {
        this._lighting = lightingOf(lighting) ?? null;
        return this;
    }

    override post(effects: PostEffect3D | readonly PostEffect3D[]): this {
        this._post.push(...(Array.isArray(effects) ? (effects as PostEffect3D[]) : [effects as PostEffect3D]));
        readsMotion3D(this._post);
        return this;
    }

    /** The recorded ops, in order. Replayed by the renderer. */
    ops(): readonly Scene3DOp[] {
        return this._ops;
    }

    /** Puts what has an `on` where it stands, by the triangles `meshes` has: before anyone reads a place in it. @internal */
    _settle(meshes: Meshes3D | null): this {
        if (!this._waits || !meshes) return this;
        const ops = settleOn3D(this._ops, meshes, (issue) => this.issues.push(issue));
        this._ops = ops;
        this._waits = ops.some((op) => "transform" in op && op.transform?.on);
        return this;
    }

    /** Whether something in it stands where its `position` puts it until a mesh is there. @internal */
    _unsettled(): boolean {
        return this._waits;
    }

    /** The camera, or `null` to let the renderer supply a default framing. */
    cameraDescriptor(): CameraData3D | null {
        return this._camera;
    }
    fogDescriptor(): FogData3D | null {
        return this._fog;
    }
    environmentDescriptor(): EnvironmentData3D | null {
        return this._environment;
    }
    /** `false` where it was said to have none, `null` where nothing was. */
    shadowSettings(): ShadowSettings3D | false | null {
        return this._shadows;
    }
    groundLevel(): number | "auto" | null {
        return this._ground;
    }
    /** Whether a soft box among its lights casts a shadow. */
    softBoxCasts(): boolean {
        return !!this._shadows && this._ops.some((op) => {
            if (op.kind !== "light" || op.light?.type !== "softBox") return false;
            const { intensity, shadow } = { ...LIGHT_DEFAULTS.softBox, ...fitLight3D(op.light) };
            return shadow && intensity > 0;
        });
    }
    indirectSettings(): MovingIndirect3D | null {
        return this._indirect;
    }
    toneSettings(): ToneSettings3D | null {
        return this._tone;
    }
    /** How what says no `lighting` of its own answers light; `null` for as the real thing. */
    lightingDescriptor(): LightingData3D | null {
        return this._lighting;
    }
    postEffects(): readonly PostEffect3D[] {
        return this._post;
    }

    /** Ties this scene to the viewport recording it, whose clip knows its simulations' earlier uniforms. @internal */
    _recordedBy(viewport: Node, past: SimPast3D | null): void {
        this.#origin = past && { viewport, past };
    }

    /**
     * Has it stand in for `viewport`'s own scene, which another tree's `host` recorded: `ids` is what a node of that one is
     * called in the viewport's, where that differs. @internal
     */
    _standsIn(viewport: Node, host: Node, past: SimPast3D, ids: ReadonlyMap<string, string>): this {
        this.#origin = { viewport, past };
        this.#host = host;
        if (ids.size > 0) {
            this._ops = this._ops.map((op) => {
                const id = op.kind === "push" ? ids.get(op.transform?.key as string) : undefined;
                return id === undefined ? op : { ...op, transform: { ...(op as { transform?: Transform3D }).transform, key: id } } as Scene3DOp;
            });
            this.issues.forEach((issue, i) => { if (issue.nodeId !== undefined) this.issues[i] = { ...issue, nodeId: ids.get(issue.nodeId) ?? issue.nodeId }; });
        }
        return this;
    }

    /** The viewport whose nodes its textures draw, where that is not the one drawing it. @internal */
    _host(): Node | null {
        return this.#host;
    }

    /** Has it seen by the camera of `scene`, where that stands in what it is in, or by none. @internal */
    _seenAs(scene: Scene3D | null): void {
        this._ops = this._ops.filter((op) => op.kind !== "camera");
        this._camera = scene?._camera ?? null;
        const at = scene ? scene._ops.map((op) => op.kind).lastIndexOf("camera") : -1;
        if (!scene || at < 0) return;
        const around: Scene3DOp[] = [];
        for (const op of scene._ops.slice(0, at)) {
            if (op.kind === "pop") around.pop();
            else if (op.kind === "push") {
                const { key: _key, name: _name, time: _time, ...transform } = op.transform ?? {};
                around.push({ kind: "push", transform });
            }
        }
        this._ops.push(...around, scene._ops[at], ...around.map((): Scene3DOp => ({ kind: "pop" })));
    }

    /** This scene before anything in it moves; `null` where it never does, or no clip says. @internal */
    atRest(): Scene3D | null {
        return this.#origin?.past.atRest(this.#origin.viewport) ?? null;
    }

    /** This scene when node `id` was last in it, or will first be; `null` where it never is, or no clip says. @internal */
    lastWith(id: string): Scene3D | null {
        return this.#origin?.past.lastWith(this.#origin.viewport, id) ?? null;
    }

    /**
     * What it recorded, seen by `camera` instead: fog and post passes are left out, which are tuned to where the
     * scene's own camera stands. @internal
     */
    _seenBy(camera: CameraData3D): Scene3D {
        const seen = new Scene3D();
        seen.elapsed = this.elapsed;
        seen.#origin = this.#origin;
        seen._reads = this._reads;
        seen._ops = this._ops.filter((op) => op.kind !== "camera");
        seen._environment = this._environment;
        seen._shadows = this._shadows;
        seen._ground = this._ground;
        seen._indirect = this._indirect;
        seen._tone = this._tone;
        seen._lighting = this._lighting;
        return seen.camera(camera);
    }

    /** The simulations this scene reads, each with the uniforms every step so far had: what a backend replays them from. A scene of no clip takes them as constant. */
    sims(): readonly Sim3D[] {
        const origin = this.#origin;
        return recordedSims3D(this).map((sim) => ({
            key: sim.key,
            program: sim.program,
            track: {
                step: sim.program.step!, values: origin?.past.valuesOf(origin.viewport, sim) ?? [sim.uniforms],
                ...(sim.surfaces.length > 0 && (origin?.past.surfacesOf(origin.viewport, sim) ?? { surfaces: sim.surfaces })),
            },
        }));
    }

    /** True when nothing would be drawn (no mesh, light or other drawable, and no environment behind them); the node then skips the whole 3D pass. */
    isEmpty(): boolean {
        return this.issues.length === 0 && !this._environment?.background && !this._ops.some((op) => DRAWABLE_KINDS.has(op.kind));
    }

    /** Throws if `push` and `pop` are unbalanced, so a mismatched scope fails loudly rather than silently reparenting everything after it. A `Node3D` walk brackets `begin`/`end` itself, so this catches hand-built scenes. */
    assertBalanced(): void {
        if (this._depth !== 0) {
            const verb = this._depth > 0 ? "unclosed begin()" : "extra end()";
            throw new Error(
                `Scene3D has ${Math.abs(this._depth)} ${verb}.`,
            );
        }
    }
}
