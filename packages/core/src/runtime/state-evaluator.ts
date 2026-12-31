import type { ProjectDocument, Track } from "@/document/project";
import { isAudioDocument } from "@/document/types";
import type { NodeEditorStates } from "@/components/trees/node/node-editor-state";
import type { Canvas2D } from "@/components/trees/root/canvas2d-node";
import type { Node } from "@/components/trees/node/node";
import { motionBlurGiven, type MotionBlurResolved } from "@/attributes/motion/motion-blur";
import { MotionTrace } from "@/render/motion-trace";
import { motionAsked3D } from "@/render3d/shader";
import type { MeasureContext2D } from "@/render/measure-context";
import type { RenderPass2D } from "@/render/render-context2d";
import type { ClipInstance, RuntimeScope } from "./clip-instance";
import { ClipStore } from "./clip-store";
import { clipFrameToTime } from "./frame-time";
import { LiveEdits } from "./live-edit";
import { frameTime, placeTracks, spansCovering, type TrackSpan } from "./placement";
import { sceneShutter, shutterClasses, shutterOffset, type Shutter, type ShutterClass } from "./subframes";

interface Slot {
    track: Track;
    span: TrackSpan;
    instance: ClipInstance | null;
    /** Where its nodes stood a frame before the one it is at, while one of them has a motion blur. */
    before: MotionTrace | null;
    /** The store's generation for the track when {@link instance} was last evaluated. */
    generation: number;
}

/**
 * Puts a project's tracks into the state for a frame, then lays out and draws the ones covering it, back to
 * front.
 *
 * Trees come from a {@link ClipStore}: a track's is built the first time it covers a frame (or taken as
 * discovery left it) and thereafter only asked for times, so a seek costs the same in either direction. The
 * store owns them; anything it does to one moves its generation, and this evaluates again. Overlapping tracks
 * composite by draw order alone, which lets a translucent track show the one beneath it.
 */
export class StateEvaluator {
    constructor(project: ProjectDocument, private readonly _scope: RuntimeScope, store?: ClipStore) {
        this._owned = store === undefined;
        this._store = store ?? new ClipStore(project, _scope, { assets: false, audio: false });
        this._slots = this._slotsFor(project.tracks, new Map());
        this._currentTrackId = firstVisual(this._slots)?.track.id ?? null;
    }

    /** What is being changed by hand, over the current track. */
    readonly edits = new LiveEdits(this);

    get currentFrame(): number {
        return this._currentFrame;
    }

    /**
     * Over a hole, the last one there was. An audio clip is a canvas drawing nothing, so it is never what an
     * editor picks from.
     */
    get currentTrackId(): string | null {
        return this._currentTrackId;
    }

    get currentCanvas(): Canvas2D | null {
        return this.currentInstance?.canvas ?? null;
    }

    get currentInstance(): ClipInstance | null {
        const slot = this._slotOf(this._currentTrackId);
        if (!slot?.instance) return null;
        return slot.instance === this._store.instanceOf(slot.track.id) ? slot.instance : null;
    }

    get activeTrackIds(): string[] {
        return this._active.map(slot => slot.track.id);
    }

    stateAt(frame: number): void {
        if (this._disposed) return;
        const target = Math.max(0, Math.floor(frame));
        const active = this._slotsToDraw(target);

        /**
         * Evaluation is idempotent, so a repeat would only cost. Compared by slot, not count: a swap can change which
         * tracks are on screen without changing how many.
         */
        if (!this._stale && !this._sampled && target === this._currentFrame && sameSlots(active, this._active)
            && active.every(slot => this._settled(slot))) {
            return;
        }

        this.edits.lift();
        this._active = active;
        const topmost = firstVisual([...active].reverse());
        if (topmost) this._currentTrackId = topmost.track.id;

        for (const slot of active) slot.instance = this._store.ensureBuilt(slot.track.id);
        for (const slot of active) {
            if (!slot.instance) continue;
            this._evaluate(slot, target - slot.span.startFrame);
            slot.generation = this._store.generationOf(slot.track.id);
        }

        this._currentFrame = target;
        this._stale = false;
        this._sampled = false;
        this.edits.lay();
    }

    /**
     * Puts the current track's tree back at the current frame if anything else has moved it: discovery walks the
     * same tree to its end, and leaves it there until the next paint. True when it had to.
     */
    restore(): boolean {
        const slot = this._slotOf(this._currentTrackId);
        if (this._disposed || !this.currentInstance || !slot || !this._active.includes(slot)) return false;
        if (!this._stale && this._settled(slot)) return false;
        this.stateAt(this._currentFrame);
        return true;
    }

    /**
     * Puts the tracks covering `frame` into the state `offset` frames from it (a fraction, either side): one subframe
     * of an export that samples the shutter. The nodes are the frame's own; only their props, clocks and motion move.
     * Call {@link stateAt} for the frame first, which seeds what a node remembers of the first frame it was on.
     */
    stateAtSample(frame: number, offset: number): void {
        this._toSample(frame, () => offset);
    }

    /** {@link stateAtSample} at a point `through` (0…1) `shutter`, or, without one, each track's own scene's. */
    stateThrough(frame: number, through: number, shutter?: Shutter): void {
        this._toSample(frame, (instance) => shutterOffset(through, shutter ?? sceneShutter(instance.canvas)));
    }

    private _toSample(frame: number, offset: (instance: ClipInstance) => number): void {
        if (this._disposed) return;
        if (this._stale || Math.max(0, Math.floor(frame)) !== this._currentFrame) this.stateAt(frame);
        this.edits.lift();
        for (const slot of this._active) {
            if (slot.instance) this._evaluate(slot, this._currentFrame - slot.span.startFrame, offset(slot.instance));
        }
        this.edits.lay();
        // What is in the trees is no frame's own: `stateAt` evaluates again, even for this frame.
        this._sampled = true;
    }

    /** The most samples a scene on the current frame asks for. */
    samples(): number {
        return Math.max(1, ...this._active.map((slot) => this._live(slot)?.canvas.samples ?? 1));
    }

    /** The nodes on the current frame whose shutter is not the one of what they are in. */
    shutterClasses(): ShutterClass[] {
        const out: ShutterClass[] = [];
        for (const slot of this._active) {
            const canvas = this._live(slot)?.canvas;
            if (!canvas) continue;
            for (const c of shutterClasses(canvas)) {
                const same = out.find((o) => o.shutter.angle === c.shutter.angle && o.shutter.phase === c.shutter.phase);
                if (same) same.nodeIds.push(...c.nodeIds);
                else out.push(c);
            }
        }
        return out;
    }

    layout(measurer: MeasureContext2D = this._scope.measurer): void {
        for (const slot of this._active) this._live(slot)?.layout(measurer);
        this.edits.unmeasured = false;
    }

    render(pass: RenderPass2D): void {
        for (const slot of this._active) {
            const instance = this._live(slot);
            if (!instance) continue;
            // What is changed by hand is not in the frame before, and would smear as far as it was dragged.
            pass.setMotion(slot.track.id === this._currentTrackId && this.edits.active ? null : slot.before);
            try {
                instance.render(pass);
            } finally {
                pass.setMotion(null);
            }
        }
    }

    invalidate(): void {
        this._stale = true;
    }

    /**
     * The store decides what each track keeps (see {@link ClipStore.setProject}); a store shared with a precomp
     * has already taken it, and taking it twice is a no-op.
     */
    setProject(next: ProjectDocument): void {
        if (this._disposed) return;
        this._store.setProject(next);
        const prior = new Map(this._slots.map(slot => [slot.track.id, slot]));
        this._slots = this._slotsFor(next.tracks, prior);

        const kept = new Set(this._slots);
        for (const id of this._editorStates.keys()) {
            if (!this._slotOf(id)) this._editorStates.delete(id);
        }

        /**
         * Keep drawing what survived until the next evaluation: a repaint can land in between, and an emptied set
         * would paint a blank frame over an edit.
         */
        this._active = this._active.filter(slot => kept.has(slot));
        if (!this._slotOf(this._currentTrackId)) {
            this._currentTrackId = firstVisual(this._slots)?.track.id ?? null;
        }
        this._stale = true;
    }

    setEditorStates(trackId: string, states: NodeEditorStates | undefined): void {
        if (states) this._editorStates.set(trackId, states);
        else this._editorStates.delete(trackId);
        this._stale = true;
    }

    dispose(): void {
        this._disposed = true;
        this._active = [];
        for (const slot of this._slots) slot.instance = null;
        if (this._owned) this._store.dispose();
    }

    private readonly _store: ClipStore;
    private readonly _owned: boolean;
    private _slots: Slot[];
    private _active: Slot[] = [];
    private _currentFrame = 0;
    private _currentTrackId: string | null;
    /** Kept apart from the frame, so "evaluate again" never reads as "frame -1". */
    private _stale = false;
    /** The trees hold a subframe's state (see {@link stateAtSample}). */
    private _sampled = false;
    private _disposed = false;
    private readonly _editorStates = new Map<string, NodeEditorStates>();

    private _slotsFor(tracks: readonly Track[], prior: ReadonlyMap<string, Slot>): Slot[] {
        const spans = placeTracks(tracks, this._scope.fps);
        return tracks.map((track, i) => {
            const old = prior.get(track.id);
            if (old) {
                old.track = track;
                old.span = spans[i];
                return old;
            }
            return { track, span: spans[i], instance: null, before: null, generation: -1 };
        });
    }

    private _slotOf(trackId: string | null): Slot | undefined {
        return trackId === null ? undefined : this._slots.find(slot => slot.track.id === trackId);
    }

    private _settled(slot: Slot): boolean {
        const id = slot.track.id;
        if (!slot.instance) return this._store.failed(id);
        return slot.instance === this._store.instanceOf(id) && slot.generation === this._store.generationOf(id);
    }

    private _live(slot: Slot): ClipInstance | null {
        return slot.instance && slot.instance === this._store.instanceOf(slot.track.id) ? slot.instance : null;
    }

    /**
     * Hold the final stack past the end of the project, so a frame parked beyond the last one keeps showing the
     * picture; a gap in the middle is a real hole and draws nothing.
     */
    private _slotsToDraw(frame: number): Slot[] {
        const spans = this._slots.map(slot => slot.span);
        let covering = spansCovering(spans, frame);
        if (covering.length === 0) {
            const last = Math.max(-1, ...spans.map(span => span.endFrame));
            if (frame > last && last >= 0) covering = spansCovering(spans, last);
        }
        return covering.map(span => this._slots[span.index]);
    }

    /**
     * The track runs on its own clock. The frame before is evaluated too and stamped as motion history: motion is
     * a property of the frame, not of the seek that reached it.
     */
    private _evaluate(slot: Slot, localFrame: number, offset?: number): void {
        const instance = slot.instance!;
        const fps = this._scope.fps;
        const dt = clipFrameToTime(1, fps);
        /**
         * Clamped so a frame held past the end shows where the track stops: a track can cut its clip short, and the
         * clip goes on past the cut.
         */
        const at = frameTime(localFrame, fps, slot.track.duration);
        const time = offset === undefined ? at : Math.max(0, frameTime(localFrame + offset, fps, slot.track.duration));
        instance.showing(at);
        instance.attach(time, this._editorStates.get(slot.track.id));

        const previous = Math.max(0, time - dt);
        instance.evaluateAt(previous, undefined, offset === undefined ? previous : at);
        instance.layout();
        instance.primeMotion(previous);
        slot.before = previous < time && (motionAsked3D() || motionBlurGiven() && hasMotionBlur(instance.canvas)) ? new MotionTrace(this._scope.measurer) : null;
        if (slot.before) instance.render(slot.before);

        instance.evaluateAt(time, undefined, at);
        instance.layout();
        instance.sample();
    }
}

function firstVisual(slots: readonly Slot[]): Slot | undefined {
    return slots.find(slot => !isAudioDocument(slot.track.clip));
}

function hasMotionBlur(node: Node): boolean {
    if (!node.mounted) return false;
    if ((node as { motionBlur?: MotionBlurResolved }).motionBlur !== undefined) return true;
    return node._allChildren.some(hasMotionBlur);
}

function sameSlots(a: readonly Slot[], b: readonly Slot[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
