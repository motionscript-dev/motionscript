import type { PropCells, PropHost } from "./host";
import { _observer, type PropSlot } from "./slot";

/** Some of a host's props read off their slots, each frame in one go, and whether any holds another value than when last read. @internal */
export class PropWatch {
    readonly values: unknown[] = [];
    /** The writes there had been when last read, and which of the slots were bound then. */
    private _writes = -1;
    private readonly _bound: number[] = [];

    private constructor(private readonly _cells: PropCells, private readonly _slots: readonly PropSlot<unknown>[]) { }

    /** `null` where one of `names` isn't read off a slot of `host`'s own. */
    static of(host: PropHost, names: readonly string[]): PropWatch | null {
        const cells = host.__cells, slots: PropSlot<unknown>[] = [];
        if (!cells) return null;
        for (const name of names) {
            const slot = cells.slots.get(name) as PropSlot<unknown> | undefined;
            if (!slot || !cells.layout.serves(host, name)) return null;
            slots.push(slot);
        }
        return new PropWatch(cells, slots);
    }

    /** Whether it still reads `host`: a disposed one gives up its slots. */
    reads(host: PropHost): boolean {
        return host.__cells === this._cells;
    }

    /** Reads the props into {@link values}: each, or only those that are bound where none was written to since. */
    changed(): boolean {
        const { values, _slots: slots, _bound: bound } = this, { writes } = this._cells;
        const all = writes !== this._writes || _observer !== null;
        let changed = values.length === 0;
        if (all) bound.length = 0;
        // Until all are read: one that throws leaves the rest to read again.
        this._writes = -1;
        for (let k = 0, n = all ? slots.length : bound.length; k < n; k++) {
            const i = all ? k : bound[k], value = slots[i].get();
            if (all && slots[i].isBound()) bound.push(i);
            if (value !== values[i]) changed = true;
            values[i] = value;
        }
        this._writes = writes;
        return changed;
    }
}
