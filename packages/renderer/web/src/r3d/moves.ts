// Where everything of a 3D scene stood a frame ago, beside where it stands: what the renderer's motion blur goes by.

import { inheritMotionBlur, type CameraData3D, type MotionBlurResolved, type Scene3D, type Scene3DOp, type Transform3D } from "@motionscript/core";

/** A scene's motion blur, as its viewport has it. */
export interface Motion3D {
    before: Scene3D;
    blur: MotionBlurResolved | null;
    /** Nothing of it is blurred: only a post pass asks how far it moved. */
    asked?: true;
    /** The part of it one of a frame's samples covers. */
    share: number;
    /** The image what moves goes to by itself. */
    ghosts?: number;
}

/** What a transform says of its movement: where it was, unless it stayed, and the blur its node has of its own. */
export interface Move3D {
    was?: Transform3D;
    blur?: BlurWords;
}

/** Of a frame's movement how much it smears across, how much of that across the picture and up it, and where it sits. */
export type BlurWords = readonly [amount: number, x: number, y: number, phase: number];

/** Names each op of a scene the same from one frame to the next: by its node, and which of the node's ops it is. */
class Places {
    private readonly open: { path: string; ops: number }[] = [{ path: "", ops: 0 }];
    private readonly times = new Map<string, number>();

    private get top() { return this.open[this.open.length - 1]; }

    push(t: Transform3D | undefined): string {
        const base = t?.key ?? `${this.top.path}/${this.top.ops++}`;
        // One node may be drawn several times.
        const nth = this.times.get(base) ?? 0;
        this.times.set(base, nth + 1);
        const path = nth > 0 ? `${base}*${nth}` : base;
        this.open.push({ path, ops: 0 });
        return path;
    }

    pop(): void {
        if (this.open.length > 1) this.open.pop();
    }

    op(kind: string): string {
        return `${this.top.path}|${this.top.ops++}${kind}`;
    }
}

type Ways = { position?: unknown; rotation?: unknown; quaternion?: unknown; scale?: unknown; lookAt?: unknown };

function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
    const [p, q] = [a, b] as Record<string, unknown>[], keys = Object.keys(p);
    return keys.length === Object.keys(q).length && keys.every((k) => p[k] === q[k]);
}

const stayed = (a: Ways, b: Ways) => same(a.position, b.position) && same(a.rotation, b.rotation) && same(a.quaternion, b.quaternion) && same(a.scale, b.scale) && same(a.lookAt, b.lookAt);

export class Moves {
    readonly blur: BlurWords;
    private readonly was = new Map<string, Transform3D | CameraData3D | undefined>();
    private readonly places = new Places();
    private readonly blurs: (MotionBlurResolved | null)[];

    constructor(private readonly motion: Motion3D) {
        this.blur = this.words(motion.blur);
        this.blurs = [motion.blur];
        const places = new Places();
        for (const op of motion.before.ops()) {
            if (op.kind === "push") this.was.set(places.push(op.transform), op.transform);
            else if (op.kind === "pop") places.pop();
            else if (op.kind === "camera") this.was.set(places.op(op.kind), op.camera);
            else if (op.kind !== "light") this.was.set(places.op(op.kind), op.transform);
        }
    }

    private words(blur: MotionBlurResolved | null): BlurWords {
        if (!blur) return [0, 1, 1, 0];
        const { share } = this.motion;
        // A sample's part lies about its own time.
        return [(blur.amount / 360) * share, blur.x, blur.y, share < 1 ? 0 : blur.phase];
    }

    private from(place: string, now: Transform3D | undefined): Transform3D | undefined {
        if (!this.was.has(place)) return undefined;
        const was = (this.was.get(place) ?? {}) as Transform3D;
        return stayed(was, now ?? {}) ? undefined : was;
    }

    push(t: Transform3D | undefined): Move3D {
        const was = this.from(this.places.push(t), t), outer = this.blurs[this.blurs.length - 1];
        const blur = inheritMotionBlur(t?.motionBlur, outer);
        this.blurs.push(blur);
        return { was, ...(blur !== outer && { blur: this.words(blur) }) };
    }

    pop(): void {
        this.places.pop();
        if (this.blurs.length > 1) this.blurs.pop();
    }

    /** Of what is drawn; its place is counted, so each is asked about once. */
    op(op: Exclude<Scene3DOp, { kind: "push" | "pop" | "camera" | "light" }>): Move3D {
        return { was: this.from(this.places.op(op.kind), op.transform) };
    }

    camera(): CameraData3D | undefined {
        return this.was.get(this.places.op("camera")) as CameraData3D | undefined;
    }
}
