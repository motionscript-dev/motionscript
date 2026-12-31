import type { Node } from "@/components/trees/node/node";
import type { NodeEditorStates } from "@/components/trees/node/node-editor-state";
import { Node3D } from "@/components/trees/three/node3d";
import { LAYOUT_SLOT, observeSlots, PRESENCE_PREFIX, STRUCTURE_SLOT, unobserved } from "@/props/observer";
import type { PropSlot } from "@/props/slot";
import { programKey3D } from "@/render3d/gpu";
import type { ShaderUniforms3D } from "@/render3d/shader";
import {
    lerpSimUniforms3D, recordedSims3D, sameSimUniforms3D, simSteps3D, type RecordedSim3D, type SimPast3D,
} from "@/render3d/sims";
import type { ClipDocument } from "@/document/types";
import type { Scene3D } from "@/render3d/scene3d";
import type { ClipInstance } from "./clip-instance";
import { clipFrameToTime, clipTimeToFrame } from "./frame-time";
import { isViewport3D, type Viewport3D } from "./node-picking3d";

/** The uniforms one simulation had, step by step, as far as any frame has asked. */
interface Track {
    readonly driven: boolean;
    readonly values: ShaderUniforms3D[];
    /** The first step whose uniforms are not step 0's. */
    changesAt: number;
}

/**
 * A clip's simulations' past. A backend replays a simulation from its first step, so it needs the uniforms every step
 * had, which are the clip's at earlier times. They are read from a second instance of the clip: the live one is being
 * drawn, and holds what an editor wrote on it. A simulation nothing in the clip drives costs no evaluation.
 *
 * Between two frames a step takes the blend of theirs, so a step's uniforms depend on the document and the frame
 * rate, never on which frame asked first.
 *
 * A 3D scene on a clock of its own is read as it was at its last step from an instance that stands there.
 *
 * What its 3D scenes are like at rest is read the same way, from an instance of the clip without its commands, and where a
 * node that is gone last was from the same one.
 */
export class SimPast implements SimPast3D {
    constructor(
        private readonly _live: ClipInstance,
        private readonly _fps: number,
        private readonly _replicate: () => ClipInstance,
        private readonly _stillClip: () => ClipDocument,
        private readonly _build: (clip: ClipDocument) => ClipInstance,
    ) { }

    /** When the frame being drawn is, while the tree may stand at a part of it or at the one before. */
    shownAt: number | null = null;
    /** When the tree stands. */
    evaluatedAt = 0;
    /** What the tree was last attached with. */
    editor: NodeEditorStates | undefined;
    /** Whether scenes on a clock of their own are shown as they are now: in a tree read for its own time, and while one is changed by hand. */
    everyFrame = false;

    held(viewport: Node, fps: number): Scene3D | null {
        const key = this.everyFrame ? undefined : this._live.ownerKeyOf(viewport);
        const start = viewport._startsAt();
        if (key === undefined || start === undefined) return null;
        const here = this.evaluatedAt;
        const at = start + simSteps3D((this.shownAt ?? here) - start, 1 / fps) / fps;
        // The tree stands at the step itself.
        if (Math.abs(at - here) <= 1e-9) return null;
        return unobserved(() => {
            const clip = this._heldAt(key, at);
            const host = viewportOf(clip, key);
            const scene = clip.run(() => host?._scene3D());
            const past = host?._simPast();
            if (!host || !scene || !past) return null;
            const ids = builtIds(clip, this._live), theirs = new Map([...ids].map(([own, live]) => [live, own]));
            return scene._standsIn(viewport, host, {
                valuesOf: (_, sim) => past.valuesOf(host, { ...sim, node: theirs.get(sim.node) ?? sim.node }),
                atRest: () => this.atRest(viewport),
                held: () => null,
                lastWith: (_, id) => this.lastWith(viewport, id),
            }, ids);
        });
    }

    atRest(viewport: Node): Scene3D | null {
        const key = isViewport3D(viewport) ? this._live.ownerKeyOf(viewport) : undefined;
        if (key === undefined) return null;
        let scene = this._rests.get(key);
        if (scene === undefined) {
            this._rests.set(key, null);
            scene = this._isDriven(viewport as Viewport3D, viewport) ? this._readAtRest(key) : null;
            this._rests.set(key, scene);
        }
        return scene;
    }

    lastWith(viewport: Node, id: string): Scene3D | null {
        const span = this._live.rowSpan(id), key = this._live.ownerKeyOf(viewport), now = this._live.presentAt;
        if (!span || key === undefined || (now >= span.start && now < span.end)) return null;
        const at = now < span.start ? span.start : Math.max(span.start, clipFrameToTime(Math.ceil(clipTimeToFrame(span.end, this._fps)) - 1, this._fps));
        const known = `${key}\n${id}\n${at}`;
        let scene = this._lasts.get(known);
        if (scene === undefined) this._lasts.set(known, scene = viewportOf(this._replicaAt(at), key)?._scene3D() ?? null);
        return scene;
    }

    valuesOf(viewport: Node, sim: RecordedSim3D): readonly ShaderUniforms3D[] {
        const now = [sim.uniforms];
        if (!isViewport3D(viewport)) return now;
        const owner = sim.node === "" ? viewport : nodeUnder(viewport, sim.node);
        const start = owner?._startsAt();
        const viewportKey = this._live.ownerKeyOf(viewport);
        const ownerKey = owner && this._live.ownerKeyOf(owner);
        if (!owner || start === undefined || viewportKey === undefined || ownerKey === undefined) return now;

        const id = simId(ownerKey, sim);
        const key = `${viewportKey}\n${id}`;
        let track = this._tracks.get(key);
        if (!track) {
            track = { driven: this._isDriven(viewport, owner), values: [], changesAt: Infinity };
            this._tracks.set(key, track);
        }
        if (!track.driven) return now;

        const step = sim.program.step!;
        const last = simSteps3D(sim.elapsed, step);
        const { values } = track;
        while (values.length <= last) {
            const from = values.length;
            let k = from;
            let value = this._uniformsAt(viewportKey, id, start, start + k * step);
            // Not drawn at this step: it keeps what it last had, or starts from what it first has.
            if (value === undefined && from > 0) value = values[from - 1];
            while (value === undefined && k < last) value = this._uniformsAt(viewportKey, id, start, start + ++k * step);
            if (value === undefined) return now;
            for (let i = from; i <= k; i++) values.push(value);
            if (track.changesAt === Infinity && !sameSimUniforms3D(values[0], value)) track.changesAt = from;
        }
        return last < track.changesAt ? [values[0]] : values.slice(0, last + 1);
    }

    /** The clip changed: nothing read from it holds. */
    reset(): void {
        this._tracks.clear();
        this._samples.clear();
        this._driving = null;
        this._replica?.dispose();
        this._replica = null;
        this._replicaTime = -1;
        this._rests.clear();
        this._lasts.clear();
        for (const held of this._helds.values()) held.at = NaN;
    }

    dispose(): void {
        this.reset();
        this._still?.dispose();
        this._still = null;
        for (const { clip } of this._helds.values()) clip.dispose();
        this._helds.clear();
    }

    private readonly _rests = new Map<string, Scene3D | null>();
    private readonly _lasts = new Map<string, Scene3D | null>();
    /** Kept over a change to the clip, which most often leaves it as it is or is a small one to it. */
    private _still: ClipInstance | null = null;

    /** An instance for each viewport with a clock, since what its textures draw is read as the frame is drawn; `at` is when it stands, `NaN` for a clip that has changed. */
    private readonly _helds = new Map<string, { clip: ClipInstance; at: number; editor: NodeEditorStates | undefined }>();

    private _heldAt(key: string, at: number): ClipInstance {
        let held = this._helds.get(key);
        if (held && Number.isNaN(held.at) && !held.clip.update(this._live.clip, this._live.duration)) {
            held.clip.dispose();
            held = undefined;
        }
        if (!held) this._helds.set(key, held = { clip: this._replicate(), at: NaN, editor: undefined });
        if (held.at !== at || held.editor !== this.editor) {
            Object.assign(held, { at, editor: this.editor });
            held.clip.attach(at, this.editor);
            held.clip.evaluateAt(at);
        }
        // What it measures may have come in since.
        held.clip.layout();
        return held.clip;
    }

    private _readAtRest(viewportKey: string): Scene3D | null {
        const clip = this._stillClip();
        if (this._still && !this._still.update(clip, this._still.duration)) {
            this._still.dispose();
            this._still = null;
        }
        const still = (this._still ??= this._build(clip));
        still.attach(0);
        still.evaluateAt(0);
        still.layout();
        return viewportOf(still, viewportKey)?._scene3D() ?? null;
    }

    private readonly _tracks = new Map<string, Track>();
    /** By viewport, then by time: what each simulation it draws had. */
    private readonly _samples = new Map<string, Map<number, ReadonlyMap<string, ShaderUniforms3D>>>();
    private _driving: ReadonlySet<PropSlot<unknown>> | null = null;
    private _replica: ClipInstance | null = null;
    private _replicaTime = -1;

    /**
     * Whether anything its drawing reads can change over the clip. A read that is the same at every time takes the same
     * branch at every time, so one drawing sees every read there is.
     */
    private _isDriven(viewport: Viewport3D, owner: Node): boolean {
        const writes = (this._driving ??= new Set(this._live.placedCommands().flatMap((placed) => [...placed.writes])));
        const sceneWide = owner === viewport;
        let driven = false;
        observeSlots({
            read: (slot) => {
                if (writes.has(slot) || slot._name.startsWith(PRESENCE_PREFIX)) driven = true;
                // Recording a whole scene always reads the children it draws.
                else if (slot._name === STRUCTURE_SLOT) driven ||= !sceneWide;
                else if (slot._name === LAYOUT_SLOT) driven ||= writes.size > 0;
            },
            write: () => { },
            clock: () => { driven = true; },
        }, () => {
            if (sceneWide) viewport._scene3D();
            else if (owner instanceof Node3D) owner._recordSelf();
        });
        return driven;
    }

    private _uniformsAt(viewportKey: string, id: string, start: number, seconds: number): ShaderUniforms3D | undefined {
        const frame = clipTimeToFrame(seconds, this._fps);
        const whole = Math.floor(frame);
        const from = Math.max(start, clipFrameToTime(whole, this._fps));
        const before = this._sample(viewportKey, from).get(id);
        if (frame === whole || seconds <= from || before === undefined) return before;
        const to = clipFrameToTime(whole + 1, this._fps);
        const after = this._sample(viewportKey, to).get(id);
        return after === undefined ? before : lerpSimUniforms3D(before, after, (seconds - from) / (to - from));
    }

    private _sample(viewportKey: string, seconds: number): ReadonlyMap<string, ShaderUniforms3D> {
        let byTime = this._samples.get(viewportKey);
        if (!byTime) this._samples.set(viewportKey, byTime = new Map());
        let sample = byTime.get(seconds);
        if (!sample) byTime.set(seconds, sample = this._read(viewportKey, seconds));
        return sample;
    }

    private _replicaAt(seconds: number): ClipInstance {
        const replica = (this._replica ??= this._replicate());
        if (this._replicaTime !== seconds) {
            this._replicaTime = seconds;
            replica.attach(seconds);
            replica.evaluateAt(seconds);
            replica.layout();
        }
        return replica;
    }

    private _read(viewportKey: string, seconds: number): ReadonlyMap<string, ShaderUniforms3D> {
        const out = new Map<string, ShaderUniforms3D>();
        const replica = this._replicaAt(seconds);
        const viewport = viewportOf(replica, viewportKey);
        const scene = viewport?._scene3D();
        if (!viewport || !scene) return out;
        for (const sim of recordedSims3D(scene)) {
            const owner = sim.node === "" ? viewport : nodeUnder(viewport, sim.node);
            const ownerKey = owner && replica.ownerKeyOf(owner);
            if (ownerKey !== undefined) out.set(simId(ownerKey, sim), sim.uniforms);
        }
        return out;
    }
}

/** What the nodes a composite made in `clip` are called in `live`, whose own have ids of their own. */
function builtIds(clip: ClipInstance, live: ClipInstance): Map<string, string> {
    const own = new Map<string, string>(), ids = new Map<string, string>();
    clip.forEachOwner((node, key) => { if (key.includes("/")) own.set(key, node.id); });
    if (own.size === 0) return ids;
    live.forEachOwner((node, key) => {
        const id = own.get(key);
        if (id !== undefined && id !== node.id) ids.set(id, node.id);
    });
    return ids;
}

/** A sim by what stays put between two builds of one clip: its node's owner key, where an id a composite made does not. */
function simId(ownerKey: string, sim: RecordedSim3D): string {
    return `${ownerKey}|${programKey3D(sim.program)}`;
}

function viewportOf(clip: ClipInstance, viewportKey: string): Viewport3D | undefined {
    let viewport: Node | undefined;
    clip.forEachOwner((node, key) => { if (key === viewportKey) viewport = node; });
    return isViewport3D(viewport) ? viewport : undefined;
}

function nodeUnder(at: Node, id: string): Node | undefined {
    for (const child of at._allChildren) {
        if (child.id === id) return child;
        const below = nodeUnder(child, id);
        if (below) return below;
    }
    return undefined;
}
