import type { Node } from "@/components/trees/node/node";
import { Node3D } from "@/components/trees/three/node3d";
import { LAYOUT_SLOT, observeSlots, PRESENCE_PREFIX, STRUCTURE_SLOT } from "@/props/observer";
import type { PropSlot } from "@/props/slot";
import { programKey3D } from "@/render3d/gpu";
import type { ShaderUniforms3D } from "@/render3d/shader";
import {
    lerpSimUniforms3D, recordedSims3D, sameSimUniforms3D, simSteps3D, type RecordedSim3D, type SimPast3D,
} from "@/render3d/sims";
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
 */
export class SimPast implements SimPast3D {
    constructor(
        private readonly _live: ClipInstance,
        private readonly _fps: number,
        private readonly _replicate: () => ClipInstance,
    ) { }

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

    private _read(viewportKey: string, seconds: number): ReadonlyMap<string, ShaderUniforms3D> {
        const out = new Map<string, ShaderUniforms3D>();
        const replica = (this._replica ??= this._replicate());
        if (this._replicaTime !== seconds) {
            this._replicaTime = seconds;
            replica.attach(seconds);
            replica.evaluateAt(seconds);
            replica.layout();
        }
        let viewport: Node | undefined;
        replica.forEachOwner((node, key) => { if (key === viewportKey) viewport = node; });
        if (!isViewport3D(viewport)) return out;
        const scene = viewport._scene3D();
        if (!scene) return out;
        for (const sim of recordedSims3D(scene)) {
            const owner = sim.node === "" ? viewport : nodeUnder(viewport, sim.node);
            const ownerKey = owner && replica.ownerKeyOf(owner);
            if (ownerKey !== undefined) out.set(simId(ownerKey, sim), sim.uniforms);
        }
        return out;
    }
}

/** A sim by what stays put between two builds of one clip: its node's owner key, where an id a composite made does not. */
function simId(ownerKey: string, sim: RecordedSim3D): string {
    return `${ownerKey}|${programKey3D(sim.program)}`;
}

function nodeUnder(at: Node, id: string): Node | undefined {
    for (const child of at._allChildren) {
        if (child.id === id) return child;
        const below = nodeUnder(child, id);
        if (below) return below;
    }
    return undefined;
}
