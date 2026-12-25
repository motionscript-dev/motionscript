import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Solid, solidTextOf, type RenderIssue } from "@motionscript/core";

import { type BuildSolid, connect, type ModelerExports } from "../modeler";
import { SolidCache, SolidStore } from "../solid-store";
import { AheadOfTime } from "../solid-worker";

// The web tsconfig has no Node types: read the files through an untyped import.
const { readFileSync } = await import("node:fs" as string);
let build: BuildSolid;
beforeAll(async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(new URL("../../../pkg/ms_model.wasm", import.meta.url)), {});
    build = connect(instance.exports as unknown as ModelerExports);
});

const wall = (door: number) => Solid.box({ width: 8, height: 3, depth: 0.3, part: "brick" })
    .subtract(Solid.box({ width: 1, height: 1.2, depth: 1 }).array({ count: 3, step: [2, 0, 0], centered: true }))
    .bevel(0.02)
    .subtract(Solid.box({ width: 1, height: 2, depth: 1, position: [door, -0.5, 0] }).named("door"));

describe("SolidStore", () => {
    let calls = 0, playing = false, clock = 0, took = 0;
    const store = (more: object = {}) => new SolidStore({
        letters: () => null,
        playing: () => playing,
        now: () => clock,
        build: (recipe) => {
            calls++;
            clock += took;
            return build(recipe);
        },
        ...more,
    });
    beforeEach(() => ([calls, playing, clock, took] = [0, false, 0, 0]));

    it("makes a mesh once, for every solid with that recipe", () => {
        const s = store(), issues: RenderIssue[] = [];
        const mesh = s.mesh(wall(0.1), "a", issues)!;
        expect(mesh.parts!.map((p) => p.name)).toEqual(["brick"]);
        expect(mesh.index!.length % 3).toBe(0);
        expect(s.mesh(wall(0.1), "b", issues)).toBe(mesh);
        expect(store().mesh(wall(0.1), "a", issues)).toBe(mesh);
        expect(calls).toBe(1);
        expect(issues).toEqual([]);
    });

    it("says which step is wrong, and which field, in the words it was built with", () => {
        const issues: RenderIssue[] = [];
        const wrong = Solid.box({ width: 4 }).subtract(Solid.torus({ radius: 1, segments: "many" as never }).named("ring"));
        expect(store().mesh(wrong, "node", issues)).toBeNull();
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ kind: "data", nodeId: "node", feature: "3d:solid:subtract > cut 1: ring (torus), segments" });
        expect(issues[0].message).toMatch(/^A solid is missing from the picture: subtract > cut 1: ring \(torus\), segments: `segments` /);
        // Known now, and told in every frame that draws it.
        const again: RenderIssue[] = [];
        store().mesh(wrong, "node", again);
        expect(again).toEqual(issues);
        expect(calls).toBe(1);
    });

    it("says what it noticed and draws the rest", () => {
        const issues: RenderIssue[] = [];
        const nothing = Solid.box().subtract(Solid.box({ width: 3, height: 3, depth: 3 }));
        expect(store().mesh(nothing, "", issues)?.index).toHaveLength(0);
        expect(issues[0].message).toMatch(/nothing is left here/);
    });

    it("names what makes playback slow, once, and what to do instead", () => {
        const s = store(), told: RenderIssue[][] = [];
        [playing, took] = [true, 40];
        for (let i = 0; i < 12; i++) {
            const issues: RenderIssue[] = [];
            s.begin();
            s.mesh(wall(0.2 + i / 100), "tower", issues);
            told.push(issues);
        }
        expect(told[2]).toEqual([]);
        expect(told[11]).toHaveLength(1);
        expect(told[11][0].message).toBe("A solid is built anew for every frame, 40 ms each, because `position` of subtract > cut 1: door (box) changes, so playback can't keep up. Animate the node's own `position`, `rotation` or `scale` instead, which cost nothing, or draw the part that moves as a node of its own.");
        const still: RenderIssue[] = [];
        for (let i = 0; i < 70; i++) {
            still.length = 0;
            s.begin();
            s.mesh(wall(0.31), "tower", still);
        }
        expect(still).toEqual([]);
    });

    it("takes no notice of quick builds, of many solids in one frame, or of an export", () => {
        const issues: RenderIssue[] = [];
        const run = (frames: number, per: number, at: number) => {
            const s = store();
            for (let f = 0; f < frames; f++) {
                s.begin();
                for (let i = 0; i < per; i++) s.mesh(Solid.box({ width: at + f / 100 + i / 1000 }).shell(0.1), "n", issues);
            }
        };
        [playing, took] = [true, 5];
        run(10, 1, 1);
        took = 100;
        run(1, 20, 2);
        playing = false;
        run(10, 1, 3);
        expect(issues).toEqual([]);
    });

    describe("while an edited solid takes long", () => {
        let live = true, end: () => void;
        const asked: string[] = [];
        const ahead = {
            ask: () => {},
            want: (key: string) => {
                asked.push(key);
                return new Promise<void>((resolve) => (end = resolve));
            },
        };
        const frame = (s: SolidStore, solid: Solid) => {
            s.begin();
            return s.mesh(solid, "a", []);
        };
        beforeEach(() => ([asked.length, live, took] = [0, true, 100]));

        it("shows the one before in a preview, and the right one once it is there", async () => {
            const s = store({ live: () => live, ahead });
            const before = frame(s, wall(0.301));
            expect(s.pending()).toBeNull();
            expect(frame(s, wall(0.302))).toBe(before);
            expect([calls, asked]).toEqual([1, [wall(0.302).key]]);
            const pending = s.pending();
            expect(pending).not.toBeNull();
            // As the worker does, by way of the cache.
            store().mesh(wall(0.302), "elsewhere", []);
            end();
            await pending;
            const after = frame(s, wall(0.302));
            expect(after).not.toBe(before);
            expect(after!.solid).toBe(wall(0.302).key);
            expect(s.pending()).toBeNull();
        });

        it("builds it at once for an export, a scene that is read, and what was quick", () => {
            const s = store({ live: () => live, ahead });
            frame(s, wall(0.311));
            live = false;
            expect(frame(s, wall(0.312))!.solid).toBe(wall(0.312).key);
            live = true;
            expect(s.mesh(wall(0.313), "", [])!.solid).toBe(wall(0.313).key);
            took = 2;
            const quick = store({ live: () => live, ahead });
            frame(quick, wall(0.314));
            expect(frame(quick, wall(0.315))!.solid).toBe(wall(0.315).key);
            expect(asked).toEqual([]);
        });

        it("takes an edit for one in playback too, but not a tween", () => {
            playing = true;
            const s = store({ live: () => live, ahead });
            for (let i = 0; i < 5; i++) frame(s, wall(0.321));
            expect(frame(s, wall(0.322))!.solid).toBe(wall(0.321).key);
            expect(frame(s, wall(0.322))!.solid).toBe(wall(0.321).key);
            for (const at of [0.323, 0.324, 0.325]) expect(frame(s, wall(at))!.solid).toBe(wall(at).key);
        });
    });

    it("tells all that is said about the edits of a sculpture, and each once in a tween", () => {
        const s = store();
        const told = (width: number) => {
            const issues: RenderIssue[] = [];
            const edits = [{ op: "sphere", radius: 1 }, ...[1, 2].map((i) => ({ op: "crease", name: `line ${i}`, points: [[-0.5, i / 9, 0], [0.5, i / 9, 0]], radius: width * i, depth: 0.01, onto: "front" }))];
            s.mesh(Solid.sculpt({ detail: 0.3, edits: edits as never }), "a", issues);
            return issues.map((i) => i.feature);
        };
        const first = told(0.02);
        expect(first.length).toBeGreaterThan(0);
        expect(new Set(first).size).toBe(first.length);
        expect(told(0.021)).toEqual(first);
    });

    it("leaves out a solid whose modeler is not there, with an issue", async () => {
        const issues: RenderIssue[] = [];
        const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
        const s = new SolidStore({ letters: () => null, playing: () => false });
        expect(s.mesh(wall(5), "n", issues)).toBeNull();
        expect(issues[0]).toMatchObject({ kind: "missing", feature: "3d:modeler", nodeId: "n" });
        await expect(s.load()).rejects.toThrow(/HTTP 404/);
        // Now its loader has said so.
        issues.length = 0;
        s.mesh(wall(5), "n", issues);
        expect(issues).toEqual([]);
        fetched.mockImplementation(async () => new Response(readFileSync(new URL("../../../pkg/ms_model.wasm", import.meta.url)), { headers: { "content-type": "application/wasm" } }));
        await s.load();
        expect(s.mesh(wall(5), "n", issues)).not.toBeNull();
        fetched.mockRestore();
    });

    it("asks the host for letters, and again when a font arrives", () => {
        let fonts = 0, asked = 0;
        const square = Float32Array.from([4, 0, 0, 60, 0, 60, 80, 0, 80]);
        const s = store({
            letters: () => ({
                fonts: () => fonts,
                has: () => true,
                textOutlines: (spec: { runs: { family: string; size: number }[] }) => {
                    asked++;
                    expect(spec.runs[0]).toMatchObject({ family: "Inter", size: 100 });
                    return { size: 100, lines: [], runs: [] };
                },
                mergeRings: () => square,
            }),
        });
        const plate = Solid.extrude({ path: { text: "I", fontSize: 0.5, fontFamily: "Inter" }, depth: 0.1 });
        const issues: RenderIssue[] = [];
        const mesh = s.mesh(plate, "", issues)!;
        const ys = Array.from(mesh.position as Float32Array).filter((_, i) => i % 3 === 1);
        // Down where it is shaped is up here, and 100 is 0.5.
        expect([Math.min(...ys), Math.max(...ys)]).toEqual([expect.closeTo(-0.4), 0]);
        s.mesh(plate, "", issues);
        expect(asked).toBe(1);
        fonts = 1;
        s.mesh(plate, "", issues);
        expect(asked).toBe(2);
        expect(solidTextOf({ text: "I", fontFamily: "Inter" })).toEqual({ text: "I", fontFamily: "Inter", fontSize: 1 });
    });
});

describe("a tube with a radius at each end", () => {
    const of = (radius: number | [number, number]) => {
        const issues: RenderIssue[] = [];
        const horn = Solid.tube({ points: [[0, 0, 0], [0.1, 0.5, 0], [0.4, 0.8, 0]], radius, segments: [12, 24] }).named("horn");
        const mesh = new SolidStore({ letters: () => null, playing: () => false, build }).mesh(horn, "it", issues)!;
        expect(issues).toEqual([]);
        return mesh;
    };

    it("follows the same line as one of a single radius, and ends as thin as it says", () => {
        const even = of(0.1), same = of([0.1, 0.1]), horn = of([0.1, 0.02]);
        expect(same.index!.length).toBe(even.index!.length);
        const box = (p: ArrayLike<number>) => [0, 1, 2].flatMap((k) => { const v = Array.from(p).filter((_, i) => i % 3 === k); return [Math.min(...v), Math.max(...v)]; });
        box(same.position).forEach((v, i) => expect(v).toBeCloseTo(box(even.position)[i], 2));
        const [, x, , y] = box(horn.position);
        expect(x).toBeLessThan(0.43);
        expect(y).toBeLessThan(0.83);
        expect(of([0, 0.1]).index!.length).toBeGreaterThan(0);
    });
});

describe("a solid with a wrong step", () => {
    const draw = (solid: Solid) => {
        const issues: RenderIssue[] = [];
        const mesh = new SolidStore({ letters: () => null, playing: () => false, build }).mesh(solid, "it", issues);
        return { mesh, issues, said: issues.map((i) => i.message), lacks: issues.map((i) => i.lacks) };
    };
    const wall = Solid.box({ width: 2, height: 1, depth: 0.4 });
    const body = { op: "sphere", name: "body", radius: 0.5 } as const;
    const onFront = (name: string, x: number) => ({ op: "crease", name, points: [[x - 0.2, 0.1, 0], [x, 0.1, 0]], radius: 0.05, depth: 0.02, onto: "front" }) as const;
    const same = (a: Solid, b: Solid) => expect(draw(a).mesh?.position).toEqual(draw(b).mesh!.position);

    it("is drawn without the step where that only finishes it", () => {
        const wrong = wall.bevel({ width: 0.05, segmnts: 3, wide: 1 } as never).move([0, 1, 0]);
        same(wrong, wall.move([0, 1, 0]));
        const { said, lacks } = draw(wrong);
        expect(said).toEqual([
            "A solid is drawn without one step: bevel, segmnts: a bevel has no `segmnts`; did you mean `segments`?",
            expect.stringMatching(/^A solid is drawn without one step: bevel, wide: a bevel has no `wide`/),
        ]);
        expect(lacks).toEqual(["detail", "detail"]);
    });

    it("is missing where the step is a form, a cut or a place, and all that is wrong is told", () => {
        for (const wrong of [
            wall.subtract(Solid.cylinder({ radius: 0.2, hight: 1 } as never)),
            wall.bend({ angle: 20, axes: "x" } as never),
            wall.shell({ thickness: "thin" } as never),
            wall.bevel({ width: 0.05, position: "left" } as never),
        ]) {
            const { mesh, lacks, said } = draw(wrong);
            expect(mesh).toBeNull();
            expect(lacks).toContain("object");
            expect(said[0]).toMatch(/^A solid is missing from the picture: /);
        }
        expect(draw(wall.bevel({ width: 0.05, segmnts: 3 } as never).subtract(Solid.box({ hight: 1 } as never))).said.join()).toMatch(/hight.*segmnts/);
    });

    it("keeps a sculpture without a touch or a detail laid on it that can't be made, also in a group", () => {
        const edits = [body, onFront("mouth", 0.9), { op: "sphere", name: "eye", radius: 0.05, position: [0.8, 0, 0], onto: "front" } as const, onFront("lip", 0.2)];
        const { said, lacks } = draw(Solid.sculpt({ edits }));
        expect(said).toEqual([
            expect.stringMatching(/^A solid is drawn without one step: sculpt: edit 2 `mouth`: `onto` "front" finds nothing at x 0.9/),
            expect.stringMatching(/^A solid is drawn without one step: sculpt: edit 3 `eye`: `onto` "front" finds nothing/),
        ]);
        expect(lacks).toEqual(["detail", "detail"]);
        same(Solid.sculpt({ edits }), Solid.sculpt({ edits: [body, onFront("lip", 0.2)] }));
        const head = (of: readonly object[]) => Solid.sculpt({ edits: [body, { op: "group", name: "head", position: [0, 0.6, 0], edits: of as never }] });
        expect(draw(head([body, onFront("mouth", 0.9)])).said).toEqual([expect.stringMatching(/sculpt: edit 2 `head`: edit 2 `mouth`: /)]);
        same(head([body, onFront("mouth", 0.9)]), head([body]));
    });

    it("mends what a loop makes wrong many times over", () => {
        const edits = [body, ...Array.from({ length: 50 }, (_, i) => ({ ...onFront(`fold ${i}`, 0.2), deep: 1 }))];
        const { mesh, lacks } = draw(Solid.sculpt({ edits: edits as never }));
        expect(mesh).not.toBeNull();
        expect(lacks).toHaveLength(50);
    });

    it("is missing where one of a sculpture's own forms is wrong", () => {
        expect(draw(Solid.sculpt({ edits: [body, { op: "tube", name: "leg", points: [[0, 0, 0], [0, -1, 0]], width: 0.1 } as never] })).lacks).toContain("object");
        expect(draw(Solid.sculpt({ edits: [body, "ear" as never, onFront("mouth", 0.2)] })).mesh).toBeNull();
    });

    it("gets longer triangles where it asks for too much work, and says how long and how much too much", () => {
        const fine = (detail: number) => Solid.sculpt({ detail, edits: [body, onFront("mouth", 0.2)] });
        const { mesh, said, lacks, issues } = draw(fine(0.0015));
        expect(mesh!.index!.length).toBeGreaterThan(300_000);
        expect(lacks).toEqual(["detail"]);
        const [, times, length, say] = /^A solid is drawn coarser than it asks for: sculpt, detail: with a `detail` of 0.0015 it takes up to ([\d.]+) times the work one solid may take.*; its triangles are ([\d.]+) long here\. Say `"detail": ([\d.]+)`/.exec(said[0])!;
        expect(Number(times)).toBeGreaterThan(1.5);
        expect(say).toBe(length);
        // What it says to write is right.
        expect(draw(fine(Number(say))).issues).toEqual([]);
        expect(issues[0].feature).toBe("3d:solid:sculpt, detail:with a `detail` of # it takes up to # times the work one solid may take; its tri");
    }, 60_000);

    it("says which forms its triangles are too long for, and what is still drawn right", () => {
        const lock = (radius: number, more: object = {}) => ({ op: "tube", name: `lock ${radius}`, points: [[-0.1, 0.5, 0], [0.1, 0.5, 0]], radius, ...more }) as const;
        const of = (...edits: object[]) => draw(Solid.sculpt({ edits: [body, ...edits] as never })).said;
        expect(of(lock(0.02))).toEqual([]);
        expect(of(lock(0.005))).toEqual([expect.stringMatching(/^In a solid, sculpt: its triangles are 0\.015 long\. One of its forms gets fewer than three of them across, the finest edit 2 `lock 0.005`, 0\.01 wide; the smallest that is still drawn right is 0\.011 wide\. Give what is that small a `detail` of 0\.0025, or make several sculptures of it in a `Solid\.group`/)]);
        expect(of(lock(0.005, { detail: 0.0025 }))).toEqual([]);
    });

    it("says so of one that is too much work with triangles as its size asks for", () => {
        const crowded: BuildSolid = (key) => {
            const raw = build(key), told = JSON.parse(raw.told);
            return { ...raw, told: JSON.stringify({ ...told, notes: [{ step: "sculpt", message: "its triangles are 0.03 long, where its size asks for 0.015: that would take too much work, spread over 237 edits" }] }) };
        };
        const issues: RenderIssue[] = [];
        const locks = [0.01, 0.02].map((radius) => ({ op: "tube", points: [[-0.1, 0.5, 0], [0.1, 0.5, 0]], radius }) as const);
        new SolidStore({ letters: () => null, playing: () => false, build: crowded }).mesh(Solid.sculpt({ edits: [body, ...locks] }), "hair", issues);
        expect(issues.map((i) => i.lacks)).toEqual(["detail"]);
        expect(issues[0].message).toBe("A solid is drawn coarser than it asks for: sculpt: its triangles are 0.03 long, where its size asks for 0.015: that would take too much work, spread over 237 edits. One of its forms gets fewer than three of them across, the finest edit 2, 0.02 wide; the smallest that is still drawn right is 0.022 wide. Make several sculptures of it in a `Solid.group`, one for each region, and each gets triangles as fine as its own size asks for.");
    });

    it("leaves out a smoothing that takes too much work, and says why", () => {
        const soft = (z: number) => ({ op: "smooth", name: `soft ${z}`, position: [0, 0, z], radius: 0.7, amount: 0.05 }) as const;
        const { mesh, said } = draw(Solid.sculpt({ detail: 0.002, edits: [body, onFront("mouth", 0.2), soft(0), soft(0.1)] }));
        expect(mesh).not.toBeNull();
        expect(said[0]).toMatch(/^A solid is drawn without one step: sculpt: edit 4 `soft 0.1`: with it the sculpture takes over 4 times the work one solid may take, since a `smooth` looks at all edits/);
    }, 60_000);
});

describe("letters without a font", () => {
    const told = (path: object) => {
        const issues: RenderIssue[] = [];
        const letters = { fonts: () => 1, has: (f: string) => f === "Inter", textOutlines: () => null, mergeRings: () => [] };
        new SolidStore({ letters: () => letters, playing: () => false, build }).mesh(Solid.extrude({ path: path as never }), "sign", issues);
        return issues;
    };
    it("are told of by the font that is missing, and by nothing else", () => {
        expect(told({ text: "OPEN", fontFamily: "Nowhere" })).toEqual([{
            kind: "missing", feature: "3d:font:Nowhere", nodeId: "sign",
            message: 'The letters "OPEN" of a solid are left out: no font "Nowhere" was found. Add it to the project\'s fonts, or name one it has as `fontFamily`.',
        }]);
        expect(told({ text: "OPEN" }).map((i) => i.message)).toEqual(['The letters "OPEN" of a solid are left out: they name no font. Give them a `fontFamily` the project has.']);
        expect(told({ text: "OPEN", fontFamily: "Inter" }).map((i) => i.kind)).toEqual(["data"]);
    });
});

describe("the faces a shape says it has", () => {
    const raw = (s: Solid) => JSON.parse(build(s.key).told) as { issues: { message: string }[]; parts: string[] };
    // The same numbers in every run.
    let seed = 7;
    const next = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const of = (...values: unknown[]) => values[Math.floor(next() * values.length)];
    const size = () => of(0, -0.2, 0.3, 1, 2, undefined);
    const turn = () => ({ sweep: of(undefined, 0, -30, 90, 359, 360, 400), startAngle: of(undefined, 30) });
    const shapes: Record<string, () => object> = {
        box: () => ({ width: size(), height: size(), depth: size() }),
        sphere: () => ({ radius: size(), latitudeSweep: of(undefined, 0, 60, 180, 250), startLatitude: of(undefined, 0, 40, 200), capped: of(undefined, false), ...turn() }),
        cylinder: () => ({ radius: size(), height: size(), capped: of(undefined, false), ...turn() }),
        cone: () => ({ radius: size(), height: size(), capped: of(undefined, false), ...turn() }),
        torus: () => ({ radius: size(), thickness: size(), ...turn() }),
        torusKnot: () => ({ radius: size(), thickness: of(0, 0.1), windings: of(undefined, [2, 3], [2.4, 3], [0, 1]) }),
        capsule: () => ({ radius: size(), height: size() }),
        polyhedron: () => ({ radius: size(), shape: of("tetrahedron", "icosahedron") }),
        plane: () => ({ width: size(), height: size() }),
        circle: () => ({ radius: size(), ...turn() }),
        ring: () => ({ radius: size(), innerRadius: size(), ...turn() }),
        lathe: () => ({ points: of([[0, 0], [1, 0], [1, 2], [0, 2]], [[1, 0], [1, 2]], [[-0.1, 0], [1, 1], [0, 2]], [[1, 0], [1, 0]], [[-1, 0], [-1, 2]]), capped: of(undefined, false), ...turn() }),
        tube: () => ({ points: of([[0, 0, 0], [0, 0, 0], [0, 2, 0]], [[0, 0, 0], [0, 0, 0]], [[0, 0, 0], [1, 1, 0], [1, 2, 1]]), radius: size(), capped: of(undefined, false) }),
        extrude: () => ({ path: of("M0 0H2V1H0Z", { circle: 0.4 }, { circle: 0 }), depth: size() }),
    };
    it.each(Object.keys(shapes))("are what the modeler finds on a %s, and it draws it", (op) => {
        for (let i = 0; i < 150; i++) {
            const fields = JSON.parse(JSON.stringify(shapes[op]()));
            const s = (Solid as unknown as Record<string, (o: object) => Solid>)[op](fields);
            const { issues, parts } = raw(s.faced());
            expect(issues, JSON.stringify(fields)).toEqual([]);
            expect(parts.every((p) => p !== ""), JSON.stringify(fields)).toBe(true);
        }
    });
});

describe("SolidCache", () => {
    const made = (key: string, n: number) => ({ mesh: { type: "buffer" as const, solid: key, position: new Float32Array(n) }, issues: [], notes: [] });

    it("stays within its size while a slider goes through 500 values", () => {
        const most = 200_000, cache = new SolidCache(most);
        for (let i = 0; i < 500; i++) {
            cache.put(`k${i}`, made(`k${i}`, 2500));
            expect(cache.bytes).toBeLessThanOrEqual(most);
        }
        expect(cache.size).toBeGreaterThan(10);
        expect(cache.has("k499")).toBe(true);
        expect(cache.has("k0")).toBe(false);
    });

    it("keeps what is drawn, and finds again what is still drawn elsewhere", () => {
        const cache = new SolidCache(50_000), a = made("a", 2500);
        cache.put("a", a);
        cache.put("b", made("b", 2500));
        for (let i = 0; i < 20; i++) {
            expect(cache.get("a")!.mesh).toBe(a.mesh);
            cache.put(`k${i}`, made(`k${i}`, 2500));
        }
        expect(cache.has("b")).toBe(false);
        for (let i = 0; i < 20; i++) cache.put(`l${i}`, made(`l${i}`, 2500));
        expect(cache.has("a")).toBe(false);
        expect(cache.get("a")!.mesh).toBe(a.mesh);
    });
});

describe("AheadOfTime", () => {
    const asked: string[] = [];
    let started = 0, dies = (_recipe: string) => false, file = true;
    class FakeWorker {
        onmessage: ((e: { data: unknown }) => void) | null = null;
        onerror: ((e: { preventDefault(): void }) => void) | null = null;
        constructor() { started++; }
        postMessage(m: { recipe?: string }) {
            if (!m.recipe) return;
            asked.push(m.recipe);
            setTimeout(() => dies(m.recipe!) ? this.onerror?.({ preventDefault() {} }) : this.onmessage?.({ data: { told: m.recipe } }), 1);
        }
        terminate() { this.onmessage = this.onerror = null; }
    }
    // Everything here waits on timers alone, so a clock that only runs when told makes it the same on a busy machine.
    const settle = () => vi.advanceTimersByTimeAsync(80);
    const made = new Set<string>();
    const opened: AheadOfTime[] = [];
    const ahead = () => {
        const a = new AheadOfTime(async () => {
            if (!file) throw new Error("HTTP 503");
            return {} as WebAssembly.Module;
        }, (key) => made.has(key), (key) => made.add(key));
        opened.push(a);
        return a;
    };
    beforeEach(() => {
        asked.length = started = 0;
        made.clear();
        dies = () => false;
        file = true;
        vi.useFakeTimers();
        vi.stubGlobal("Worker", FakeWorker);
    });
    // Also after a test that failed halfway.
    afterEach(() => {
        for (const a of opened.splice(0)) a.stop();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    const box = (width: number) => `{"op":"box","width":${width}}`;

    it("builds many like solids that hold still, and leaves a tween to its frames", async () => {
        const a = ahead();
        for (let i = 1; i <= 8; i++) a.ask(box(i), `house ${i}|0`);
        for (let i = 0; i < 50; i++) a.ask(`{"op":"shell","thickness":${i / 100}}`, "wall|0");
        await settle();
        expect([...made]).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(box));
        // The rest of the tween, asked for later as playback goes on.
        for (let i = 50; i < 60; i++) a.ask(`{"op":"shell","thickness":${i / 100}}`, "wall|0");
        await settle();
        expect(made.size).toBe(8);
    });

    it("goes on after one that kills the worker, as in playback, and never asks for that again", async () => {
        const a = ahead();
        dies = (recipe) => recipe === box(2);
        for (let i = 1; i <= 3; i++) a.ask(box(i), `${i}`);
        await settle();
        a.ask(box(2), "2");
        a.ask(box(4), "4");
        await settle();
        expect([...made]).toEqual([1, 3, 4].map(box));
        expect(asked.filter((r) => r === box(2))).toHaveLength(1);
        expect(started).toBe(2);
    });

    it("waits while there is no file, and makes what was asked for once there is", async () => {
        const a = ahead();
        file = false;
        a.ask(box(1), "1");
        await settle();
        a.ask(box(2), "2");
        await settle();
        expect(started).toBe(0);
        file = true;
        a.again();
        await settle();
        expect([...made]).toEqual([1, 2].map(box));
    });

    it("stops trying where a page allows no such worker, until the file loads again", async () => {
        let tries = 0;
        vi.stubGlobal("Worker", class { constructor() { tries++; throw new Error("refused by the page"); } });
        const a = ahead();
        for (let i = 0; i < 5; i++) {
            a.ask(box(i), `${i}`);
            await settle();
        }
        expect(tries).toBe(1);
        // One that dies without a word, as a policy has it.
        dies = () => true;
        vi.stubGlobal("Worker", FakeWorker);
        a.again();
        await settle();
        expect(started).toBe(3);
    });

    it("builds what a preview waits for before the rest, and only the last of a drag", async () => {
        const a = ahead(), ended: number[] = [];
        for (let i = 1; i <= 3; i++) a.ask(box(i), `${i}`);
        await vi.advanceTimersByTimeAsync(0);
        for (let i = 11; i <= 15; i++) void a.want(box(i), "dragged")!.then(() => ended.push(i));
        await settle();
        expect(asked).toEqual([1, 15, 2, 3].map(box));
        expect(ended).toEqual([11, 12, 13, 14, 15]);
        // One that can't be built there is left to the page.
        dies = (recipe) => recipe === box(20);
        const done = a.want(box(20), "dragged");
        await settle();
        await done;
        expect(made.has(box(20))).toBe(false);
        expect(a.want(box(20), "dragged")).toBeNull();
    });

    it("may be stopped in the middle, and asked again at once", async () => {
        const a = ahead();
        a.ask(box(1), "1");
        a.stop();
        a.ask(box(2), "2");
        await settle();
        expect([...made]).toEqual([box(2)]);
        a.ask(box(3), "3");
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toContain(box(3));
        a.stop();
        await settle();
        expect(made.has(box(3))).toBe(false);
        a.ask(box(4), "4");
        await settle();
        expect(made.has(box(4))).toBe(true);
    });
});

describe("the boxes a solid says it is in", () => {
    const post = Solid.cylinder({ radius: 0.2, height: 2, part: "post" });
    const solids: Record<string, Solid> = {
        wall: wall(0.4),
        bent: Solid.box({ width: 0.4, height: 4, depth: 1, segments: [1, 12, 1], part: "strip" }).bend({ angle: 120 }).rotate([20, 40, 0]),
        twisted: Solid.group(post.move([1, 0, 0]), Solid.box({ part: "core", segments: 6 })).twist(90).taper(0.5),
        circle: post.move([2, 0, 0]).radial({ count: 7, rise: 0.2 }).mirror({ axis: "y", offset: -1 }),
        along: post.scale([1, 0.5, 2]).along({ points: [[0, 0, 0], [3, 1, 0], [4, 0, 5]], count: 6, smooth: true }),
        cut: Solid.sphere({ part: "peel" }).shell(0.1).subtract(post).cutaway({ axis: "z", at: 0.2 }),
        flat: Solid.ring({ part: "disc" }).solidify({ thickness: 0.2, faces: { rim: "edge" } }).move([0, 0, 4]),
        shapes: Solid.group(Solid.box({ faces: { top: "lid" } }).bevel(0.05), Solid.lathe({ points: [[0, 0], [2, 0], [1, 3], [0, 3]], smooth: true, part: "vase" })),
        met: Solid.box({ part: "a" }).intersect(Solid.sphere({ radius: 0.65, part: "b" })),
        rough: Solid.sphere({ radius: 1, part: "rock" }).displace({ noise: "ridged", size: 0.8, amount: 0.2 }),
    };
    const made = (solid: Solid) => {
        const issues: RenderIssue[] = [];
        const mesh = new SolidStore({ letters: () => null, playing: () => false, build }).mesh(solid, "a", issues)!;
        expect(issues).toEqual([]);
        return { at: mesh.position, index: mesh.index!, parts: mesh.parts! };
    };
    const inside = (box: Solid["bounds"], at: ArrayLike<number>, i: number) => box !== null && (["x", "y", "z"] as const).every((k, a) => {
        const v = at[i * 3 + a];
        return v >= box.min[k] - 1e-4 && v <= box.max[k] + 1e-4;
    });

    it.each(Object.keys(solids))("holds all of %s, and every part of it", (name) => {
        const solid = solids[name], { at, index, parts } = made(solid);
        for (let i = 0; i < at.length / 3; i++) if (!inside(solid.bounds, at, i)) expect.fail(`corner ${i} is outside`);
        for (const part of parts.filter((p) => p.name !== "")) {
            const box = solid.boundsOf(part.name);
            for (let k = part.start; k < part.start + part.count; k++) if (!inside(box, at, index[k])) expect.fail(`part "${part.name}" is outside its box`);
        }
    });

    it("cuts straight along the plane of a cutaway, and closes what it opens", () => {
        const { at, index, parts } = made(solids.cut), cut = parts.find((p) => p.name === "cut")!;
        expect(cut.count).toBeGreaterThan(100);
        for (let k = cut.start; k < cut.start + cut.count; k++) expect(at[index[k] * 3 + 2]).toBeCloseTo(0.2, 5);
    });
});
