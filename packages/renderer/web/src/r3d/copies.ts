import { activeTheme, type Graphics3DOp } from "@motionscript/core";
import type { EncodeReport, Writer } from "./writer";
import { isAsSent } from "./still-copies";

type InstancesOp = Extract<Graphics3DOp, { kind: "instances" }>;

/** A list at one place in the scene: the op that drew it last, or `null` where that is to be looked at each frame, the theme it did so in, what was sent of it, and how often it came out different. */
interface Slot { id: number; op: InstancesOp | null; theme: unknown; words: Uint32Array | null; changes: number; live: boolean }

/** After this many changes on end a list is taken for one that moves, and is no longer compared each frame... */
const MOVES = 3;
/** ...but this often, for when it stops. */
const AGAIN = 16;

/**
 * The lists of `instances` the renderer keeps across frames, as it does geometry: an id's places never change, and an id no draw
 * refers to in a frame is dropped by both. An op recorded once and drawn again is known by itself; one recorded afresh is compared
 * with what was last sent at the same place, so a component that builds the same list every frame sends it once too.
 */
export class CopyTable {
    private next = 1;
    private slots = new Map<string, Slot>();
    /** How many lists the last frame sent. */
    sent = 0;

    begin(): void {
        this.sent = 0;
        for (const s of this.slots.values()) s.live = false;
    }

    end(): void {
        for (const [k, s] of this.slots) if (!s.live) this.slots.delete(k);
    }

    /** Refers to the list `op` draws at `slot`, and brings it with `write` where the renderer hasn't got it. */
    write(w: Writer, slot: string, op: InstancesOp, report: EncodeReport, write: () => void): void {
        const known = this.slots.get(slot), theme = activeTheme();
        if (known) known.live = true;
        if (known && ((known.op === op && known.theme === theme) || (known.words && isAsSent(known.words, op.instances, op.colors)))) {
            known.changes = 0;
            if (known.op !== null) known.op = op;
            known.theme = theme;
            w.u(known.id);
            w.u(0);
            return;
        }
        const at = w.n, said = report.issues?.length ?? 0;
        w.u(0); w.u(1);
        write();
        // What is wrong with a list is said each frame.
        const drawn = (report.issues?.length ?? 0) > said ? null : op;
        // One that moves is held on to now and then, to compare the frame after with.
        const holds = !known || known.changes < MOVES || known.changes % AGAIN === 0;
        const words = holds || known.words ? w.slice(at + 2) : null;
        if (words && known?.words && same(words, known.words)) {
            w.n = at;
            w.u(known.id); w.u(0);
            known.op = drawn;
            known.theme = theme;
            known.changes = 0;
            return;
        }
        const id = this.next++;
        w.set(at, id);
        this.sent++;
        this.slots.set(slot, { id, op: drawn, theme, words: holds ? words : null, changes: known ? known.changes + 1 : 0, live: true });
    }
}

function same(a: Uint32Array, b: Uint32Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
