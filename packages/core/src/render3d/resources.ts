/** A file a 3D scene reads that core can't decode itself: the storage adapter loads it by its kind. */
export type Canvas3DResourceKind = "hdr" | "exr" | "gltf";

/** The key a scene's file is tracked under in the asset scope. */
export function canvas3DResourceKey(kind: Canvas3DResourceKind, src: string): string {
    return `3d:${kind}:${src}`;
}

/** The file a scene tracks under `key`, a picture on a surface among them, or `null` for what is no file. */
export function canvas3DResourceOf(key: string): { kind: Canvas3DResourceKind | "image"; src: string } | null {
    const [, kind, src] = /^3d:(image|hdr|exr|gltf):(.*)$/s.exec(key) ?? [];
    return kind === undefined ? null : { kind: kind as Canvas3DResourceKind | "image", src };
}
