import { fillOps } from "@/attributes/shape/fill/registry";
import { cameraMatrix, identity, multiply, nodeLocalMatrix, type Matrix2D } from "@/attributes/layout/matrix2d";
import type { Vector2 } from "@/attributes/layout/vector2";
import type { Size2D } from "@/attributes/layout/size";
import type { Scene3D } from "@/render3d/scene3d";
import type { TransformState } from "./descriptors/transform";
import type { Graphics2D } from "./graphics2d";
import type { MeasureContext2D } from "./measure-context";
import { NullRenderContext } from "./null-render-context";
import type { NodeRenderState, RenderContext2D } from "./render-context2d";

/** Where every node of a clip was drawn a frame ago, and what its 3D viewports held: what a motion blur is measured from. */
export class MotionTrace extends NullRenderContext {
    constructor(private readonly measurer: MeasureContext2D) {
        super();
    }

    /** From a node's own space to its scene's, once per time it was drawn (a repeater draws its children several times). */
    readonly nodes = new Map<string, Matrix2D[]>();
    readonly scenes = new Map<string, Scene3D>();

    override measureText(...args: Parameters<MeasureContext2D["measureText"]>): Size2D {
        return this.measurer.measureText(...args);
    }

    override begin(state: NodeRenderState): void {
        super.begin(state);
        const above = this.stack[this.stack.length - 1];
        this.stack.push(above);
        const places = this.nodes.get(state.id);
        if (places) places.push(above);
        else this.nodes.set(state.id, [above]);
        this.at.push(this.nodes.get(state.id)!.length - 1);
    }

    override end(): void {
        this.stack.pop();
        this.at.pop();
        super.end();
    }

    override transform(state: Partial<TransformState>): RenderContext2D {
        const { x = 0, y = 0, width = 0, height = 0, pivot } = state;
        const local = state.matrix
            ?? nodeLocalMatrix(x, y, state.rotation ?? 0, state.scale ?? 1, (pivot?.x ?? 0) * (width / 2), -(pivot?.y ?? 0) * (height / 2));
        const world = multiply(this.stack[this.stack.length - 1], local);
        this.stack[this.stack.length - 1] = world;
        const at = this.at[this.at.length - 1];
        if (at !== undefined) this.nodes.get(this.currentNodeId())![at] = world;
        return this;
    }

    override beginCamera(viewport: { x: number; y: number; width: number; height: number }, lookAt: Vector2, zoom: number, heading: number): void {
        this.stack.push(multiply(this.stack[this.stack.length - 1], cameraMatrix(viewport.x, viewport.y, lookAt, zoom, heading)));
    }

    override endCamera(): void {
        this.stack.pop();
    }

    protected override drawGraphics(graphics: Graphics2D): void {
        const id = this.currentNodeStack[this.currentNodeStack.length - 1];
        if (id === undefined) return;
        for (const op of graphics.ops()) {
            if (op.kind !== "fill") continue;
            for (const fill of fillOps.resolve(op.fills) as readonly { type: string; scene?: Scene3D }[]) {
                if (fill.type === "canvas3D" && fill.scene && !this.scenes.has(id)) this.scenes.set(id, fill.scene);
            }
        }
    }

    private readonly stack: Matrix2D[] = [identity()];
    /** Which of its node's places each open scope is. */
    private readonly at: number[] = [];
}
