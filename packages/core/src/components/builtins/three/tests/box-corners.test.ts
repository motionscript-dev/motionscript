import { describe, expect, it } from "vitest";

import { Box3D } from "@/components/builtins/three/three";
import { Scene3D } from "@/render3d/scene3d";

/** The shape a box of these props draws, as the descriptor states it. */
function shape(props: object): string {
    const scene = new Scene3D();
    new Box3D(props as never).render(scene);
    const mesh = scene.ops().find((op) => op.kind === "mesh") as { geometry: unknown };
    return JSON.stringify(mesh.geometry);
}

describe("a box's corners", () => {
    it("are rounded unless it asks for them angled", () => {
        expect(shape({ cornerRadius: 0.1 })).not.toContain("bevel");
        expect(shape({ cornerRadius: 0.1, cornerStyle: "rounded" })).not.toContain("bevel");
    });

    it("are cut flat by one flat bevel, never past the middle of the shortest side", () => {
        const angled = shape({ height: 0.2, cornerRadius: 1, cornerStyle: "angled" });
        expect(angled).toContain("bevel");
        expect(angled).toContain('"profile":0');
        expect(angled).toContain('"width":0.0999');
        expect(angled).not.toContain("cornerRadius");
    });

    it("stay sharp where there is no radius", () => {
        expect(shape({ cornerStyle: "angled" })).not.toContain("bevel");
    });
});
