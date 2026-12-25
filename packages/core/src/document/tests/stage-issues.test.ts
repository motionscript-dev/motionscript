import { describe, expect, it } from "vitest";

import type { Canvas3D } from "@/components/builtins/three/canvas3d";
import { validateDocument } from "@/document/validate";
import type { CommandSpec, CompositionDocument } from "@/document/types";
import { Post } from "@/render3d/builders";
import { ClipInstance } from "@/runtime/clip-instance";
import { runtimeScope } from "@/runtime/document.fixtures";

/** A clip with a ball on a stage of `props`, opened as any other, and what is said of it. */
function opened(props: Record<string, unknown>, commands: Array<Omit<CommandSpec, "id" | "at">> = [], theme?: object) {
    const doc: CompositionDocument = {
        kind: "composition",
        nodes: [
            { id: "stage", type: "canvas3d", parentId: null, layerOrder: 0, props },
            { id: "ball", type: "sphere3d", parentId: "stage", layerOrder: 0, props: {} },
            { id: "card", type: "rect", parentId: null, layerOrder: 1, props: {} },
        ],
        commands: commands.map((command, i) => ({ id: `c${i}`, at: 0, duration: 1, ...command })),
    };
    expect(validateDocument(doc)).toEqual({ valid: true, issues: [] });
    const clip = new ClipInstance(doc, 1, runtimeScope(), theme as never);
    clip.build();
    clip.evaluateAt(0.5);
    return { clip, stage: clip.canvas.children[0] as Canvas3D, said: clip.issues().map((issue) => issue.message.replace(/^"[^"]*" \([^)]*\)(,| has no)\s*/, "")) };
}

const panel = { position: [0, 3, 1], width: 1, height: 1 };

describe("a 3D stage as engine 1 took it", () => {
    const gone: Array<[string, Record<string, unknown>, RegExp]> = [
        ["a directional light", { lights: [{ type: "ambient" }, { type: "directional", intensity: 2 }] }, /^`lights\[1\]`: .*is a `sun` now/],
        ["a sky's light", { lights: [{ type: "hemisphere" }] }, /is a `sky` now/],
        ["a point light", { lights: [{ type: "point", decay: 2 }] }, /is a `lamp` now/],
        ["an area light", { lights: [{ type: "area", width: 2, height: 2 }] }, /is a `softBox` now/],
        ["a lamp's decay", { lights: [{ type: "lamp", decay: 0 }] }, /no `decay` \(light falls off/],
        ["a light's params", { lights: [{ type: "spot", params: {} }] }, /no `params`/],
        ["a sun's shadow options", { lights: [{ type: "sun", shadow: { softness: 2 } }] }, /true or false, not options/],
        ["depth of field as a pass", { post: [{ type: "bloom" }, { type: "dof", focus: 4 }] }, /^`post\[1\]`: depth of field is the camera's: set `fStop`/],
        ["depth of field alone", { post: { type: "dof" } }, /depth of field is the camera's/],
        ["a pass's params", { post: { type: "bloom", params: {} } }, /^`post\.params`/],
        ["the studio preset", { environment: { preset: "studio" } }, /^`environment`: .*write `\{ type: "studio" \}`/],
        ["a picture as a fill", { environment: [{ type: "image", src: "sky.hdr" }] }, /^`environment`: it is an object with a `type`/],
        ["a colour as air", { fog: "#abc" }, /^`fog`: it is an object with a `type`.*what a colour did/],
        ["linear fog", { fog: { type: "linear", near: 1 } }, /^`fog`: its `type` is one of distance, thick, volume, none, not "linear"/],
        ["zoom", { zoom: 5 }, /^`zoom`: how far off the camera is/],
        ["fogNear", { fogNear: 5 }, /^`fogNear`/],
        ["fogFar", { fogFar: 5 }, /^`fogFar`/],
        ["the ambient light of a rig", { ambientIntensity: 0.4 }, /^`ambientIntensity`: .*`ambient` light in `lights`/],
        ["the key light of a rig", { keyIntensity: 2 }, /^`keyIntensity`: .*`sun` in `lights`/],
        ["a spot's softness", { lights: [{ type: "spot", softness: 0.4 }] }, /no `softness`.*penumbra/],
        ["a spot's decay", { lights: [{ type: "spot", decay: 2 }] }, /no `decay`/],
        ["fog without a type", { fog: { color: "#ffffff", near: 1, far: 9 } }, /^`fog`: it is an object with a `type`/],
        ["surroundings without a type", { environment: { src: "sky.hdr" } }, /^`environment`: it is an object with a `type`/],
        ["surroundings by name", { environment: "studio" }, /^`environment`: it is an object with a `type`/],
        ["shadows by type", { shadows: { type: "pcfsoft", mapSize: 1024 } }, /^`shadows`: it is true, false or one of/],
        ["tone as settings", { tone: { mapping: "aces", exposure: 1.2 } }, /^`tone`: it is one of/],
        ["two lenses", { lens: 85, fov: 40 }, /`fov` wins/],
        ["a name it never had", { exposre: 1 }, /^`exposre`: did you mean `exposure`/],
    ];

    it.each(gone)("opens with %s, and is told what to write", (_name, props, message) => {
        expect(opened(props).said).toEqual([expect.stringMatching(message)]);
        const { zoom, ...rest } = props;
        void zoom;
        const moved = opened({}, [{ type: "to", targetId: "stage", args: rest }]);
        if (Object.keys(rest).length > 0) expect(moved.said).toEqual([expect.stringMatching(message)]);
    });

    it("opens with all of it at once", () => {
        const all = Object.assign({}, ...gone.map(([, props]) => props), { lights: gone.flatMap(([, { lights }]) => (lights as unknown[]) ?? []) });
        const { stage, said } = opened(all);
        expect(said.length).toBeGreaterThan(10);
        expect(stage.environment).toBeUndefined();
        expect(stage.fog).toEqual({ type: "none" });
    });

    it("stops code that builds the pass that is gone", () => {
        expect(() => (Post as unknown as { dof(): void }).dof()).toThrow(/depth of field is the camera's/);
    });
});

describe("a value a 3D stage can't use", () => {
    const wrong: Record<string, readonly unknown[]> = {
        lens: ["85mm", 0, -50, NaN], sensor: [0, "full"], fov: [0, 180, "wide"], distance: [0, -8, "far"], orbit: ["left"], elevation: [NaN],
        target: ["ball", [1, 2]], projection: ["isometric"], frustumHeight: [0], fStop: ["f/2.8", -2, 0], focus: [0, -3, [1, 2]],
        exposure: ["bright", NaN, 40], tone: ["filmic"], shadows: ["ultra", { quality: "ultra" }], ground: ["on", NaN], shutter: [-1], lights: ["sun", { type: "sun" }],
    };

    it.each(Object.entries(wrong))("is said and left out: `%s`", (prop, values) => {
        const usual = (opened({}).stage as unknown as Record<string, unknown>)[prop];
        for (const value of values) {
            const { stage, said } = opened({ [prop]: value });
            expect(said, String(value)).toEqual([expect.stringMatching(new RegExp(`^\`${prop}\`: it is .*, not .*\\. It is left out\\.$`))]);
            expect((stage as unknown as Record<string, unknown>)[prop]).toEqual(usual);
        }
    });

    it("is said and left out of a command too", () => {
        for (const [type, args] of Object.entries({
            lensTo: { lens: "85mm" }, focusTo: { focus: -1 }, orbitTo: { distance: 0 }, exposureTo: { exposure: "up" }, lookTo: { target: "ball" },
            lightTo: { light: 0, intensity: "2" }, fogTo: { near: -1 }, environmentTo: { rotation: "half" }, postTo: { strength: NaN }, to: { fov: 200 },
        })) expect(opened({ lights: [{ type: "sun" }] }, [{ type, targetId: "stage", args }]).said, type).toEqual([expect.stringMatching(/: it is .*, not .*It is left out\.$/)]);
    });

    it("names a node to focus on that isn't there", () => {
        for (const props of [{ fStop: 2, focus: "nobody" }, { fStop: 2, focus: "card" }, { fStop: 2, focus: "stage" }]) {
            expect(opened(props).said).toEqual([expect.stringMatching(/^`focus`: there is no 3D node ".*" on this stage/)]);
        }
        expect(opened({ focus: "ball" }).said).toEqual([]);
        expect(opened({}, [{ type: "focusTo", targetId: "stage", args: { focus: "nobody" } }]).said).toEqual([expect.stringMatching(/there is no 3D node "nobody"/)]);
        expect(opened({}, [{ type: "focusTo", targetId: "stage", args: { focus: "ball" } }]).said).toEqual([]);
    });

    it("says which of two lenses wins", () => {
        expect(opened({ lens: 85, fov: 30 }).said).toEqual([expect.stringMatching(/^`lens`: `lens` and `fov` both say how much the camera sees, and `fov` wins/)]);
    });

    it("takes a colour of the clip's theme", () => {
        const props = { lights: [{ type: "sun", color: "accent" }] };
        expect(opened(props).said).toEqual([expect.stringMatching(/`color` is a colour/)]);
        expect(opened(props, [], { colors: { accent: "#e96767" } }).said).toEqual([]);
    });

    it("in an environment, a fog or a pass is its default", () => {
        const { stage, said } = opened({
            environment: { type: "studio", intensity: "1", rotation: NaN, layout: "disco", panels: [panel, { width: 2 }, { ...panel, softness: 3 }, "light"] },
            fog: { type: "distance", color: 7, near: -1, far: 9 },
            post: [{ type: "bloom", strength: "big", radius: 0.2 }, null, { type: "vignette" }],
        });
        expect(said).toHaveLength(12);
        expect(stage.environment).toEqual({ type: "studio", intensity: 1, own: 0, rotation: 0, background: false, blur: 0, panels: [panel, panel] });
        expect(stage.fog).toEqual({ type: "distance", far: 9 });
        expect(stage.post).toEqual([{ type: "bloom", radius: 0.2 }, { type: "vignette" }]);
    });

    it("of an environment is named, with what it takes", () => {
        const bad: Array<[object, string, RegExp]> = [
            [{ type: "studio", floor: 5 }, "floor", /CSS string.*not 5/],
            [{ type: "studio", backdrop: { a: 1 } }, "backdrop", /CSS string/],
            [{ type: "studio", layout: "nope" }, "layout", /"product", "portrait", "rim", "bright"/],
            [{ type: "studio", params: {} }, "params", /has no "params"/],
            [{ type: "image", src: "a.hdr", sun: "no" }, "sun", /true or false/],
            [{ type: "image", src: "a.hdr", exposure: 2 }, "exposure", /has no "exposure"/],
            [{ type: "studio", background: 1 }, "background", /true or false/],
            [{ type: "studio", panels: [{ ...panel, position: "up" }] }, "panels[0].position", /\[x, y, z\]/],
            [{ type: "studio", panels: [panel, { ...panel, color: 7 }] }, "panels[1].color", /CSS string/],
            [{ type: "studio", panels: [{ ...panel, width: -2 }] }, "panels[0].width", /0 or more/],
        ];
        for (const [environment, path, message] of bad) {
            const { said } = opened({ environment });
            expect(said, path).toEqual([expect.stringMatching(message)]);
            expect(said[0]).toContain(`\`environment.${path}\``);
        }
    });

    it("is nothing of what a stage takes", () => {
        const shader = { source: "fn f() {}", language: "wgsl", contract: 1, uniforms: { k: 1 }, textures: [], buffers: {} };
        const good = { ...panel, position: { x: 0, y: 3, z: 1 }, color: [1, 0.5, 0, 1], width: 0, intensity: 0, softness: 1 };
        for (const props of [
            { environment: { type: "studio", intensity: 1.2 }, post: [{ type: "bloom", strength: 0.8 }, { type: "ssr", reach: 4 }], indirect: { reach: 0.5 }, fog: { type: "thick", density: 0.1 }, lights: [{ type: "sun", temperature: 5600 }], lens: 85, fStop: 2 },
            { environment: { type: "studio", layout: "rim", panels: [good, { ...panel, color: undefined }], floor: "red", background: true } },
            { environment: { type: "shader", ...shader }, post: [{ type: "shader", ...shader }] },
            { shadows: false, ground: -2, tone: "agx", target: [0, 1, 0], focus: [0, 1, 0], projection: "orthographic", fov: null, exposure: -1 },
            { shadows: { quality: "high" }, target: { x: 0, y: 1, z: 0 }, post: { type: "outline", color: "#000" } },
            { target: [0, "=1+2", 1], lens: "=50", environment: { type: "studio", intensity: "=2", background: "=1", panels: [{ position: [0, "=1+2", 1], width: "=2", height: 1, softness: "=0.5" }] } },
        ]) expect(opened(props).said, JSON.stringify(props)).toEqual([]);
    });
});
