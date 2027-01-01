import { describe, expect, it } from "vitest";
import { Env, environmentData3D, Geo, Graphics3D, Mat, Post, Scene3D, Solid, type EnvironmentData3D, type Geometry3D, type MeshShorthand3D, type RenderIssue } from "@motionscript/core";

import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";
import type { SceneHost } from "../settings";
import { TextureTable } from "../textures";
import { partNames, type SolidMesh } from "../solids";

const bits = (x: number) => new Uint32Array(new Float32Array([x]).buffer)[0];

describe("encodeScene3D", () => {
    it("writes screen-space reflections as post pass 5", () => {
        const draw = () => new Scene3D().draw(new Graphics3D().box({ width: 1 }));
        const plain = encodeScene3D(draw());
        const ssr = encodeScene3D(draw().post([Post.ssr({ strength: 0.5, reach: 6, thickness: 0.1 })]));
        expect(ssr.length).toBe(plain.length + 4);
        const at = [...ssr.keys()].find((k) => ssr[k] === 5 && ssr[k + 1] === bits(0.5));
        expect(at).toBeDefined();
        expect([...ssr.slice(at! + 2, at! + 4)]).toEqual([bits(6), bits(0.1)]);
        expect(encodeScene3D(draw().post([Post.ssr({ strength: 0.5, reach: 6, thickness: 0.1, rays: true })]))[at!]).toBe(6);
        // A preview's.
        const by = (rays: "full" | "balanced" | "light") => {
            const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
            return [encodeScene3D(draw().post([Post.ssr({ strength: 0.5, reach: 6, thickness: 0.1, rays: true })]), report, undefined, undefined, undefined, { rays })[at!], report.issues.map((i) => i.feature)];
        };
        expect([by("full"), by("balanced"), by("light")]).toEqual([[6, []], [7, []], [5, ["3d:rays"]]]);
    });
});

describe("what a scene no longer takes", () => {
    const issuesOf = (scene: Scene3D) => {
        const issues: RenderIssue[] = [];
        encodeScene3D(scene, { unsupported: new Set(), issues });
        return issues;
    };

    it("tells of a word nothing has, once per place, and draws the mesh", () => {
        const g3 = new Graphics3D().box({ fill: "red", roughnes: 1, coat: { rougness: 0.1 }, material: { metalnes: 1 }, parts: { top: { opacty: 1 } } } as never);
        const issues = issuesOf(new Scene3D().draw(g3).draw(g3));
        expect(issues.map(({ feature }) => feature).sort()).toEqual(["material:coat.rougness", "material:metalnes", "material:parts.top.opacty", "material:roughnes"]);
        for (const { lacks } of issues) expect(lacks).not.toBe("object");
        for (const { message } of issues) expect(message).toMatch(/did you mean `(roughness|metalness|opacity)`\?/);
        expect(issuesOf(new Scene3D().draw(new Graphics3D().mesh(Solid.box(), { material: Mat.points({ siz: 3 } as never) })))[0].message).toContain("did you mean `size`?");
        expect(issuesOf(new Scene3D().draw(new Graphics3D().box({ fill: "red", coat: { amount: 1 }, sheen: { amount: 1 }, flat: true })))).toEqual([]);
    });

    it("is an issue on the node that has it, and draws nothing", () => {
        const scene = new Scene3D();
        scene.begin({ id: "lamps" });
        scene.light({ type: "point", intensity: 3 } as never).light({ type: "lamp", decay: 1 } as never);
        scene.end();
        const [point, decay] = issuesOf(scene);
        expect(point).toMatchObject({ kind: "data", feature: "3d:light:point", nodeId: "lamps", message: expect.stringContaining("`lamp` now") });
        expect(decay).toMatchObject({ kind: "data", feature: "3d:light:lamp", nodeId: "lamps", message: expect.stringContaining("no `decay`") });
        const words = (light: object) => encodeScene3D(new Scene3D().light(light as never)).length;
        expect(words({ type: "area" })).toBe(encodeScene3D(new Scene3D()).length);
        expect(words({ type: "softBox" })).toBeGreaterThan(words({ type: "area" }));
    });

    it("says which of two lenses is meant", () => {
        expect(issuesOf(new Scene3D().perspective({ lens: 35, fov: 40 }))).toMatchObject([{ kind: "data", feature: "3d:camera:lens" }]);
        expect(issuesOf(new Scene3D().perspective({ lens: 35 }))).toEqual([]);
        expect(issuesOf(new Scene3D().perspective({ fov: 40 }))).toEqual([]);
    });

    it("sends a stored blur to the camera and an OBJ to a converter", () => {
        const [dof] = issuesOf(new Scene3D().post([{ type: "dof", focus: 3 } as never]));
        expect(dof).toMatchObject({ kind: "data", feature: "3d:post:dof", message: expect.stringContaining("fStop") });
        const [obj] = issuesOf(new Scene3D().draw(new Graphics3D().model({ src: "chair.obj" })));
        expect(obj).toMatchObject({ kind: "data", feature: "3d:model:obj", message: expect.stringContaining("glTF") });
    });
});

describe("a solid", () => {
    const star = "M 0 1 L 0.26 0.36 L 0.95 0.31 L 0.43 -0.14 L 0.59 -0.81 L 0 -0.45 L -0.59 -0.81 L -0.43 -0.14 L -0.95 0.31 L -0.26 0.36 Z";
    const scene = (solid: Solid, o: MeshShorthand3D = {}) => new Scene3D().draw(new Graphics3D().mesh(solid, { fill: "#fff", ...o }));
    const extruded = (depth: number) => scene(Solid.extrude({ path: star, depth }));
    const report = () => ({ unsupported: new Set<string>(), issues: [] as RenderIssue[] });
    const mesh = (): SolidMesh => ({ type: "buffer", solid: "k", position: new Float32Array(300), parts: [{ name: "lid", start: 0, count: 300 }] });

    it("is sent once as its numbers and drawn by reference while it stays the same", () => {
        const table = new GeometryTable();
        const first = encodeScene3D(extruded(0.4), undefined, undefined, table);
        const again = encodeScene3D(extruded(0.4), undefined, undefined, table);
        const deeper = encodeScene3D(extruded(0.8), undefined, undefined, table);
        expect(first.length).toBeLessThan(200);
        expect(first.length - again.length).toBeGreaterThan(20);
        expect(deeper.length).toBe(first.length);
    });

    it("of more than a plain shape is what the host made of it, once for every mesh of it", () => {
        const cut = () => Solid.box().subtract(Solid.sphere({ radius: 0.6 }));
        const made = mesh(), table = new GeometryTable();
        const asked: string[] = [];
        const host: SceneHost = { solid: (s) => { asked.push(s.key); return made; } };
        const two = () => new Scene3D().draw(new Graphics3D().mesh(cut()).mesh(cut()));
        const first = encodeScene3D(two(), undefined, undefined, table, undefined, host);
        const again = encodeScene3D(two(), undefined, undefined, table, undefined, host);
        expect(new Set(asked).size).toBe(1);
        expect(first.length - again.length).toBeGreaterThan(300);
        expect(first.length - again.length).toBeLessThan(400);
    });

    it("draws nothing, and says so, where no host can make it", () => {
        const into = report();
        encodeScene3D(scene(Solid.box().bevel(0.1)), into);
        expect([...into.unsupported]).toEqual(["solid"]);
    });

    it("takes parts for copies too, and says which are not there", () => {
        const draw = (parts?: object) => new Scene3D().draw(new Graphics3D().instances(Solid.box(), { instances: [{}, {}], material: { type: "lit" }, parts: parts as never }));
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const plain = encodeScene3D(draw(), into), lime = encodeScene3D(draw({ top: { fill: "lime" } }), into);
        expect(lime.length).toBeGreaterThan(plain.length + 20);
        expect(into.issues).toEqual([]);
        encodeScene3D(draw({ lid: { fill: "lime" } }), into);
        expect(into.issues.map((i) => i.feature)).toEqual(["mesh:part:lid"]);
    });

    it("says how a shape keeps the name of a face, and prints no empty one", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const host = { solid: () => ({ type: "buffer" as const, solid: "k", position: new Float32Array(9), parts: [{ name: "", start: 0, count: 3 }] }) } as unknown as SceneHost;
        encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(Solid.box().bevel(0.1), { parts: { top: { fill: "red" } } })), into, undefined, undefined, undefined, host);
        expect(into.issues[0].message).toBe('`parts` names "top", but nothing on this mesh is called that. It has no named parts. A shape\'s faces lose their own names at the first step after it: name the face where the shape is made, as in `Solid.box({ faces: { top: "top" } })`.');
    });

    it("says nothing of a face that a shape lacks for a moment", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        for (const sweep of [90, 359, 360]) encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(Solid.cylinder({ sweep }), { parts: { start: { fill: "red" } } })), into);
        expect(into.issues).toEqual([]);
    });

    it("says that a part its node was to have is gone", () => {
        const label = (name: string) => {
            const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
            const scene = new Scene3D();
            scene.begin({ id: "house" } as never);
            scene.draw(new Graphics3D().mesh(Solid.box()));
            scene.begin({ id: "note" } as never);
            scene.draw(new Graphics3D().plane().about(name));
            scene.end();
            scene.end();
            encodeScene3D(scene, into);
            return into.issues;
        };
        expect(label("top")).toEqual([]);
        expect(label("chimney")).toEqual([{
            kind: "missing", feature: "part:chimney", nodeId: "note",
            message: '`part` is "chimney", but nothing the node around it draws is called that. It has "right", "left", "top", "bottom", "front", "back".',
        }]);
    });

    it("names the node of a geometry there is none of, and what to write instead", () => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const old = { type: "box", width: 2 } as never;
        const scene = new Scene3D();
        scene.begin({ id: "crate" } as never);
        scene.draw(new Graphics3D().mesh(old));
        scene.end();
        encodeScene3D(scene, into);
        expect([...into.unsupported]).toEqual([]);
        expect(into.issues).toEqual([{
            kind: "data", feature: "3d:geometry:box", lacks: "object", nodeId: "crate",
            message: 'Nothing is drawn for a geometry of type "box", as there is none. Write `Solid.box(…)` in code, or `{ "type": "solid", "v": 1, "root": "a", "nodes": { "a": { "op": "box", … } } }` in a document.',
        }]);
    });

    it("knows the names of its parts, and says which there are for one it doesn't", () => {
        expect(partNames(Solid.box({ part: "wall", faces: { top: "roof" } }))).toEqual(["wall", "roof"]);
        const into = report();
        encodeScene3D(scene(Solid.box(), { parts: { top: { fill: "red" }, lid: { fill: "blue" } } }), into);
        expect(into.issues).toMatchObject([{ kind: "missing", feature: "mesh:part:lid", message: expect.stringContaining('"right", "left", "top", "bottom", "front", "back"') }]);
    });
});

describe("environments", () => {
    const report = () => ({ unsupported: new Set<string>(), issues: [] as RenderIssue[] });
    const encoded = (environment: EnvironmentData3D, host?: SceneHost, into = report()) =>
        [...encodeScene3D(new Scene3D().environment(environment), into, new TextureTable(), new GeometryTable(), undefined, host)];
    const sky = { id: 7 }, sun = { direction: [0, 1, 0], color: [3, 2, 1] } as const;

    it("write a panorama's id, and the sun taken out of it", () => {
        const plain = encoded(Env.image("/sky.hdr"), { panorama: () => sky }), sunny = encoded(Env.image("/sky.hdr", { sun: true }), { panorama: () => ({ ...sky, sun }) });
        const at = plain.findIndex((v, i) => v !== sunny[i]);
        expect(plain.slice(at - 1, at + 1)).toEqual([7, 0]);
        expect(sunny.slice(at - 1, at + 7)).toEqual([7, 1, ...[0, 1, 0, 3, 2, 1].map(bits)]);
        expect(sunny.slice(at + 7)).toEqual(plain.slice(at + 1));
    });

    it("say a sky has no sun, and light with it as it is", () => {
        const into = report();
        expect(encoded(Env.image("/grey.hdr", { sun: true }), { panorama: () => sky }, into)).toEqual(encoded(Env.image("/grey.hdr"), { panorama: () => sky }));
        expect(into.issues).toMatchObject([{ kind: "missing", feature: "environment:sun:/grey.hdr", message: expect.stringContaining("no clear sun") }]);
    });

    it("light a scene with a studio, out of sight, where a picture isn't loaded", () => {
        const into = report();
        expect(encoded(Env.image("/sky.hdr", { background: true, intensity: 2 }), undefined, into)).toEqual(encoded(Env.studio({ intensity: 2 })));
        expect([...into.unsupported]).toEqual(["environment-not-loaded"]);
    });

    it("write both of two that give way to one another, each with its share", () => {
        const words = encoded({ ...environmentData3D(Env.studio()), blend: { from: environmentData3D(Env.image("/sky.hdr", { intensity: 3 }))!, amount: 0.25 } }, { panorama: () => sky });
        const first = words.indexOf(bits(3));
        expect(words.slice(first - 2, first + 2)).toEqual([2, 1, bits(3), bits(0.75)]);
        expect(words).toContain(bits(0.25));
    });
});

describe("a picture that isn't loaded", () => {
    it("is asked of nobody, and its material is drawn without it", () => {
        const asked = (loaded: string[]) => {
            const textures = new TextureTable();
            const maps = { color: "/oak.jpg", normal: "/oak-n.jpg" };
            encodeScene3D(new Scene3D().draw(new Graphics3D().box({ material: { maps } })), { unsupported: new Set() }, textures, new GeometryTable(), undefined, { picture: (src) => loaded.includes(src) });
            return [...textures.all.values()].map((r) => (r.texture as { src: string }).src);
        };
        expect(asked([])).toEqual([]);
        expect(asked(["/oak.jpg"])).toEqual(["/oak.jpg"]);
    });
});

describe("what a mesh was given that it can't use", () => {
    const told = (g3: Graphics3D) => {
        const into = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const words = encodeScene3D(new Scene3D().draw(g3), into, new TextureTable(), new GeometryTable());
        return { words, said: into.issues.map((i) => i.message) };
    };
    const triangle = { type: "buffer" as const, position: [0, 0, 0, 1, 0, 0, 0, 1, 0], normal: [0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 0, 1], color: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

    it("is told where it is a part that is no material, and not where a part is unset", () => {
        const box = (part: unknown) => told(new Graphics3D().box({ parts: { top: part } as never })).said;
        expect([box(undefined), box(null)]).toEqual([[], []]);
        expect(box(false)).toEqual(["`parts.top` is false, which is no material, and is left out. Leave it `undefined` where there is none."]);
        expect(box("lime")).toEqual(['`parts.top` is "lime", which is no material, and is left out. Write `{ fill: "lime" }` for a colour.']);
    });

    it("has the plain colour that is painted under the scene", () => {
        const words = (material: object, under?: Scene3D["under"]) => {
            const scene = new Scene3D().draw(new Graphics3D().box({ material }));
            scene.under = under;
            return encodeScene3D(scene, { unsupported: new Set() }, new TextureTable(), new GeometryTable());
        };
        const grey = { color: "#808080", opacity: 0.5 };
        for (const material of [{ coat: {} }, { glass: {} }]) {
            const [without, seen] = [words(material), words(material, grey)];
            expect(seen.length).toBe(without.length + 5);
            expect([...seen.slice(-2)]).toEqual([bits(128 / 255), bits(0.5)]);
            expect(words(material, { opacity: 1 })).toEqual(without);
        }
    });

    it("is told where an array is too short, and the mesh is drawn without it", () => {
        const whole = told(new Graphics3D().mesh(triangle));
        expect(whole.said).toEqual([]);
        for (const k of ["uv", "color", "normal"] as const) {
            const { words, said } = told(new Graphics3D().mesh({ ...triangle, [k]: triangle[k].slice(2) }));
            expect(said).toEqual([`This mesh is drawn without its \`${k}\`: it has 3 vertices and \`${k}\` ${triangle[k].length - 2} numbers, not ${triangle[k].length / 3} for each.`]);
            expect(words).toEqual(told(new Graphics3D().mesh({ ...triangle, [k]: undefined })).words);
        }
        // Too long does no harm.
        expect(told(new Graphics3D().mesh({ ...triangle, position: [...triangle.position, 5], uv: [...triangle.uv, 5] })).words).toEqual(whole.words);
    });

    it("is not sent again when a like one joins the scene before it", () => {
        const sheet = (z: number) => Geo.buffer({ position: Float32Array.from({ length: 900 }, (_, i) => (i % 3 === 2 ? z : i)) });
        const [a, b, c] = [sheet(1), sheet(2), sheet(3)];
        const of = (...sheets: ReturnType<typeof sheet>[]) => {
            const g = new Graphics3D();
            for (const s of sheets) g.mesh(s, { material: Mat.lit({ lighting: { type: "unlit" } }) });
            const s = new Scene3D();
            s.draw(g);
            return s;
        };
        const table = new GeometryTable();
        encodeScene3D(of(b, c), undefined, undefined, table);
        expect(table.sent).toBe(2);
        encodeScene3D(of(a, b, c), undefined, undefined, table);
        expect(table.sent).toBe(1);
        encodeScene3D(of(c, a), undefined, undefined, table);
        expect(table.sent).toBe(0);
        encodeScene3D(of(b), undefined, undefined, table);
        expect(table.sent).toBe(1);
    });

    it("is sent once for the same arrays, for new ones that hold the same, and again at a new revision", () => {
        const position = Float32Array.from({ length: 90 }, (_, i) => i), table = new GeometryTable();
        const sent = (geometry: Geometry3D, call: "mesh" | "points" = "mesh") => {
            encodeScene3D(new Scene3D().draw(new Graphics3D()[call](geometry)), undefined, undefined, table);
            return table.sent;
        };
        expect(sent(Geo.buffer({ position }))).toBe(1);
        expect(sent(Geo.buffer({ position }))).toBe(0);
        expect(sent(Geo.buffer({ position: position.slice() }))).toBe(0);
        expect(sent(Geo.buffer({ position: position.map((v) => v + 1) }))).toBe(1);
        expect(sent(Geo.buffer({ position, revision: 1 }))).toBe(1);
        position[0] = 7;
        expect(sent(Geo.buffer({ position, revision: 1 }))).toBe(0);
        expect(sent(Geo.buffer({ position, revision: 2 }))).toBe(1);
        expect(sent(Geo.edges(Geo.buffer({ position, revision: 2 })))).toBe(1);
        expect(sent(Geo.edges(Geo.buffer({ position, revision: 2 })))).toBe(0);
        // Dots take no light, so what is sent for them has no normals: a mesh of the same points has its own.
        expect(sent(Geo.buffer({ position }), "points")).toBe(1);
        expect(sent(Geo.buffer({ position }))).toBe(1);
    });

    it("sends a mesh whose vertices alone moved with those alone", () => {
        const n = 500, position = new Float32Array(n * 3), normal = new Float32Array(n * 3).fill(1), uv = new Float32Array(n * 2), index = Uint32Array.from({ length: 1500 }, (_, i) => i % n), table = new GeometryTable();
        let revision = 0;
        const words = () => {
            position[5]++;
            return encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(Geo.buffer({ position, normal, uv, index, revision: ++revision, bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: revision, y: 1, z: 1 } } }))), undefined, undefined, table).length;
        };
        // Twice whole: only what changes is worth remembering.
        const whole = words();
        expect(words()).toBe(whole);
        const moved = words();
        expect(moved).toBe(whole - 2500);
        uv[3] = 1;
        expect(words()).toBe(whole);
        expect(words()).toBe(moved);
        index[7] = 0;
        expect(words()).toBe(whole);
        expect(words()).toBe(moved);
    });

    it("sends a computed surface again when what it lists changes, or its code does", () => {
        const table = new GeometryTable();
        const land = (height: number, changes: readonly unknown[] | undefined, vertex = (u: number, v: number): [number, number, number] => [u, height, v]) => {
            encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(Geo.parametric({ segments: 8, changes, vertex }))), undefined, undefined, table);
            return table.sent;
        };
        expect([land(1, [1]), land(1, [1]), land(2, [2]), land(2, [2])]).toEqual([1, 0, 1, 0]);
        expect(land(2, [2], (u, v) => [u, 3, v])).toBe(1);
        // Without a list it is worked out every frame, and sent when it differs.
        expect([land(4, undefined), land(4, undefined), land(5, undefined)]).toEqual([1, 0, 1]);
    });
});
