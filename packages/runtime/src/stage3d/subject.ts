import { backdropParts3D, partsBounds3D, type Box3, type ScenePart3D } from "@motionscript/core";
import { Stage3DError } from "./error";
import type { Stage3D } from "./stage";

/** Which part of a stage is the model. */
export interface StageSubjectOptions3D {
    /** Only what is inside these nodes. */
    nodes?: readonly string[];
    /** Without what is inside these. */
    hide?: readonly string[];
    /** Keeps what looks like a ground or a backdrop. */
    backdrop?: boolean;
}

export interface StageSubject3D {
    parts: ScenePart3D[];
    /** Every part that is not the subject, by `op`. */
    omit: number[];
    backdrops: ScenePart3D[];
    /** Around the subject. */
    bounds: Box3;
}

export function stageSubject3D(stage: Stage3D, { nodes = [], hide = [], backdrop }: StageSubjectOptions3D = {}): StageSubject3D {
    const known = new Set(stage.parts.flatMap((part) => part.nodes));
    for (const id of [...nodes, ...hide]) {
        if (!known.has(id)) throw new Stage3DError(`Nothing in the 3D stage "${stage.id}" is drawn by a node "${id}".`, "UNKNOWN_NODE", `Its nodes: ${[...known].join(", ") || "none"}.`);
    }
    const shown = stage.parts.filter((part) => (nodes.length === 0 || nodes.some((id) => part.nodes.includes(id))) && !hide.some((id) => part.nodes.includes(id)));
    const backdrops = backdrop ? [] : backdropParts3D(shown);
    const parts = shown.filter((part) => !backdrops.includes(part));
    if (parts.length === 0) {
        const why = stage.parts.length === 0 ? "draws nothing at this frame" : shown.length === 0 ? "has nothing left to show: `hide` takes all of it away" : "has nothing left to show: all of it looks like a ground or a backdrop";
        throw new Stage3DError(`The 3D stage "${stage.id}" ${why}.`, "NOTHING_TO_SHOW", stage.parts.length === 0 ? "Look at another frame." : `Hide less, or keep the \`backdrop\`. Its nodes: ${[...known].join(", ")}.`);
    }
    const unmade = unmadeSolids(stage, parts);
    if (unmade.length === parts.length) throw new Stage3DError(`The 3D stage "${stage.id}" has nothing to show: ${unmadeText(unmade)}.`, "NOTHING_TO_SHOW", "A size of 0 or less gives nothing; any other mistake is among the frame's issues, with its step.");
    const bounds = partsBounds3D(parts.filter((part) => !unmade.includes(part)));
    if (!bounds) throw new Stage3DError(`Nothing left in the 3D stage "${stage.id}" can be measured.`, "NOTHING_TO_SHOW", "Particles and geometry made on the GPU have no known size. Name another node, or hide less.");
    return { parts, omit: stage.parts.filter((part) => !parts.includes(part)).map((part) => part.op), backdrops, bounds };
}

/** Solids whose steps gave no surface, which the frame leaves out: what size those steps have says nothing then. */
const unmadeSolids = (stage: Stage3D, parts: readonly ScenePart3D[]) => parts.filter((part) => {
    const made = stage.geometry(part.op);
    return Boolean(made?.solid && !made.position?.length);
});

const unmadeText = (parts: readonly ScenePart3D[]) => {
    const names = [...new Set(parts.map((part) => `"${describePart3D(part).node}"`))];
    return `the solid${names.length === 1 ? "" : "s"} of ${names.join(", ")} could not be made from ${names.length === 1 ? "its" : "their"} steps`;
};

/** What a picture of `subject` leaves out or cannot vouch for, in words. */
export function subjectNotes3D(stage: Stage3D, { parts, backdrops }: StageSubject3D): string[] {
    const notes: string[] = [];
    if (backdrops.length > 0) notes.push(`Left out as ground or backdrop: ${backdrops.map((part) => `${describePart3D(part).node} ${part.kind} ${sizeOf3D(part.bounds!).join(" x ")}`).join("; ")}. The \`backdrop\` option keeps them.`);
    const unmade = unmadeSolids(stage, parts);
    if (unmade.length > 0) notes.push(`Not drawn: ${unmadeText(unmade)}.`);
    const unmeasured = parts.filter((part) => !part.bounds && !unmade.includes(part));
    if (unmeasured.length > 0) notes.push(`${unmeasured.length} object${unmeasured.length === 1 ? " has" : "s have"} no known size (${[...new Set(unmeasured.map((part) => part.kind))].join(", ")}), so the framing ignores ${unmeasured.length === 1 ? "it" : "them"}.`);
    if (stage.unshaped.length > 0) notes.push(`Clay, wireframe and outlines leave out ${stage.unshaped.join(", ")}.`);
    return notes;
}

export function describePart3D(part: ScenePart3D) {
    return { node: part.nodes[part.nodes.length - 1], kind: part.kind, size: part.bounds && sizeOf3D(part.bounds) };
}

export const sizeOf3D = ({ min, max }: Box3): [number, number, number] => [round(max.x - min.x), round(max.y - min.y), round(max.z - min.z)];

export function round(value: number, digits = 3): number {
    return Number(value.toFixed(digits)) + 0;
}
