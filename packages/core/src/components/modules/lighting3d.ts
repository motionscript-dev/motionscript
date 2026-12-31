import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { lerpLighting3D, lightingOf, type LightingData3D } from "@/render3d/lighting";

/** A 3D stage's `lighting` entry: how what says none of its own answers light. One changes to another at the end of a tween, but for what a shader is given. */
export function lightingEntry(): Type<LightingData3D | undefined> {
    return Types.custom<LightingData3D | undefined>(undefined, { resolve: lightingOf, lerp: lerpLighting3D, kind: "lighting3d" });
}
