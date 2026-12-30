import type { Color } from "@/attributes/shape/fill/color/parser";
import type { Vector3 } from "@/render3d/vector3";

/** One of the materials a 3D node is drawn with. */
export interface MaterialPlace {
    /** The node's structural path. */
    path: string;
    /** The part of its mesh, where that has a material of its own (`parts`). */
    part?: string;
    /** Which of that material's `layers`, topmost first as they are written; `null` for the material under them. */
    layer: number | null;
}

/** Shows where a material is, over the picture: the host's, never the document's, so nothing exported or captured has it. */
export interface MaterialMark extends MaterialPlace {
    /** Laid over the material as solidly as the color is, and as much of it shows. */
    color: Color;
}

/** {@link MaterialPlace} by the node's id, as a backend knows it. */
export interface DrawnMaterialPlace extends Omit<MaterialPlace, "path"> {
    nodeId: string;
    /** Where in the scene that is, from a backend that can tell. */
    at?: Vector3;
}

/** What a backend needs to draw a {@link MaterialMark}. */
export interface MaterialMarkDraw extends Omit<DrawnMaterialPlace, "at"> {
    color: Color;
}
