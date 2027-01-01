import { describe, expect, it } from "vitest";
import { Graphics3D, Lighting, Mask, Mat, Scene3D, type Color, type LightingData3D, type Material3D, type RenderIssue, type Texture3D } from "@motionscript/core";

import { encodeScene3D } from "../encode";
import { writeMaterial } from "../materials";
import type { UserProgram } from "../../user-shaders";
import type { ShaderWriter } from "../programs";
import { TEXELS, TextureTable } from "../textures";

/** What a material writes, as the values themselves: a colour as itself, a missing number as `null`. */
function written(material: Material3D, program: UserProgram | null = null) {
    const out: unknown[] = [];
    const textures = new TextureTable();
    const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
    const w = {
        u: (v: number) => void out.push(v),
        f: (v: number | undefined) => void out.push(v ?? null),
        words: (a: ArrayLike<number>) => void out.push(...Array.from(a)),
        color: (c: Color | undefined) => void out.push(c ?? null),
    };
    writeMaterial(w, material, { shaders: { shader: (scope: string) => (out.push("shader", scope), program) } as unknown as ShaderWriter, at: { node: "", time: 0 }, textures, report });
    return { out, textures, report };
}

/** After the kind: flags, colour, opacity, faces and blend, alpha test. */
const COMMON = 6;
/** After those: strength, roughness, metalness, emission, its strength, environment, ior, the groups. */
const GROUPS = COMMON + 7;
const REPEAT = 1 | (1 << 2) | 16;
/** What a layer writes of a material with no groups. */
const plain = (roughness: number, metalness: number) => [1, roughness, metalness, null, 1, 1, 1.5, 0];
const groupsOf = (material: Material3D) => written(material).out.slice(GROUPS);

/** Drawn in the colours its mesh has, as all but a look that stands in for a material are. */
const OWN = 1 << 2;

describe("a lit material", () => {
    it("writes no more than its first values when it has no more", () => {
        expect(written({ fill: "#fff", roughness: 0.5 }).out).toEqual([0, OWN, "#fff", null, 0, null, 1, 0.5, 0, null, 1, 1, 1.5, 0]);
        expect(groupsOf({ sheen: { amount: 0 }, layers: [], maps: {} })).toEqual([0]);
    });

    it("writes each group behind its bit", () => {
        expect(groupsOf({ coat: { roughness: 0.2 } })).toEqual([1 << 2, 1, 0.2]);
        expect(groupsOf({ sheen: { color: "#f00", amount: 0.5 } })).toEqual([1 << 3, "#f00", 0.5, 1]);
        expect(groupsOf({ glass: { thickness: 2, tint: "#0f0" } })).toEqual([1 << 4, 1, 2, "#0f0", 2]);
        expect(groupsOf({ brushed: { angle: 30 } })).toEqual([1 << 5, 1, 30, 1]);
        expect(groupsOf({ film: { thickness: [100, 300] } })).toEqual([1 << 6, 1, 1.3, 100, 300]);
        expect(groupsOf({ mirror: { amount: 0.75, fade: 2 } })).toEqual([1 << 7, 0.75, 2]);
        expect(groupsOf({ subsurface: { color: "#f00", radius: 0.02 } })).toEqual([1 << 10, 1, "#f00", 0.02]);
        expect(groupsOf({ coat: {}, mirror: {} })).toEqual([(1 << 2) | (1 << 7), 1, 0, 1, 0]);
    });

    it("writes depth offsets only where there are any", () => {
        const plain = written({ fill: "#fff" }).out, offset = written({ fill: "#fff", polygonOffset: true, polygonOffsetFactor: 1.25, polygonOffsetUnits: 3.5 }).out;
        expect(offset[1]).toBe(512 | OWN);
        expect(offset.slice(COMMON, COMMON + 2)).toEqual([1.25, 3.5]);
        expect(offset.length).toBe(plain.length + 2);
    });

    it("writes one place for its pictures, each read as what it is", () => {
        const { out, textures } = written({ maps: { color: "c.jpg", normal: "n.jpg", orm: "orm.jpg", size: [2, 0.5], offset: [0.1, 0.2] } });
        const orm = [3, REPEAT];
        expect(out.slice(GROUPS)).toEqual([
            3,
            16, 0.5, 0, 0.1, -0, 2, 0.2, 4,
            1 | 2 | (1 << 4) | (1 << 5) | (1 << 6), 1, REPEAT, 2, REPEAT, ...orm, ...orm, ...orm,
            0,
            1, 1, 0, 0.5, 0,
        ]);
        expect(textures.pending.map((r) => [(r.texture as { src: string }).src, r.kind])).toEqual([["c.jpg", TEXELS.color], ["n.jpg", TEXELS.normal], ["orm.jpg", TEXELS.data]]);
    });

    it("says whether its height moves vertices or is found by each pixel", () => {
        const relief = (by?: "vertices" | "pixels") => written({ maps: { height: "h.png" }, relief: { height: 0.02, by } }).out.slice(-3);
        expect([relief(), relief("vertices"), relief("pixels")]).toEqual([[0.02, 0.5, 0], [0.02, 0.5, 0], [0.02, 0.5, 1]]);
    });

    it("projects its pictures, and writes noise in a picture's place", () => {
        const noise = { noise: "ridged", scale: 2, octaves: 3, seed: 7, colors: ["#000", "#fff"] } as const;
        const { out, report } = written({ maps: { color: noise, normal: "n.png", projection: "world", size: 1, sharpness: 8 } });
        expect(out.slice(GROUPS + 1)).toEqual([2, 1, 0, 0, -0, 1, 0, 8, 2, 1, REPEAT, 1, 2, 3, 7, 1, "#000", "#fff", 1, 1, 0, 0.5, 0]);
        expect([...report.unsupported]).toEqual([]);
        const misplaced = written({ maps: { emission: noise } });
        expect(misplaced.report.issues).toMatchObject([{ kind: "missing", feature: "material:maps.emission", message: expect.stringContaining("can't be a noise") }]);
    });

    it("writes a `fill`'s own place beside theirs, where it has one", () => {
        const gradient = [{ type: "linear-gradient", colors: ["#f00", "#00f"] }] as never;
        const across = written({ fill: gradient }).out;
        // How, the shared rows and sharpness, then the span and the colour's rows.
        expect(across.slice(GROUPS + 1, GROUPS + 16)).toEqual([64, 1, 0, 0, -0, 1, 0, 4, 1, 1, 0, 0, -0, 1, 0]);
        const side = written({ fill: "c.jpg", maps: { normal: "n.jpg", size: 0.5 } }).out;
        expect(side.slice(GROUPS + 1, GROUPS + 16)).toEqual([16 | 64, 2, 0, 0, -0, 2, 0, 4, 0, 1, 0, 0, -0, 1, 0]);
        // The colour ends at its edges, the normal map repeats.
        expect(side.slice(GROUPS + 16, GROUPS + 21)).toEqual([1 | 2, 1, 16, 2, REPEAT]);
        expect(written({ fill: "c.jpg" }).out[GROUPS + 1]).toBe(0);
    });

    it("writes how it hides their repeat, unless they have none", () => {
        const maps = { color: { src: "c.jpg", wrapS: "repeat", wrapT: "repeat" }, size: 1, breakup: true } as const;
        const places = (more: object) => { const { out } = written({ maps: { ...maps, ...more } }); return [out[GROUPS + 1], ...out.slice(GROUPS + 9, GROUPS + 11)]; };
        expect(places({ breakupGrid: [5, 7] })).toEqual([16 | 32, 5, 7]);
        expect(places({})).toEqual([16 | 32, 1000, 1000]);
        expect(written({ maps: { ...maps, breakup: false } }).out[GROUPS + 1]).toBe(16);
    });

    it("writes a layer on edges with its width in metres", () => {
        const { out } = written({ layers: [{ mask: { type: "edges", width: 0.05, softness: 0.25, noise: { seed: 2 } }, height: -0.5, material: { roughness: 0.5, metalness: 0 } }] });
        expect(out.slice(GROUPS)).toEqual([1 << 8, 1, 1, -0.5, 5 | (1 << 4), 0.4, -1, 2, 0, 0.05, 0, 0.25, 0, 2 | 4, null, ...plain(0.5, 0)]);
    });

    it("writes all masks of a layer, and the script of one", () => {
        const { out } = written({ layers: [{ mask: [Mask.rim(), Mask.facing(), Mask.shader("fn mask")], height: 0.01, material: { roughness: 0.5, metalness: 0 } }] });
        expect(out.slice(GROUPS)).toEqual([
            1 << 8, 1, 1, 0.01,
            1, 0.5, 4, 0, 0, 0, 0, 0,
            2, 2, 0.5, 4, 0, 0, 0, 0, 0, 3 << 4, 0.5, 4, 0, 0, 0, 0, 0, "shader", "mask",
            2 | 4, null, ...plain(0.5, 0),
        ]);
    });

    it("writes its layers bottom first", () => {
        const dirt = { mask: [{ type: "bottom" }, { type: "noise", scale: 3 }], strength: 0.8, material: { fill: "#ff0000", roughness: 0.6 } } as const;
        const wear = { mask: [{ type: "rim" }, { type: "picture", picture: "/scratches.png", scale: 2 }], material: { metalness: 1, coat: { amount: 0 } } } as const;
        const { out, textures } = written({ layers: [wear, dirt] });
        expect(out.slice(GROUPS)).toEqual([
            1 << 8, 2,
            0.8, 0, 3 | (1 << 4), 0.5, 3, 0, 0, 0, 0, 0, 0, 2047, "#ff0000", ...plain(0.6, 0),
            1, 0, 1 | (2 << 4), 0.5, 2, 0, 1, 1, REPEAT, 1, 0, 0, -0, 1, 0, 0, 0, 0, 0, 4 | 32, null, ...plain(1, 1),
        ]);
        expect(textures.pending.map((r) => r.kind)).toEqual([TEXELS.data]);
        const unlit = written({ lighting: { type: "unlit" }, layers: [dirt] });
        expect(unlit.report.issues).toMatchObject([{ feature: "material:lighting", message: expect.stringContaining("draws no `layers`") }]);
        expect(unlit.out.slice(GROUPS)).toEqual([0]);
    });
});

describe("a scene's lighting", () => {
    const encoded = (scene: LightingData3D | null, own?: LightingData3D) => {
        const drawn = new Scene3D().draw(new Graphics3D().box({ fill: "#ff0000", ...(own && { lighting: own }) }).sphere({ fill: "#00ff00", metalness: 1, ...(own && { lighting: own }) }));
        drawn.lighting(scene);
        return [...encodeScene3D(drawn, { unsupported: new Set() })];
    };

    it("draws what says none of its own as if it had said it", () => {
        for (const lighting of [Lighting.unlit(), Lighting.toon(), Lighting.shader("fn respond", { uniforms: { a: 1 } })]) {
            expect(encoded(lighting)).toEqual(encoded(null, lighting));
            expect(encoded(lighting)).not.toEqual(encoded(null));
            expect(encoded(lighting, { type: "realistic" })).toEqual(encoded(null));
        }
    });

    it("written as a shader draws all that real light does", () => {
        const words = (lighting: LightingData3D) => {
            const { out, report } = written({ lighting, layers: [{ material: { fill: "#fff" } }], coat: {}, subsurface: {} });
            expect(report.issues ?? []).toEqual([]);
            return out;
        };
        const own = words(Lighting.shader("fn respond")), real = words({ type: "realistic" });
        // The rest is the shader: no program of a host here, its time, no numbers, pictures or buffers.
        expect(own).toEqual([...real.slice(0, GROUPS), (real[GROUPS] as number) | (1 << 11), ...real.slice(GROUPS + 1), "shader", "lighting"]);
    });

    it("says nothing of what a material has that it doesn't draw", () => {
        const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const scene = new Scene3D().draw(new Graphics3D().box({ metalness: 1, coat: {} }));
        scene.lighting({ type: "unlit" });
        encodeScene3D(scene, report);
        expect(report.issues).toEqual([]);
    });
});

describe("what is wrong with a mesh's material", () => {
    it("is said once, though each of its parts has it", () => {
        const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const parts = { left: { fill: "#00ff00" }, right: { fill: "#0000ff" }, top: { fill: "#ff0000" } } as never;
        encodeScene3D(new Scene3D().draw(new Graphics3D().box({ material: Mat.lit({ lighting: { type: "unlit" }, layers: [{ material: { fill: "#fff" } }] }), parts } as never)), report);
        expect(report.issues.filter((i) => i.feature === "material:lighting")).toHaveLength(1);
    });
});

describe("a mesh without uvs", () => {
    const issues = (maps: object, uv?: number[]) => {
        const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const geometry = { type: "buffer" as const, position: [0, 0, 0, 1, 0, 0, 0, 1, 0], uv };
        encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(geometry, { material: { maps } })), report, new TextureTable());
        return report.issues.map((i) => i.feature);
    };

    it("says what to write where a picture would have no place", () => {
        expect(issues({ color: "a.png" })).toEqual(["material:maps.projection"]);
        expect(issues({ color: "a.png" }, [0, 0, 1, 0, 0, 1])).toEqual([]);
        expect(issues({ color: "a.png", projection: "object", size: 1 })).toEqual([]);
        expect(issues({ color: { noise: "fbm" } })).toEqual([]);
    });

    it("asks for them for a `fill` once a side, and none over the object", () => {
        const of = (material: object) => {
            const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
            const geometry = { type: "buffer" as const, position: [0, 0, 0, 1, 0, 0, 0, 1, 0] };
            encodeScene3D(new Scene3D().draw(new Graphics3D().mesh(geometry, material as never)), report, new TextureTable());
            return report.issues.map((i) => i.feature);
        };
        expect(of({ fill: "a.png", material: { maps: { normal: "n.png", projection: "object", size: 1 } } })).toEqual(["material:maps.projection"]);
        expect(of({ fill: "a.png", fillSpan: "object" })).toEqual([]);
    });
});

describe("the other materials", () => {
    it("write what their kind has", () => {
        expect(written(Mat.points({ size: 3, sizeAttenuation: false })).out).toEqual([5, (1 << 10) | (1 << 4) | OWN, null, null, 0, null, 3, 0]);
        expect(written(Mat.lineDashed({ color: "#111", dashSize: 2 })).out).toEqual([6, (1 << 11) | (1 << 4) | OWN, "#111", null, 0, null, 2, null, null]);
        expect(written(Mat.sprite({ map: "a.png", rotation: 30 })).out).toEqual([7, (1 << 4) | OWN, null, null, 0, null, 30, 1, 0, 1, 0, 0, -0, 1, 0, 4, 1, 1, 16, 0]);
        expect(written(Mat.normal({ flat: true })).out).toEqual([3, 8 | OWN, null, null, 0, null]);
    });

    it("say what one that is gone is now, and are drawn as a lit one", () => {
        const { out, report } = written({ type: "standard", fill: "#fff" } as unknown as Material3D);
        expect(out[0]).toBe(0);
        expect(report.issues[0]).toMatchObject({ feature: "material:type", message: expect.stringContaining('no "standard" material') });
    });
});

describe("what is wrong with a part", () => {
    it("says which part, each on its own, and leaves the mesh's own mistakes to the mesh", () => {
        const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[] };
        const wrong = { coat: { strength: 1 } } as Material3D;
        encodeScene3D(new Scene3D().draw(new Graphics3D().box({ material: { sheen: { strength: 1 } } as never, parts: { top: wrong, right: { ...wrong } } })), report, new TextureTable());
        expect(report.issues.map((i) => [i.feature, i.message.replace(/`: [^`].*/, "`")])).toEqual([
            ["material:sheen.strength", "`sheen` has no `strength`"],
            ["material:parts.top.coat.strength", "In the part `top`: `coat` has no `strength`"],
            ["material:parts.right.coat.strength", "In the part `right`: `coat` has no `strength`"],
        ]);
    });
});

describe("the textures of a scene", () => {
    const frame = (textures: TextureTable, map: Texture3D) => {
        const w = encodeScene3D(new Scene3D().draw(new Graphics3D().box({ width: 1, fill: map })), undefined, textures);
        return Array.from(w);
    };

    it("are let go of once nothing has drawn them for a while", () => {
        const textures = new TextureTable();
        frame(textures, "a.png");
        // How many went and which, then whether a pixel shows one place.
        for (let i = 0; i < 119; i++) expect(frame(textures, "b.png").slice(-2)).toEqual([0, 0]);
        expect(frame(textures, "b.png").slice(-3)).toEqual([1, 1, 0]);
        expect([...textures.all.keys()]).toEqual([2]);
        textures.pending.length = 0;
        frame(textures, "a.png");
        expect(textures.pending.map((r) => r.id)).toEqual([3]);
    });

    it("are sent again when their data says it has changed", () => {
        const textures = new TextureTable();
        const data = { data: [0, 0, 0, 255], width: 1, height: 1, revision: 1 };
        frame(textures, data);
        frame(textures, data);
        expect(textures.pending).toHaveLength(1);
        data.revision = 2;
        frame(textures, data);
        expect(textures.pending.map((r) => r.id)).toEqual([1, 1]);
    });
});

describe("a surface shader's material", () => {
    const SOURCE = "fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }";
    /** After its shader: whether it reads a mirror, its reach, a volume's steps. */
    const OVER = COMMON + 2 + 3;

    it("writes what lies over it as a lit material does", () => {
        const over = {
            coat: { roughness: 0.2 }, glass: { amount: 0.8, thickness: 0.3 }, ior: 1.3, strength: 0.5, environment: 0.4, sheen: {}, film: {}, subsurface: {},
            brushed: { map: "brush.png" }, layers: [{ mask: Mask.top(), material: { fill: "#fff", maps: { color: "snow.png" } } }], lighting: Lighting.shader("fn respond"),
        } as const;
        for (const options of [{}, { coat: {} }, over]) {
            expect(written(Mat.shader(SOURCE, options)).out.slice(OVER)).toEqual(written(Mat.lit(options)).out.slice(COMMON));
        }
        expect(written(Mat.shader(SOURCE, { mirror: true })).out[OVER - 3]).toBe(1);
        expect(written(Mat.shader(SOURCE, { mirror: { amount: 0.5 } })).out.slice(OVER)).toEqual(written(Mat.lit({ mirror: { amount: 0.5 } })).out.slice(COMMON));
    });

    it("has nothing over a final colour, and says so", () => {
        const shade = { report: { uses: 0 } } as unknown as UserProgram;
        const { out, report } = written(Mat.shader("fn shade", { coat: {}, layers: [] }), shade);
        expect(out.slice(OVER)).toEqual(written(Mat.lit({})).out.slice(COMMON));
        expect(report.issues.map((i) => i.message)).toEqual([expect.stringMatching(/^`coat`, `layers`: a `fn shade`.*Write `fn surface`/)]);
    });

    it("marks the scene as holding glass, in a colour only its shader knows", () => {
        const glass = { any: false, tinted: undefined as string | undefined }, w = { u() {}, f() {}, words() {}, color() {} };
        const write = (material: Material3D) => writeMaterial(w, material, { shaders: { shader: () => null } as unknown as ShaderWriter, at: { node: "n", time: 0 }, textures: undefined, report: { unsupported: new Set(), issues: [] }, glass });
        write(Mat.shader(SOURCE));
        expect(glass.any).toBe(false);
        write(Mat.shader(SOURCE, { glass: {} }));
        expect(glass).toEqual({ any: true, tinted: "n" });
    });
});
