import { describe, expect, it } from "vitest";
import { Rect } from "@/components/builtins/geometry/geometry";
import { PropWatch } from "@/props/watch";
import { observeSlots } from "@/props/observer";

const watched = (props: object = {}) => {
    const node = new Rect({ x: 1, y: 2, ...props });
    return { node, watch: PropWatch.of(node, ["x", "y"])! };
};

describe("PropWatch", () => {
    it("says what changed since it last read", () => {
        const { node, watch } = watched();
        expect(watch.changed()).toBe(true);
        expect(watch.values).toEqual([1, 2]);
        expect(watch.changed()).toBe(false);
        node.set({ x: 5 });
        expect(watch.changed()).toBe(true);
        expect(watch.values).toEqual([5, 2]);
        node.set({ x: 5 });
        expect(watch.changed()).toBe(false);
    });

    it("reads a bound one each time, with nothing written", () => {
        let v = 1;
        const { node, watch } = watched({ y: () => v });
        watch.changed();
        v = 7;
        expect(watch.changed()).toBe(true);
        expect(watch.values).toEqual([1, 7]);
        node.set({ y: 7 });
        v = 9;
        expect(watch.changed()).toBe(false);
        node.set({ x: () => v });
        expect(watch.changed()).toBe(true);
        expect(watch.values).toEqual([9, 7]);
    });

    it("reads all of them again after one that threw", () => {
        let fails = false;
        const { node, watch } = watched({ x: () => { if (fails) throw new Error("no"); return 1; } });
        watch.changed();
        fails = true;
        node.set({ y: 8 });
        expect(() => watch.changed()).toThrow("no");
        fails = false;
        expect(watch.changed()).toBe(true);
        expect(watch.values).toEqual([1, 8]);
    });

    it("tells an observer of every one", () => {
        const { watch } = watched();
        watch.changed();
        const read: string[] = [];
        observeSlots({ read: (slot) => read.push(slot._name), write: () => { } }, () => watch.changed());
        expect(read).toEqual(["x", "y"]);
    });

    it("is none for a prop there isn't, and gives up a disposed node", () => {
        const { node, watch } = watched();
        expect(PropWatch.of(node, ["x", "nothing"])).toBeNull();
        expect(watch.reads(node)).toBe(true);
        node.dispose();
        expect(watch.reads(node)).toBe(false);
    });
});
