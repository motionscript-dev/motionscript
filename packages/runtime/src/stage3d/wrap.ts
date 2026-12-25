import type { Box3 } from "@motionscript/core";
import type { StagePhoto3D } from "./compare";
import type { Stage3D, StagePicture3D } from "./stage";
import type { StageSubjectOptions3D } from "./subject";

export interface StageBrightnessOptions3D extends StageSubjectOptions3D {
    /** Each with its `camera`, as for {@link wrapStage3D}. */
    photos: readonly StagePhoto3D[];
}

export interface StageBrightness3D {
    /** What the colours of photos have to be multiplied by, roughly, to look as bright in this stage as in the photos: over 1 where it is dim. */
    brightness: number;
    /** Where the model stands, to tell whether it does so at another moment too. */
    bounds: Box3;
}

export interface StageWrapOptions3D extends StageSubjectOptions3D {
    /** Each with its `camera`. The subject's `mask` keeps what is behind it off the model. */
    photos: readonly StagePhoto3D[];
    /** Named parts of its meshes, or ids of nodes, that take the photos. Defaults to all that are neither mirrors nor see-through. */
    only?: readonly string[];
    /** Those that do not. */
    skip?: readonly string[];
    /** The longest side of the picture. Default 4096, or less where the photos show no more. */
    size?: number;
    /** How much of the light the photos were taken in is taken out of them, 0 to 1. Defaults to all where the form explains how unevenly bright they are, and to none where it does not. */
    light?: number;
    /** How much higher a light spot stands than a dark one, in the stage's units. Default 0. */
    relief?: number;
    /** Of the sheet, 1500 px wide at 1. */
    scale?: number;
}

export interface StageWrap3D {
    /** What `Mat.wrapped` takes, each to be written as a file: the map as it is, without loss. `null` where all went into {@link models}. */
    tiled: { color: StagePicture3D; map: StagePicture3D } | null;
    /** Model files whose own UVs give every spot a place: the colour picture of each mesh by its key in the file, for {@link colourGlb}. Meshes that share the places of one picture have the same one. */
    models: { src: string; node: string; pictures: ReadonlyMap<string, StagePicture3D> }[];
    /** Two of the photos beside the model from there, and the side they show least. */
    sheet: StagePicture3D;
    report: {
        stage: string;
        frame: number;
        size: { width: number; height: number };
        /** The share of the surface no photo shows, made up from what is around it. */
        unseen: number;
        /** The share seen at a slant, whose colour is the photos' and whose grain is made up. */
        slanted: number;
        /** Units to a pixel of the picture, and to one of the photo that looks closest. */
        texel: number;
        finest: number;
        /** What was found of the light: how much of it was taken out, and how much of the photos' unevenness the form explains. `null` where it was to stay, or too little is seen to tell. */
        light: { taken: number; uneven: number; explained: number; error: number; each: boolean } | null;
        /** What the colour is multiplied by for the model to be as bright in this stage's light as in the photos: in `Mat.wrapped`, and already in the pictures of {@link StageWrap3D.models}. */
        brightness: number;
        /** Whether this stage is so much dimmer than the photos that `brightness` was left at 1. */
        dim: boolean;
        /** Of what several photos show, the share where they show different things, and the parts most of it is on; and the share where one is only darker, in the shade. */
        disputed: { share: number; on: string[] };
        shaded: { share: number; on: string[] };
        /** What each photo was multiplied by to agree with the others, red, green and blue. */
        gains: { photo: string; gain: [number, number, number] }[];
        parts: { piece: string; part: string; area: number; unseen: number }[];
        /** What takes `Mat.wrapped({ piece, brightness, ...material })`: each mesh's parts, `""` for the rest of it, with what they keep of their own material but the `maps` that are `computed`; and the parts that keep all of it. */
        meshes: { node: string; model?: string; parts: { name: string; piece: number; material: Record<string, unknown>; computed: string[] }[]; left: string[] }[];
        notes: string[];
    };
    /** The same in a few lines. */
    text: string[];
}

/** How bright a stage lights its model from where the photos were taken, in about a second, without laying them on: to take the moment of a document whose stage is nearest. `null` where the photos show too little of the model. */
export async function stageBrightness3D(stage: Stage3D, options: StageBrightnessOptions3D): Promise<StageBrightness3D | null> {
    const { stageDimness } = await import("../photo-wrap/stage");
    return stageDimness(stage, options);
}

/** The photos laid on the model, as pictures of its own that show from every side alike. */
export async function wrapStage3D(stage: Stage3D, options: StageWrapOptions3D): Promise<StageWrap3D> {
    // Long, and needed by nothing else.
    const { wrapStage } = await import("../photo-wrap/stage");
    return wrapStage(stage, options);
}
