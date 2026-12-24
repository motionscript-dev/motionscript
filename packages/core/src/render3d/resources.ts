/** A file a 3D scene reads that core can't decode itself: the storage adapter loads it by its kind. */
export type Canvas3DResourceKind = "hdr" | "exr" | "gltf";

/** The key a scene's file is tracked under in the asset scope. */
export function canvas3DResourceKey(kind: Canvas3DResourceKind, src: string): string {
    return `3d:${kind}:${src}`;
}
