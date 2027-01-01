import type { Node } from "@/components/trees/node/node";
import type { NodeEditorStates } from "@/components/trees/node/node-editor-state";
import { Node3D } from "@/components/trees/three/node3d";
import { LAYOUT_SLOT, observeSlots, PRESENCE_PREFIX, STRUCTURE_SLOT, unobserved } from "@/props/observer";
import type { PropSlot } from "@/props/slot";
import { programKey3D } from "@/render3d/gpu";
import { surfaceSpec3D, type FoundSurface3D } from "@/render3d/surfaces3d";
import type { ShaderUniforms3D } from "@/render3d/shader";
import {
    lerpSimUniforms3D, recordedSims3D, sameSimUniforms3D, simSteps3D, type RecordedSim3D, type SimPast3D, type SimTrack3D,
} from "@/render3d/sims";
import type { ClipDocument } from "@/document/types";
import { Scene3D } from "@/render3d/scene3d";
import type { ClipInstance } from "./clip-instance";
import { clipFrameToTime, clipTimeToFrame } from "./frame-time";
import { isViewport3D, type Viewport3D } from "./node-picking3d";

/** The uniforms one simulation had, step by step, as far as any frame has asked. */
interface Track {
    readonly driven: boolean;
    readonly values: ShaderUniforms3D[];
    /** The first step whose uniforms are not step 0's. */
    changesAt: number;
    /** Its surfaces by name, as they first were, and those that were otherwise at some frame since. */
    readonly surfaces: Map<string, FoundSurface3D>;
    readonly reshaped: Set<string>;
}

/** What a simulation had at one time. */
type Had = Pick<RecordedSim3D, "uniforms" | "surfaces">;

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
                surfacesOf: (_, sim) => past.surfacesOf(host, { ...sim, node: theirs.get(sim.node) ?? sim.node }),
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
        const track = this._trackOf(viewport, sim), now = [sim.uniforms];
        if (!track) return now;
        const { values } = track, last = simSteps3D(sim.elapsed, sim.program.step!);
        return last < track.changesAt ? [values[0]] : values.slice(0, last + 1);
    }

    surfacesOf(viewport: Node, sim: RecordedSim3D): Pick<SimTrack3D, "surfaces" | "reshaped"> {
        const track = this._trackOf(viewport, sim);
        if (!track) return { surfaces: sim.surfaces };
        return { surfaces: sim.surfaces.map((now) => track.surfaces.get(now.name) ?? now), reshaped: [...track.reshaped] };
    }

    /** What `sim` had up to where it is; `null` where that is what it has now. */
    private _trackOf(viewport: Node, sim: RecordedSim3D): Track | null {
        if (!isViewport3D(viewport)) return null;
        const owner = sim.node === "" ? viewport : nodeUnder(viewport, sim.node);
        const start = owner?._startsAt();
        const viewportKey = this._live.ownerKeyOf(viewport);
        const ownerKey = owner && this._live.ownerKeyOf(owner);
        if (!owner || start === undefined || viewportKey === undefined || ownerKey === undefined) return null;

        const id = simId(ownerKey, sim);
        const key = `${viewportKey}\n${id}`;
        let track = this._tracks.get(key);
        if (!track) {
            track = { driven: this._isDriven(viewport, owner, sim), values: [], changesAt: Infinity, surfaces: new Map(), reshaped: new Set() };
            this._tracks.set(key, track);
        }
        if (!track.driven) return null;

        const step = sim.program.step!;
        const last = simSteps3D(sim.elapsed, step);
        const { values } = track;
        this._unsettled = false;
        const at = (k: number): ShaderUniforms3D | undefined => this._uniformsAt(viewportKey, id, start, start + k * step, track);
        while (!this._unsettled && values.length <= last) {
            const from = values.length;
            let k = from;
            let value = at(k);
            // Not drawn at this step: it keeps what it last had, or starts from what it first has.
            if (value === undefined && from > 0) value = values[from - 1];
            while (value === undefined && k < last) value = at(++k);
            if (value === undefined) return null;
            for (let i = from; i <= k; i++) values.push(value);
            if (track.changesAt === Infinity && !sameSimUniforms3D(values[0], value)) track.changesAt = from;
        }
        // What stands on a mesh that isn't here yet was not where it will have been.
        if (this._unsettled) {
            this._tracks.delete(key);
            return null;
        }
        return track;
    }

    /** The clip changed: nothing read from it holds. */
    reset(): void {
        this._tracks.clear();
        this._samples.clear();
        this._shapes.clear();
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
    private readonly _samples = new Map<string, Map<number, ReadonlyMap<string, Had>>>();
    private _unsettled = false;
    /** One for all the frames that have it, however often its mesh is made anew. */
    private readonly _shapes = new Map<string, FoundSurface3D>();
    private _driving: ReadonlySet<PropSlot<unknown>> | null = null;
    private _replica: ClipInstance | null = null;
    private _replicaTime = -1;

    /**
     * Whether anything its drawing reads can change over the clip. A read that is the same at every time takes the same
     * branch at every time, so one drawing sees every read there is.
     */
    private _isDriven(viewport: Viewport3D, owner: Node, sim?: RecordedSim3D): boolean {
        const writes = (this._driving ??= new Set(this._live.placedCommands().flatMap((placed) => [...placed.writes])));
        const sceneWide = owner === viewport;
        let driven = false, rows = false;
        observeSlots({
            read: (slot) => {
                if (writes.has(slot) || slot._name.startsWith(PRESENCE_PREFIX)) driven = true;
                // Recording a whole scene always reads the children it draws.
                else if (slot._name === STRUCTURE_SLOT) driven ||= !sceneWide && !rows;
                else if (slot._name === LAYOUT_SLOT) driven ||= writes.size > 0;
            },
            write: () => { },
            clock: () => { driven = true; },
        }, () => {
            if (sceneWide) viewport._scene3D();
            else if (owner instanceof Node3D) owner._recordSelf();
            const { surfaces = {} } = sim?.program.inputs ?? {}, named = Object.values(surfaces).map((of) => surfaceSpec3D(of).node).filter((of) => of !== undefined);
            if (named.length === 0) return;
            rows = true;
            // Where a node is as another sees it hangs on what is around both.
            if (owner instanceof Node3D) owner._sceneMatrix();
            for (const name of named) {
                const node = nodeUnder(viewport, name) ?? nodeUnder(viewport, name, "key");
                if (!(node instanceof Node3D) || !this._isAlwaysThere(node)) { driven = true; return; }
                // Which children it has only changes with their spans, but for what a component made.
                rows = this._live.rowSpan(node.id) !== undefined;
                node._sceneMatrix();
                node.render(new Scene3D());
            }
        });
        return driven;
    }

    /** Whether `node`, and all that is ever in it, is there for the whole clip. */
    private _isAlwaysThere(node: Node): boolean {
        const whole = (span: { start: number; end: number } | undefined) => !!span && span.start <= 0 && span.end >= this._live.duration;
        const { nodes } = this._live.clip, inside = new Set([node.id]);
        for (let size = 0; size < inside.size;) {
            size = inside.size;
            for (const row of nodes) if (row.parentId !== null && inside.has(row.parentId)) inside.add(row.id);
        }
        inside.delete(node.id);
        return whole(this._live.spanOf(node)) && [...inside].every((id) => whole(this._live.rowSpan(id)));
    }

    private _uniformsAt(viewportKey: string, id: string, start: number, seconds: number, track: Track): ShaderUniforms3D | undefined {
        const had = (at: number) => {
            const sim = this._sample(viewportKey, at).get(id);
            for (const s of sim?.surfaces ?? []) {
                const first = track.surfaces.get(s.name);
                if (s.problem) continue;
                if (!first) track.surfaces.set(s.name, s);
                else if (first.shape !== s.shape) track.reshaped.add(s.name);
            }
            return sim?.uniforms;
        };
        const frame = clipTimeToFrame(seconds, this._fps);
        const whole = Math.floor(frame);
        const from = Math.max(start, clipFrameToTime(whole, this._fps));
        const before = had(from);
        if (frame === whole || seconds <= from || before === undefined) return before;
        const to = clipFrameToTime(whole + 1, this._fps);
        const after = had(to);
        return after === undefined ? before : lerpSimUniforms3D(before, after, (seconds - from) / (to - from));
    }

    private _sample(viewportKey: string, seconds: number): ReadonlyMap<string, Had> {
        let byTime = this._samples.get(viewportKey);
        if (!byTime) this._samples.set(viewportKey, byTime = new Map());
        let sample = byTime.get(seconds);
        if (!sample) {
            const read = this._read(viewportKey, seconds);
            if (!read.settled) this._unsettled = true;
            else byTime.set(seconds, read.had);
            return read.had;
        }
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

    private _read(viewportKey: string, seconds: number): { had: ReadonlyMap<string, Had>; settled: boolean } {
        const out = new Map<string, Had>();
        const replica = this._replicaAt(seconds);
        const viewport = viewportOf(replica, viewportKey);
        const scene = viewport?._scene3D();
        if (!viewport || !scene) return { had: out, settled: true };
        const sims = recordedSims3D(scene);
        for (const sim of sims) {
            const owner = sim.node === "" ? viewport : nodeUnder(viewport, sim.node);
            const ownerKey = owner && replica.ownerKeyOf(owner);
            if (ownerKey === undefined) continue;
            const id = simId(ownerKey, sim);
            out.set(id, { uniforms: sim.uniforms, surfaces: sim.surfaces.map((s) => {
                const key = `${id}|${s.name}|${s.problem ?? s.shape}`, known = this._shapes.get(key);
                if (!known) this._shapes.set(key, s);
                return known ?? s;
            }) });
        }
        return { had: out, settled: !(scene._unsettled() && sims.some((sim) => sim.surfaces.length > 0)) };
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
    return `${ownerKey}|${programKey3D(sim.program)}${/'*$/.exec(sim.key)![0]}`;
}

function viewportOf(clip: ClipInstance, viewportKey: string): Viewport3D | undefined {
    let viewport: Node | undefined;
    clip.forEachOwner((node, key) => { if (key === viewportKey) viewport = node; });
    return isViewport3D(viewport) ? viewport : undefined;
}

function nodeUnder(at: Node, id: string, by: "id" | "key" = "id"): Node | undefined {
    for (const child of at._allChildren) {
        if (child[by] === id) return child;
        const below = nodeUnder(child, id, by);
        if (below) return below;
    }
    return undefined;
}
