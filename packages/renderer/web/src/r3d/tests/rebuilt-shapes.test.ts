import { expect, it } from "vitest";
import { Graphics3D, Scene3D } from "@motionscript/core";
import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";
import { TextureTable } from "../textures";

it("forgets the shapes of a component that builds them anew each frame", () => {
    const table = new GeometryTable(), textures = new TextureTable();
    const frame = (boxes: number) => {
        const scene = new Scene3D();
        for (let i = 0; i < boxes; i++) scene.draw(new Graphics3D().box({ width: 1 + (i % 3), position: [i, 0, 0] } as never));
        encodeScene3D(scene, { unsupported: new Set(), issues: [] } as never, textures, table);
        return table.sent;
    };
    const held = () => [...Object.values(table)].filter((of) => of instanceof Map).reduce((all, of) => all + of.size, 0);
    expect(frame(20)).toBe(3);
    expect(frame(20)).toBe(0);
    const after = held();
    for (let i = 0; i < 30; i++) expect(frame(20)).toBe(0);
    expect(held()).toBe(after);
});
