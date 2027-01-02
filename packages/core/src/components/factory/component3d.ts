import type { DataNeeds } from "@/data/component";
import type { AssetScope } from "@/assets/scope";
import { getNodeDescriptor } from "@/document/node-decorator";
import { activeTheme, type ThemeScope } from "@/attributes/shape/fill/color/parser";
import type { Node } from "@/components/trees/node/node";
import { propEvolutionOf } from "@/document/prop-evolution";
import { extentAxisOf, Node3D, type Axis3D, type ChildSpace3D, type InsideBox3D } from "@/components/trees/three/node3d";
import { cameraMatrix4, type CameraData3D } from "@/render3d/camera";
import type { Graphics3D } from "@/render3d/graphics3d";
import type { LightData3D } from "@/render3d/light";
import { writeInstead3D } from "@/render3d/material-table";
import { identity4, type Matrix4 } from "@/render3d/matrix4";
import type { Scene3D } from "@/render3d/scene3d";
import type { RenderContext3D as SceneTarget } from "@/render3d/render-context3d";
import { environmentData3D, type Environment3D } from "@/render3d/environment";
import type { EnvironmentData3D, FogData3D } from "@/render3d/scene-settings";
import { declareEnvironment } from "@/render3d/tracking";
import type { Transform3D } from "@/render3d/transform";
import { resolveVector3 } from "@/render3d/vector3";
import type {
    Allowed, BuiltNode, CallProps3D, ChildView, Clock, Component, Element, Merge, RenderContext3D, Spec3D, StateSpec, Transform3DState,
} from "@/components/factory/api";
import { componentBase, finishComponent, lowering, type CoreSpec } from "@/components/factory/factory";
import type { TypeDef } from "@/components/factory/type-def";
import { childView, setKeyLookup } from "@/components/factory/views";
import { reading } from "@/components/trees/three/settled";
import { observeSlots } from "@/props/observer";
import { _observer, type PropSlot } from "@/props/slot";
import { PropWatch } from "@/props/watch";

setKeyLookup((n) => getNodeDescriptor(n.constructor as new () => object)?.key);

type AnySpec = Spec3D<string, any, any, any, any, any, any>;

interface Host3D extends Node3D {
    _ownTransform(): Transform3D;
}

/**
 * What `make` draws from the props `keys` name and from nothing else: the very drawing of the frame before where they
 * are the same. An object could have been written to since, so with one among them it is made again.
 */
export function drawnFrom(ctx: RenderContext3D, keys: readonly string[], make: () => Graphics3D): Graphics3D {
    const own = ctx as RenderContext3DImpl, theme = activeTheme();
    if (!own.watch?.reads(own.host)) own.watch = PropWatch.of(own.host, keys);
    const same = own.watch !== null && !own.watch.changed();
    if (same && own.drawn && own.theme === theme) return own.drawn;
    const drawn = make();
    own.drawn = own.watch?.values.some((value) => typeof value === "object" && value !== null) === false ? drawn : null;
    own.theme = theme;
    return drawn;
}

/** What a `render` drew from its state alone, to draw again while that is the same. */
interface Kept {
    readonly watch: PropWatch;
    readonly theme: ThemeScope;
    /** `null` once the state changed: one that moves is not kept each frame. */
    drawn: readonly Graphics3D[] | null;
}

/** What a 3D `render` draws into: the scene being built, with a camera placed where its node stands. */
class RenderContext3DImpl implements RenderContext3D {
    target: SceneTarget | null = null;
    /** Set when `render` asks for a camera: such a node is no group, and stands its camera instead. */
    camera3D = false;
    /** The camera the last `render` asked for. */
    lastCamera: CameraData3D | null = null;
    environment3D: EnvironmentData3D | null = null;
    declaring = false;
    data: {} = {};
    /** See {@link drawnFrom}. */
    watch: PropWatch | null = null;
    drawn: Graphics3D | null = null;
    theme: ThemeScope | null = null;
    /** All it drew since this was set, and whether it did more than draw, or asked for the time. */
    drew: Graphics3D[] | null = null;
    more = false;

    constructor(readonly host: Host3D) { }

    get time(): Clock {
        this.more = true;
        return this.host.time;
    }

    draw(graphics: Graphics3D | null | undefined): void {
        if (!graphics) return;
        this.target?.draw(graphics);
        this.drew?.push(graphics._asDrawn());
    }

    light(light: LightData3D): void {
        this.more = true;
        this.target?.light(light);
    }

    camera(camera: CameraData3D): void {
        this.more = this.camera3D = true;
        this.lastCamera = { ...this.host._ownTransform(), ...camera } as CameraData3D;
        this.target?.camera(this.lastCamera);
    }

    fog(fog: FogData3D | null): void {
        this.more = true;
        this.target?.fog(fog);
    }

    environment(environment: Environment3D | null): void {
        this.more = true;
        this.environment3D = environmentData3D(environment);
        this.target?.environment(environment);
    }
}

/**
 * A 3D component: placed by its transform, drawn with `Graphics3D`, lights and
 * cameras. Lowers onto a generated `Node3D` subclass; its children render
 * after it, in its space.
 */
export function component3d<
    const K extends string,
    const S extends StateSpec = {},
    const C = {},
    const A extends Allowed = null,
    const B extends Element = never,
    const D extends DataNeeds = {},
>(spec: Spec3D<K, Merge<Transform3DState, S>, S, C, A, B, D>): Component<K, Merge<Transform3DState, S>, C, A, Node3D, CallProps3D<Merge<Transform3DState, S>, BuiltNode<Merge<Transform3DState, S>, C, Node3D>>> {
    const s = spec as unknown as AnySpec;
    const l = lowering(s as unknown as CoreSpec, Node3D);
    const extents = extentsOf(l.spec.key, l.entries);

    // Known once the class is finished.
    let words: ReadonlySet<string> | undefined;
    const straysOf = (props: Record<string, unknown> | undefined): string[] | undefined => {
        words ??= new Set([...l.entries.keys(), ...l.builtIn.keys(), ...NO_ENTRY, ...Object.keys(propEvolutionOf(Generated)?.within ?? {})]);
        let out: string[] | undefined;
        for (const key in props) if (!words.has(key) && props[key] !== undefined) (out ??= []).push(key);
        return out;
    };

    // Data comes when it is loaded, and another node is not its state.
    const keeps = !s.data && ![...l.entries.values()].some((def) => def.editor.kind === "data" || def.editor.kind === "nodeRef");

    class Generated extends componentBase(Node3D, l) implements Host3D {
        declare _ctx3d: RenderContext3DImpl;
        declare _isCamera: boolean | undefined;
        /** `null` for one that draws from more than its state. */
        declare _kept: Kept | null | undefined;
        /** What it was given in code that it doesn't have; a document says its own (`timeline.issues()`). */
        declare _strays: readonly string[] | undefined;

        constructor(props?: Record<string, unknown>) {
            super(props);
            this._strays = straysOf(props);
            this._ctx3d = new RenderContext3DImpl(this);
        }

        protected override renderSelf(ctx: SceneTarget): void {
            for (const key of this._strays ?? NONE) {
                const message = `"${l.spec.key}" has no \`${key}\`: ${writeInstead3D(key, words!, "check its spelling.")} It is left out.`;
                (ctx as Partial<Pick<Scene3D, "issues">>).issues?.push({ kind: "missing", feature: `3d:prop:${key}`, message, nodeId: this.id });
            }
            if (!s.render) return;
            if (this.on && this._stands() && this._rendersCamera()) {
                (ctx as Partial<Pick<Scene3D, "issues">>).issues?.push({ kind: "data", feature: "3d:on", message: "A camera can't stand `on` something: it stays where its `position` or orbit puts it. Put it inside a `group3d` that has the `on`, with `upright: 1` to keep the camera level.", nodeId: this.id });
            }
            const c = this._ctx3d;
            const data = this._dataNow();
            if (data === null) return;
            // A node that asks where another stands has the scene recorded once more, itself in it.
            const before = c.target;
            c.data = data;
            c.target = ctx;
            try {
                reading(() => this._drawSelf(c));
            } finally {
                c.target = before;
            }
        }

        /** Runs `render`, or draws what it drew where that came of plain values that are what they were. */
        private _drawSelf(c: RenderContext3DImpl): void {
            const render = () => s.render!(c, this._view as never), kept = this._kept, theme = activeTheme();
            if (!keeps || kept === null || c.declaring || _observer !== null) return render();
            if (kept?.watch.reads(this)) {
                const changed = kept.watch.values.length > 0 && kept.watch.changed();
                if (changed || kept.theme !== theme) {
                    this._kept = { watch: kept.watch, theme, drawn: null };
                    return render();
                }
                if (kept.drawn) return kept.drawn.forEach((g) => c.target?.draw(g));
            }
            const read = new Set<string>();
            let own = true;
            const see = (slot: PropSlot<unknown>) => void (slot._cells !== null && slot._cells === this.__cells ? read.add(slot._name) : (own = false));
            const drew: Graphics3D[] = (c.drew = []);
            c.more = false;
            try {
                observeSlots({ read: see, write: () => void (own = false), clock: () => void (own = false) }, render);
            } finally {
                c.drew = null;
            }
            const watch = own && !c.more ? PropWatch.of(this, [...read]) : null;
            watch?.changed();
            // An object could be written to and stay the same one.
            this._kept = watch?.values.every((v) => (typeof v !== "object" || v === null) && typeof v !== "function") ? { watch, theme, drawn: drew } : null;
        }

        /** A node that stands a camera places the camera, not a group: its children stay in the parent's space. */
        protected override groupTransform(): Transform3D {
            return this._rendersCamera() ? {} : super.groupTransform();
        }

        override _stands(): boolean {
            return !l.entries.has("on");
        }

        _rendersCamera(): boolean {
            if (this._isCamera === undefined) {
                const c = this._ctx3d;
                const data = this._dataNow();
                if (data === null) return false;
                c.data = data;
                c.camera3D = false;
                try {
                    s.render?.(c, this._view as never);
                } catch {
                    return false; // Said where it draws.
                }
                this._isCamera = c.camera3D;
            }
            return this._isCamera;
        }

        declare _askedForCamera: boolean | undefined;

        /** A camera stands where what it renders puts it (an orbit round its target), not where its node is. */
        override _standsAt(): Matrix4 | null {
            if (!this._rendersCamera()) return super._standsAt();
            // Two cameras that each stand by the other stand nowhere.
            if (this._askedForCamera) return null;
            this._askedForCamera = true;
            const c = this._ctx3d, target = c.target;
            c.target = null;
            c.lastCamera = null;
            try {
                reading(() => s.render?.(c, this._view as never));
                return c.lastCamera && cameraMatrix4(c.lastCamera, this.parent instanceof Node3D ? this.parent._sceneMatrix() : identity4());
            } catch {
                return null; // Said where it draws.
            } finally {
                c.target = target;
                this._askedForCamera = false;
            }
        }

        _ownTransform(): Transform3D {
            return this.transform3D();
        }

        /** What `render` draws loads itself: its textures and models, and an environment map it sets. */
        override declareAssets(assets: AssetScope): void {
            const c = this._ctx3d;
            c.environment3D = null;
            c.data = this._dataNow() ?? {};
            c.declaring = true;
            try {
                super.declareAssets(assets);
            } finally {
                c.declaring = false;
            }
            declareEnvironment(c.environment3D, assets);
        }

        override _commandChildren(): readonly ChildView[] {
            return (this.children as Node[]).filter((c) => c instanceof Node3D).map(childView);
        }
    }

    if (extents.size > 0) {
        Object.defineProperty(Generated.prototype, "_extentAxes", { value: extents, configurable: true });
    }

    if (s.inside) {
        const inside = s.inside;
        (Generated.prototype as unknown as { _insideBox: () => InsideBox3D | null })._insideBox = function (this: Generated) {
            const box = inside(this._view as never);
            if (!box) return null;
            return { width: box.width, height: box.height, depth: box.depth, center: box.center === undefined ? ORIGIN : resolveVector3(box.center) };
        };
    }

    if (s.space) {
        const space = s.space;
        (Generated.prototype as unknown as { _spaceOf: (child: Node3D | null) => ChildSpace3D | null })._spaceOf = function (this: Generated) {
            return space(this._view as never);
        };
    }

    return finishComponent(Generated, l) as never;
}

const NONE: readonly string[] = [];
/** What any 3D node takes beside its entries. */
const NO_ENTRY = ["position", "rotation", "scale", "id", "key", "ref", "children", "variant"];
const ORIGIN = Object.freeze({ x: 0, y: 0, z: 0 });

/** Each extent entry's axis, said or read off its key, written back so a host sees it too. */
function extentsOf(key: string, entries: Map<string, TypeDef>): ReadonlyMap<string, Axis3D> {
    const out = new Map<string, Axis3D>();
    for (const [name, def] of entries) {
        if (def.editor.kind !== "extent") continue;
        const axis = (def.editor.axis as Axis3D | undefined) ?? extentAxisOf(name);
        if (axis === undefined) throw new TypeError(`${key}.${name}: an extent named neither width, height nor depth says its axis ("x", "y" or "z").`);
        if (def.editor.axis === undefined) entries.set(name, { ...def, editor: { ...def.editor, axis } });
        out.set(name, axis);
    }
    return out;
}
