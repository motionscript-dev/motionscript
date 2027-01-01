import { AssetNotLoadedError } from "@/assets/errors";
import { getNodeDescriptor } from "@/document/node-decorator";
import { declareMembers, property } from "@/attributes/properties/decorator";
import { motionBlurProperty, optionalVector3Property, quaternionProperty } from "@/attributes/properties/typed";
import { motionBlurGiven, type MotionBlur, type MotionBlurResolved } from "@/attributes/motion/motion-blur";
import {
    resolveVector3,
    type Euler3, type EulerOrder, type Quaternion, type Vector3, type Vector3Input,
} from "@/render3d/vector3";
import type { RenderContext3D } from "@/render3d/render-context3d";
import { Scene3D } from "@/render3d/scene3d";
import { declare3DResources, declareOn3D } from "@/render3d/tracking";
import { lerpOn3D, type On3D } from "@/render3d/on3d";
import { settledPlace } from "./settled";
import type { AssetScope } from "@/assets/scope";
import { multiply4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import type { Shadow3D, Transform3D } from "@/render3d/transform";
import { Node, type NodeConfig, type NodeDimension, type NodeProps } from "@/components/trees/node/node";
import type { Command, CommandArgs } from "@/tween/command";
import { command } from "@/tween/command-decorator";
import type { EasingFunction } from "@/tween/ease/type";
import type { TweenStepper } from "@/tween/stepper";
import type { PropSlot } from "@/props/slot";
import { PropWatch } from "@/props/watch";

export interface Node3DProps extends NodeProps {
    /** Position in the parent's local space. A scalar sets all three axes. */
    position: Vector3Input;
    x: number;
    y: number;
    z: number;
    /** Euler rotation in **degrees**, matching 2D `rotation`; ignored when {@link quaternion} is set. */
    rotation: Vector3Input | Euler3;
    /** Rotation about one axis, in **degrees**. Same names as 2D's. */
    rotationX: number;
    rotationY: number;
    rotationZ: number;
    /** The order the Euler axes are applied in. Default `"XYZ"`. */
    rotationOrder: EulerOrder;
    /** Unit quaternion; wins over {@link rotation}. Use it for tumbles where Euler would gimbal. */
    quaternion: Quaternion;
    /** Per-axis scale; a scalar scales uniformly. Default 1. */
    scale: Vector3Input;
    scaleX: number;
    scaleY: number;
    scaleZ: number;
    /** World-space point to orient toward, applied after {@link position}; wins over {@link rotation} and {@link quaternion}. */
    lookAt: Vector3Input | undefined;
    /** What it stands on: it goes straight down from its `position` until its lowest point touches. Not for cameras. */
    on: On3D | null | undefined;
    /** Hide without removing: the cached renderer object stays alive. */
    visible: boolean;
    /** Shadow participation. Unset, a mesh casts and receives, but for what light comes from (see {@link Shadow3D}); `true` casts whatever it is, `false` opts out, `"cast"`/`"receive"` are one half. */
    shadow: Shadow3D | undefined;
    /** How much of what the object moves on the screen within a frame it smears across, in degrees, as a 2D node's. Unset it is its parent's, up to the viewport's and the scene's. */
    motionBlur: MotionBlur | undefined;
    /** Draw-order override, for tuning transparent sorting. */
    renderOrder: number;
}

/** A 3D parent's own coordinates for where its children sit (graph units, say). Position only, as a 2D `ChildPlane`. Answered by the parent ({@link Node3D._spaceOf}, or `Canvas3D._spaceOf` for the viewport's own children). */
export interface ChildSpace3D {
    /** A child's `x`/`y`/`z` as a point in the parent's local space. */
    toLocal(x: number, y: number, z: number): Vector3;
}

/** A parent that may place its 3D children in coordinates of its own: a `Node3D`, or a 3D viewport. */
interface SpaceHolder3D {
    _spaceOf(child: Node3D | null): ChildSpace3D | null;
}

/** The coordinates `node`'s parent places it by, or `null` when they are the parent's local space. The parent may be a 3D node or the viewport holding it. */
/** @internal */
export function parentSpaceOf(node: Node3D): ChildSpace3D | null {
    const parent = node.parent as Partial<SpaceHolder3D> | null;
    return typeof parent?._spaceOf === "function" ? parent._spaceOf(node) : null;
}

/** One of a 3D node's own axes. */
export type Axis3D = "x" | "y" | "z";

/** A length along one axis: a number, or `"fill"` for the parent's inside box on that axis, read live. */
export type Extent3D = number | "fill";

/** The room a 3D parent keeps for its children, in its own space: what a child's `"fill"` extent spans. */
export interface InsideBox3D {
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    /** Where the box's centre is; its origin unless said. */
    readonly center: Vector3;
}

/** The inside box of `node`'s parent, or `null` when the parent keeps none. */
/** @internal */
export function parentInsideOf(node: Node3D): InsideBox3D | null {
    const parent = node.parent;
    return parent instanceof Node3D ? parent._insideBox() : null;
}

/** Where `node`'s `x`/`y`/`z` put it in its parent's local space: through the parent's own coordinates, then onto the centre of its inside box on each axis the node fills. `null` when that is the point as given. */
/** @internal */
export function parentPlacementOf(node: Node3D): ((x: number, y: number, z: number) => Vector3) | null {
    const space = parentSpaceOf(node);
    const box = parentInsideOf(node);
    const center = box && (box.center.x !== 0 || box.center.y !== 0 || box.center.z !== 0) ? box.center : null;
    const filled = center ? node._filledAxes() : null;
    if (!space && !filled) return null;
    return (x, y, z) => {
        const p = space ? space.toLocal(x, y, z) : { x, y, z };
        if (!filled || !center) return p;
        return {
            x: filled.has("x") ? p.x + center.x : p.x,
            y: filled.has("y") ? p.y + center.y : p.y,
            z: filled.has("z") ? p.z + center.z : p.z,
        };
    };
}

/** What a filling extent reads with no inside box above it: one metre. */
const UNFILLED = 1;

const SIZE_AXES: Readonly<Record<string, Axis3D>> = { width: "x", height: "y", depth: "z" };
const BOX_SIZE: Readonly<Record<Axis3D, "width" | "height" | "depth">> = { x: "width", y: "height", z: "depth" };

/** The axis an extent entry named `key` runs along when it does not say: `width` x, `height` y, `depth` z. */
/** @internal */
export function extentAxisOf(key: string): Axis3D | undefined {
    return SIZE_AXES[key];
}

/** The binding a `"fill"` extent holds, tagged with its axis so a node can tell which of its axes fill, and with the keyword it was written as. */
interface FillBinding {
    (): number;
    readonly axis: Axis3D;
    readonly keyword: "fill";
}

function isFillBinding(fn: unknown): fn is FillBinding {
    return typeof fn === "function" && typeof (fn as Partial<FillBinding>).axis === "string";
}

/** What {@link Node3D.transform3D} reads. */
const PLACE = ["x", "y", "z", "rotationX", "rotationY", "rotationZ", "rotationOrder", "quaternion", "scaleX", "scaleY", "scaleZ", "lookAt", "visible", "shadow", "renderOrder", "on"] as const;
type Placed = readonly [number, number, number, number, number, number, EulerOrder, Quaternion, number, number, number, Vector3Input | undefined, boolean, Shadow3D | undefined, number, On3D | null | undefined];

/** The three axis props each vector prop distributes into, in order. */
const VECTOR_SUGAR: Readonly<Record<string, readonly [string, string, string]>> = {
    position: ["x", "y", "z"],
    rotation: ["rotationX", "rotationY", "rotationZ"],
    scale: ["scaleX", "scaleY", "scaleZ"],
};

/**
 * A thing in 3D space, the root of the 3D scene graph: the sibling of {@link Node2D}, with the same tree,
 * `to()`/`set()`, refs, context and clock inherited from {@link Node}. Only placement and drawing differ: a 3D node is
 * placed by its transform, with no padding, anchor or flex. The one link between sizes is the inside box: a parent may
 * keep one ({@link _insideBox}), and a child's extent entry set to `"fill"` spans it on its axis, live.
 *
 *   Canvas3D({ orbit: 30, children: [Group3D({ ref: rig, children: [Box3D(...)] })] })
 *   rig().to({ data: { rotationY: 360, y: 1 }, duration: 2 });
 *
 * Axes are scalars and vectors are sugar: `x`/`y`/`z`, `rotationX/Y/Z` and `scaleX/Y/Z` are the real props (named as in
 * 2D) and `position`, `rotation`, `scale` distribute into them, as `Node2D` distributes `size`. That is what makes
 * `to({ y: 3 })` work: a single vector prop would have nothing to interpolate on the other axes.
 *
 * Lives only under a `Canvas3D` (the one node holding both dimensions); a `Rect` parent throws (see
 * {@link Node.acceptsChild}). Every 3D node type is a `component3d` lowering onto this class and drawing from its `render`.
 */
export class Node3D<P extends Node3DProps = Node3DProps> extends Node<P> {
    get dimension(): NodeDimension { return "3d"; }

    declare x: number;
    declare y: number;
    declare z: number;

    declare rotationX: number;
    declare rotationY: number;
    declare rotationZ: number;
    declare rotationOrder: EulerOrder;

    declare quaternion: Quaternion;

    declare scaleX: number;
    declare scaleY: number;
    declare scaleZ: number;

    declare lookAt: Vector3Input | undefined;
    declare on: On3D | null | undefined;
    declare visible: boolean;
    declare shadow: Shadow3D | undefined;
    declare motionBlur: MotionBlur | undefined;
    declare renderOrder: number;

    constructor(props?: NodeConfig<any, P>) {
        super(props);
        // Distributed before `initProps`, which applies only registered props: a `position` left in the bag would be dropped.
        this.initProps(distributeVectors(props) as NodeConfig<any, P>);
        this.adoptChildrenProp(props);
    }

    /** Animate the position, whichever axes are given; the rest stay where they are. */
    moveTo(args: CommandArgs<{ x?: number; y?: number; z?: number }> & { duration: number }): Command<P> {
        return this.to({ data: stated(args.data) as Partial<P>, duration: args.duration, easing: args.easing });
    }

    /** Animate the Euler rotation, in degrees, whichever axes are given. */
    rotateTo(
        args: CommandArgs<{ rotationX?: number; rotationY?: number; rotationZ?: number }> & { duration: number },
    ): Command<P> {
        return this.to({ data: stated(args.data) as Partial<P>, duration: args.duration, easing: args.easing });
    }

    /** Animate the scale: `scale` on every axis, and any axis given beside it on that one. */
    scaleTo(
        args: CommandArgs<{ scale?: number; scaleX?: number; scaleY?: number; scaleZ?: number }> & { duration: number },
    ): Command<P> {
        return this.to({ data: stated(args.data) as Partial<P>, duration: args.duration, easing: args.easing });
    }

    /** This node's position, composed from the axis props. */
    get position(): Vector3 {
        return { x: this.x, y: this.y, z: this.z };
    }
    set position(value: Vector3Input) {
        this.set({ position: value } as never);
    }

    /** This node's Euler rotation in degrees, composed from the axis props. */
    get rotation(): Euler3 {
        return { x: this.rotationX, y: this.rotationY, z: this.rotationZ, order: this.rotationOrder };
    }
    set rotation(value: Vector3Input | Euler3) {
        this.set({ rotation: value } as never);
    }

    /** This node's scale, composed from the axis props. */
    get scale(): Vector3 {
        return { x: this.scaleX, y: this.scaleY, z: this.scaleZ };
    }
    set scale(value: Vector3Input) {
        this.set({ scale: value } as never);
    }

    /** Distributes the vector sugar into axis props, then writes as usual (like `Node2D.set`'s `size`): `position` has no slot, so it becomes three writes. An explicit axis in the same call wins, so `{ position: p, y: 0 }` means what it reads like. */
    override set(props: { [K in keyof P]?: P[K] | (() => P[K]) }): void {
        super.set(distributeVectors(props) as typeof props);
    }

    /** The tween half of the same rule: expanded here so `to({ position })` and `to({ x, y, z })` produce identical steppers. An extent going to `"fill"` moves toward what it will fill, live, and binds there at the end. */
    override _prepareStep(to: Partial<P>, duration: number, easing?: EasingFunction): TweenStepper {
        const target = distributeVectors(to) as Record<string, unknown>;
        const extents = this._extentAxes;
        if (!extents) return super._prepareStep(target as Partial<P>, duration, easing);
        let rest = target;
        const fills: [string, Axis3D][] = [];
        for (const key in target) {
            const axis = extents.get(key);
            if (axis === undefined || target[key] !== "fill") continue;
            if (rest === target) rest = { ...target };
            delete rest[key];
            fills.push([key, axis]);
        }
        const stepper = super._prepareStep(rest as Partial<P>, duration, easing);
        if (fills.length === 0) return stepper;
        return this._fillStepper(stepper, fills, duration, easing);
    }

    /** A filling extent becomes a binding to the parent's inside box, so it follows every change to it. */
    override _writeProp(field: string, value: unknown): void {
        if (value === "fill") {
            const axis = this._extentAxes?.get(field);
            if (axis !== undefined) {
                super._writeProp(field, this._fillBinding(axis));
                return;
            }
        }
        super._writeProp(field, value);
    }

    /** This node's placement in the renderer's vocabulary, sampled fresh each frame from the prop slots. `quaternion` is emitted only when set away from identity: it wins over `rotation` in a {@link Transform3D}, so always sending it would make `rotation` do nothing. */
    protected transform3D(): Transform3D {
        const place = parentPlacementOf(this);
        let watch = this._place;
        if (!watch?.reads(this)) watch = this._place = PropWatch.of(this, PLACE);
        // One that stands still is one object, frame after frame.
        const stays = watch !== null && !watch.changed() && place === null, before = this._placed;
        const v = (watch?.values ?? PLACE.map((key) => this[key])) as unknown as Placed;
        const q = v[7], turned = q.x === 0 && q.y === 0 && q.z === 0 && q.w === 1 ? undefined : q;
        if (stays && before && before.quaternion === turned) return before;
        const placed: Transform3D = {
            position: place ? place(v[0], v[1], v[2]) : { x: v[0], y: v[1], z: v[2] },
            rotation: { x: v[3], y: v[4], z: v[5], order: v[6] },
            quaternion: turned,
            scale: { x: v[8], y: v[9], z: v[10] },
            lookAt: v[11], visible: v[12], shadow: v[13], renderOrder: v[14],
        };
        if (v[15] && this._stands()) placed.on = v[15];
        this._placed = place ? undefined : placed;
        return placed;
    }

    /** @internal Whether its `on` is what it stands on. A camera has none, and a component may mean something else by it. */
    _stands(): boolean {
        return true;
    }

    declare private _place: PropWatch | null | undefined;
    declare private _placed: Transform3D | undefined;

    /** The coordinates `child`'s `x`/`y`/`z` are in, or `null` for this node's local space. A `null` child is one not here yet. */
    /** @internal */
    _spaceOf(_child: Node3D | null): ChildSpace3D | null {
        return null;
    }

    /** The room this node keeps for its children, which their `"fill"` extents span; `null` for none. */
    /** @internal */
    _insideBox(): InsideBox3D | null {
        return null;
    }

    /** The transform on this node's *group* (the scope its children nest in); defaults to its own placement. A camera answers identity and places itself instead: three aims a camera's -Z at `lookAt` but a plain group's +Z, so the group transform would point the shot backwards. */
    protected groupTransform(): Transform3D {
        return this.transform3D();
    }

    /** @internal From the space this node draws in to its scene's: every transform from the viewport down to it, read live. */
    _sceneMatrix(): Matrix4 {
        const above = this.parent instanceof Node3D ? this.parent._sceneMatrix() : null;
        const given = this.groupTransform(), own = transformMatrix4(given.on ? settledPlace(this) ?? given : given, above);
        return above ? multiply4(above, own) : own;
    }

    /** @internal From this node's own space to its scene's, for another node to find it by. A camera draws in its parent's space but stands somewhere of its own. `null` when that cannot be told. */
    _standsAt(): Matrix4 | null {
        return this._sceneMatrix();
    }

    /** @internal What holds the scene this node is in: two nodes with the same one can find each other. */
    _sceneHolder(): Node {
        const parent = this.parent;
        return parent instanceof Node3D ? parent._sceneHolder() : parent ?? this;
    }

    /** Draws this node's own contribution (a `ctx.draw(...)` for geometry, `ctx.light(...)` for a light, nothing for a plain {@link Group3D}); children are recorded after it, nested inside its transform. */
    protected renderSelf(ctx: RenderContext3D): void { }

    /** Records this node and its subtree into `ctx`. An invisible node still opens its scope: `visible: false` is a renderer-side flag on a live object, so hiding and showing rebuilds no GPU resources, where skipping the walk would sweep the subtree out of the cache. */
    render(ctx: RenderContext3D): void {
        // The editor's flag folds into `visible` (honoured by the picking walk) rather than adding a second "do not show"
        // flag; the scope still opens, as above.
        if (this.hidden) {
            ctx.begin({ id: this.id, name: this.key, transform: { ...this.groupTransform(), visible: false }, time: this._recordedTime() });
            ctx.end();
            return;
        }
        const motionBlur = motionBlurGiven() ? (this.motionBlur as MotionBlurResolved | undefined) : undefined;
        ctx.begin({ id: this.id, name: this.key, transform: this.groupTransform(), time: this._recordedTime(), motionBlur });
        ctx.recorded(this.id, () => this.renderSelf(ctx), (error) => this._leftOut(error));
        for (const child of this._children) {
            if (child instanceof Node3D) child.render(ctx);
        }
        ctx.end();
    }

    /** What {@link renderSelf} records, never {@link render}: placement lives on the group scope, so moving a node doesn't change what it declares. */
    declareAssets(assets: AssetScope): void {
        if (this.on && this._stands()) declareOn3D(this.on, assets, `${this.id}|on`);
        if (this.renderSelf === Node3D.prototype.renderSelf) return;
        declare3DResources(this._recordSelf(), assets, this.id);
    }

    /** @internal What {@link renderSelf} records, in a scene of its own. */
    _recordSelf(): Scene3D {
        const scene = new Scene3D();
        try {
            this.renderSelf(scene);
        } catch (error) {
            if (error instanceof AssetNotLoadedError) throw error;
            throw new Error(this._leftOut(error), { cause: error });
        }
        return scene;
    }

    /** What to say of a drawing that threw. A component's author wrote it, so it has to say which. */
    private _leftOut(error: unknown): string {
        return `"${getNodeDescriptor(this.constructor as never)?.key ?? this.constructor.name}" is left out, since its drawing failed: ${error instanceof Error ? error.message : String(error)}`;
    }

    /** The extent entries of this node's type, by the axis each runs along; set on the prototype by its factory. */
    declare _extentAxes: ReadonlyMap<string, Axis3D> | undefined;

    /** The axes an extent of this node fills now, or `null` for none. Read off the slots, so a seek that restores a binding is seen. */
    /** @internal */
    _filledAxes(): ReadonlySet<Axis3D> | null {
        const extents = this._extentAxes;
        if (!extents) return null;
        let out: Set<Axis3D> | null = null;
        for (const key of extents.keys()) {
            const fn = (this.__cells?.slots.get(key) as PropSlot<unknown> | undefined)?.binding();
            if (isFillBinding(fn)) (out ??= new Set()).add(fn.axis);
        }
        return out;
    }

    /** @internal */
    _fillBinding(axis: Axis3D): FillBinding {
        const read = () => {
            const box = parentInsideOf(this);
            return box ? box[BOX_SIZE[axis]] : UNFILLED;
        };
        return Object.assign(read, { axis, keyword: "fill" as const });
    }

    /** `stepper` with each of `fills` moving from where it is toward the live size it fills, bound to it at the end. */
    private _fillStepper(stepper: TweenStepper, fills: readonly [string, Axis3D][], duration: number, easing?: EasingFunction): TweenStepper {
        const slots = fills.map(([key, axis]) => {
            const slot = this.__cells!.slots.get(key) as PropSlot<unknown>;
            const from = (this as unknown as Record<string, unknown>)[key];
            return { key, slot, from: typeof from === "number" ? from : undefined, bind: this._fillBinding(axis) };
        });
        const apply = (t: number): void => {
            if (t >= 1) {
                for (const { key, bind } of slots) super._writeProp(key, bind);
                return;
            }
            const eased = easing ? easing(t) : t;
            for (const { slot, from, bind } of slots) {
                const to = bind();
                slot.set(from === undefined ? to : from + (to - from) * eased);
            }
        };
        let elapsed = 0;
        return {
            seek: (e: number) => {
                elapsed = e;
                stepper.seek(e);
                apply(duration > 0 ? Math.min(e / duration, 1) : 1);
            },
            advance: (dt: number): boolean => {
                elapsed += dt;
                const done = stepper.advance(dt);
                apply(duration > 0 ? Math.min(elapsed / duration, 1) : 1);
                return done && elapsed >= duration;
            },
        };
    }
}

declareMembers(Node3D, {
    x: property({ default: 0 }),
    y: property({ default: 0 }),
    z: property({ default: 0 }),
    rotationX: property({ default: 0 }),
    rotationY: property({ default: 0 }),
    rotationZ: property({ default: 0 }),
    rotationOrder: property({ default: "XYZ" }),
    quaternion: quaternionProperty(),
    scaleX: property({ default: 1 }),
    scaleY: property({ default: 1 }),
    scaleZ: property({ default: 1 }),
    lookAt: optionalVector3Property("snap"),
    on: property({ tween: lerpOn3D }),
    visible: property({ default: true }),
    shadow: property(),
    motionBlur: motionBlurProperty(),
    renderOrder: property({ default: 0 }),

    moveTo: command({ args: ["x", "y", "z"] }),
    rotateTo: command({ args: ["rotationX", "rotationY", "rotationZ"] }),
    scaleTo: command({
        args: [{ key: "scale", kind: "number", min: 0, step: 0.05, unit: "×" }, "scaleX", "scaleY", "scaleZ"],
    }),
});

/** Expands `position`/`rotation`/`scale` into axis props; the bag is returned untouched when it names none. A **binding** expands into three bindings each taking one component of the resolved vector, so `position={() => lift()}` stays reactive rather than frozen at bind time. */
function distributeVectors<T extends object>(props: T | undefined): T | undefined {
    if (!props) return props;

    let out: Record<string, unknown> | undefined;

    for (const key in VECTOR_SUGAR) {
        const value = (props as Record<string, unknown>)[key];
        if (value === undefined) continue;

        out ??= { ...(props as Record<string, unknown>) };
        delete out[key];

        const axes = VECTOR_SUGAR[key];

        if (typeof value === "function") {
            const read = value as () => Vector3Input;
            for (let i = 0; i < 3; i++) {
                const axis = axes[i];
                if (out[axis] !== undefined) continue;
                out[axis] = () => componentOf(resolveVector3(read()), i);
            }
            continue;
        }

        const vector = resolveVector3(value as Vector3Input);
        for (let i = 0; i < 3; i++) {
            const axis = axes[i];
            if (out[axis] === undefined) out[axis] = componentOf(vector, i);
        }

        // `order` rides on an Euler and has nowhere else to go.
        if (key === "rotation") {
            const order = (value as Euler3).order;
            if (order !== undefined && out.rotationOrder === undefined) out.rotationOrder = order;
        }
    }

    return (out as T) ?? props;
}

/** `data` without the keys left unstated, so a tween never aims an axis at `undefined`. */
function stated<T extends object>(data: T | undefined): Partial<T> {
    const out: Partial<T> = {};
    for (const key in data) if (data[key] !== undefined) out[key] = data[key];
    return out;
}

function componentOf(vector: Vector3, index: number): number {
    return index === 0 ? vector.x : index === 1 ? vector.y : vector.z;
}
