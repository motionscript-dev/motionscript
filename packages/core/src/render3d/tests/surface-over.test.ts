import { describe, expect, it } from "vitest";
import { Graphics3D, resolveMaterialShorthand3D } from "../graphics3d";
import { Mat } from "../builders";
import { looksOf3D } from "../looks";
import { Mask } from "../masks";
import type { SurfaceMaterial3D } from "../material";
import { lerpMaterial3D, overSurface3D, unknownInMaterial3D } from "../material-lit";
import { Scene3D } from "../scene3d";
import { forEachTexture3D } from "../walk";

const SOURCE = "fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }";
const over = { coat: { roughness: 0.2 }, sheen: {}, layers: [{ mask: Mask.top(), material: { fill: "#fff", maps: { color: "snow.png" } } }], brushed: { map: "brush.png" }, film: { map: "film.png" } } as const;

describe("what lies over an author's surface", () => {
    it("is what a lit material has over its own", () => {
        const material = Mat.shader(SOURCE, { ...over, mirror: { amount: 0.5 }, reach: 2 });
        expect(overSurface3D(material)).toEqual({ ...over, mirror: { amount: 0.5 } });
        expect(overSurface3D(material)).toBe(overSurface3D(material));
        expect(overSurface3D(Mat.shader(SOURCE, { mirror: true }))).toEqual({});
        expect(unknownInMaterial3D(material)).toEqual([]);
        expect(unknownInMaterial3D({ ...material, relief: {} } as never)).toHaveLength(1);
    });

    it("has its pictures loaded", () => {
        const pictures: unknown[] = [];
        forEachTexture3D(new Scene3D().draw(new Graphics3D().box({ material: Mat.shader(SOURCE, over) })), (t) => void pictures.push(t));
        expect(pictures.sort()).toEqual(["brush.png", "film.png", "snow.png"]);
    });

    it("is part of its look, its numbers are not", () => {
        const look = (more: object) => looksOf3D(new Scene3D().draw(new Graphics3D().box({ material: Mat.shader(SOURCE, more) })))[0];
        const bare = look({});
        for (const [key, value] of Object.entries({ ...over, subsurface: {}, mirror: {}, glass: {} })) expect(look({ [key]: value }), key).not.toEqual(bare);
        expect(look({ coat: { amount: 0 }, sheen: { amount: 0 }, layers: [], ior: 1.3 })).toEqual(bare);
        expect(look({ coat: { roughness: 0.1 } })).toEqual(look({ coat: { roughness: 0.9 } }));
    });

    it("comes with a mesh whose surface is written in WGSL", () => {
        const material = resolveMaterialShorthand3D({ surface: { source: SOURCE }, coat: {}, material: { layers: over.layers } } as never) as SurfaceMaterial3D;
        expect(material).toMatchObject({ type: "surface", source: SOURCE, coat: {}, layers: over.layers });
    });

    it("blends into another of the same shader, its values too", () => {
        const from = Mat.shader(SOURCE, { uniforms: { a: 0 }, coat: { amount: 0 }, opacity: 1, reach: 1 }), to = Mat.shader(SOURCE, { uniforms: { a: 1 }, coat: { amount: 1 }, opacity: 0, reach: 3 });
        expect(lerpMaterial3D(from, to, 0.5)).toMatchObject({ type: "surface", source: SOURCE, uniforms: { a: 0.5 }, coat: { amount: 0.5 }, opacity: 0.5, reach: 2 });
        expect(lerpMaterial3D(from, to, 0)).toEqual(from);
        expect(lerpMaterial3D(from, to, 1)).toEqual(to);
        const other = Mat.shader("fn surface");
        expect(lerpMaterial3D(from, other, 0.5)).toBe(from);
    });
});
