import { describe, expect, it } from "vitest";
import { mesh } from "@/components/modules/material";
import type { Geometry3D } from "@/render3d/geometry";
import type { Material3D } from "@/render3d/material";
import { Solid } from "@/render3d/solid/solid";

const finish = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }", ink: [0, 0, 0, 1], paper: [1, 1, 1, 1], size: 1, strength: 1, light: 135, outline: 3 };
type Pass = Material3D & { uniforms: { color: number[]; form: number; half: number[] }; depthWrite?: boolean };

const passes = (props: object, geometry: Geometry3D = { type: "sphere" } as never) =>
    mesh({ finish, ...props } as never, geometry).ops().map((op) => (op as unknown as { material: Pass }).material);

describe("a mesh in a finish", () => {
    it("draws its faces and an outline behind them", () => {
        const [face, outline] = passes({ fill: "#ff0000" });
        expect(face).toMatchObject({ type: "surface", depthWrite: true });
        expect(outline).toMatchObject({ type: "surface", faces: "back" });
    });

    it("fades both, the colour's own alpha included", () => {
        for (const pass of passes({ fill: "#ff000080", opacity: 0.5 })) {
            expect(pass.opacity).toBeCloseTo(0.25, 1);
            expect(pass.uniforms.color[3]).toBeCloseTo(0.25, 1);
        }
    });

    it("takes a component's resolved one-colour fill, and leaves a stack of layers alone", () => {
        const layer = { type: "solid", color: [1, 0, 0, 1], opacity: 0.5 };
        expect(passes({ fill: [layer] })[0]).toMatchObject({ type: "surface", opacity: 0.5 });
        expect(passes({ fill: [layer, layer] })[0].type).not.toBe("surface");
    });

    it("knows where a box, a cylinder and a cone have their edges", () => {
        const told = (geometry: Geometry3D) => {
            const { form, half } = passes({ fill: "#ff0000" }, geometry)[0].uniforms;
            return { form, half };
        };
        expect(told(Solid.box({ width: 2, height: 1, depth: 4 }))).toEqual({ form: 1, half: [1, 0.5, 2] });
        expect(told(Solid.cylinder({ radius: 0.5, height: 3 }))).toEqual({ form: 2, half: [0.5, 1.5, 0.5] });
        expect(told(Solid.cone({ radius: 2, height: 3 }))).toEqual({ form: 4, half: [2, 1.5, 2] });
        expect(told(Solid.cylinder({ radius: [1, 2], height: 3 })).form).toBe(3);
        expect(told(Solid.box({ width: 2, height: 1, depth: 4, cornerRadius: 0.1 })).form).toBe(0);
        expect(told(Solid.sphere({ radius: 1 })).form).toBe(0);
    });

    it("casts a shadow from its faces only, since the outline's would fall on them", () => {
        const [face, outline] = mesh({ finish, fill: "#ff0000" } as never, { type: "sphere" } as never).ops() as unknown as { transform?: { shadow?: unknown } }[];
        expect(JSON.stringify(face)).not.toContain('"shadow":false');
        expect(JSON.stringify(outline)).toContain('"shadow":false');
    });
});
