import { describe, expect, it } from "vitest";
import { mesh } from "@/components/modules/material";
import type { Material3D } from "@/render3d/material";

const finish = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }", ink: [0, 0, 0, 1], paper: [1, 1, 1, 1], size: 1, strength: 1, light: 135, outline: 3 };
type Pass = Material3D & { uniforms: { color: number[] }; depthWrite?: boolean };

const passes = (props: object) =>
    mesh({ finish, ...props } as never, { type: "sphere" } as never).ops().map((op) => (op as unknown as { material: Pass }).material);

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

    it("casts a shadow from its faces only, since the outline's would fall on them", () => {
        const [face, outline] = mesh({ finish, fill: "#ff0000" } as never, { type: "sphere" } as never).ops() as unknown as { transform?: { shadow?: unknown } }[];
        expect(JSON.stringify(face)).not.toContain('"shadow":false');
        expect(JSON.stringify(outline)).toContain('"shadow":false');
    });
});
