import { describe, expect, it } from "vitest";
import { withTheme } from "@/attributes/shape/fill/color/parser";
import { Rect } from "@/components/builtins/geometry/geometry";
import { Text } from "@/components/builtins/text/text";
import { Box3D } from "@/components/builtins/three/three";
import { Registry } from "@/document/registry";

const SOURCE = "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }";
const theme = {
    colors: { ink: "#000000" },
    typography: { panel: { fontSize: 33 } },
    finishes: { print: { source: SOURCE } },
    styles: {
        panel: { props: { fill: "#ff0000", cornerRadius: 12, height: 40, nonsense: 1, finish: "print" }, types: { rect: { opacity: 0.5 } } },
        solid: { props: { finish: "print", roughness: 0.4 } },
    },
};

describe("a style named by `variant`", () => {
    it("fills what the node leaves unset, takes only the props the type has, and yields to its own", () => {
        withTheme(theme, () => {
            const rect = Rect({ variant: "panel", cornerRadius: 3 } as never) as unknown as Record<string, unknown> & { fill: { color: number[] }[] };
            expect(rect.fill[0].color[0]).toBe(1);
            expect(rect.cornerRadius).toMatchObject({ topLeft: expect.anything() });
            expect(JSON.stringify(rect.cornerRadius)).toContain("3");
            expect(JSON.stringify(rect.cornerRadius)).not.toContain("12");
            expect(rect.opacity).toBe(0.5);
            expect(rect.height).toBe(40);
            expect("nonsense" in rect).toBe(false);
            expect((rect.finish as { source: string }).source).toBe(SOURCE);
            expect((Box3D({ variant: "solid" } as never) as unknown as Record<string, unknown>).roughness).toBe(0.4);
        });
    });

    it("is a text's typography preset, never its style", () => {
        withTheme(theme, () => {
            const text = Text({ variant: "panel", text: "a" }) as unknown as Record<string, unknown>;
            expect(text.opacity).toBe(1);
        });
    });

    it("applies to a document's nodes", () => {
        const registry = new Registry({ nodes: { rect: Rect.node } } as never);
        withTheme(theme, () => {
            const node = registry.instantiate({ id: "a", type: "rect", props: { variant: "panel" } } as never) as unknown as Record<string, unknown>;
            expect(node.height).toBe(40);
        });
        const plain = registry.instantiate({ id: "a", type: "rect", props: { variant: "panel" } } as never) as unknown as Record<string, unknown>;
        expect(plain.height).toBe("fill");
    });
});
