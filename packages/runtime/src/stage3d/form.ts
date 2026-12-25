import type { CameraData3D } from "@motionscript/core";
import type { Outline3D } from "./cut-out";
import type { StagePhoto3D } from "./compare";
import type { StagePicture3D } from "./stage";

export interface PhotoFormOptions3D {
    /** One or more, each with its `camera` and `mask`; 15 to 30 degrees between neighbours is best. A mask given as an outline is moved to the thing's edge first. */
    photos: readonly StagePhoto3D[];
    /** Places marked in the photos, as `camera` was given them: they hold the cameras where little else can be matched. */
    marks?: readonly { at: { x: number; y: number; z: number }; pixels: Readonly<Record<string, readonly [number, number]>> }[];
    /** A .glb file with a first form in the cameras' units, of closed parts. Photos move it where they tell its place; what none shows stays as it is there. */
    start?: Uint8Array;
    /** The part to work out finer than the rest, as a box around it in the cameras' units: it gets finer relief and half as many triangles again as the whole has. */
    detail?: { min: [number, number, number]; max: [number, number, number] };
    /** Only the thing's body, in seconds. */
    body?: boolean;
    /** Default 150,000, without those that `detail` adds. */
    triangles?: number;
    /** Of the sheet, about 1500 px wide at 1. */
    scale?: number;
    /** What is being done, and how much of the whole is behind it, 0 to 1. */
    onStep?(what: string, done: number): void;
}

export interface PhotoForm3D {
    /** The form as a .glb file with places in one picture, `relief` being the PNG file of {@link PhotoForm3D.relief}. */
    glb(relief: Uint8Array, name?: string): Uint8Array;
    /** Its fine relief, as a normal picture. */
    relief: StagePicture3D;
    /** The photos' cameras corrected by what they show, which the form belongs to, and the outlines as they were used. */
    cameras: { photo: string; camera: CameraData3D; outline: Outline3D | null }[];
    /** Photos beside the form, and in colours where it was measured. */
    sheet: StagePicture3D;
    report: {
        /** Shares of the surface: measured in two photos or more; shown by photos, but its depth taken from light, outlines and what is around it; and shown by none. */
        measured: number;
        shaped: number;
        unseen: number;
        /** What holds where no photo shows it. */
        rest: "start" | "guess";
        /** False when no two photos stand near enough to each other to compare: then it is the body only. */
        compared: boolean;
        /** Whether the photos leave open how deep it is, all taken from about one side and with no start form: then it was held to about its width. */
        depthOpen: boolean;
        photos: { photo: string; nearest: string | null; angle: number | null; /** How much of the photo's outline and the form's are the same. */ overlap: number; /** Degrees its camera was turned. */ turned: number }[];
        /** Spots found in several photos, and how far off half of them were at the most, in pixels, before the cameras were corrected and after. */
        spots: { count: number; before: number; after: number } | null;
        /** Where one more photo would show most of what none does, degrees around from the first one, to the right above 0, and the share it shows. */
        next: { around: number; shows: number } | null;
        bounds: { min: [number, number, number]; max: [number, number, number] };
        /** How wide it is at heights from its foot to its top. */
        widths: { y: number; x: [number, number]; z: [number, number] }[];
        triangles: number;
        size: number;
    };
    /** The same in a few lines. */
    text: string[];
}

/** A thing's form from photos of it whose cameras are known: measured where two show the same spot, shaped by outline and light where one does. */
export async function formOfPhotos3D(options: PhotoFormOptions3D): Promise<PhotoForm3D> {
    // Long, and needed by nothing else.
    const { formPhotos } = await import("../photo-form/photos");
    return formPhotos(options);
}
