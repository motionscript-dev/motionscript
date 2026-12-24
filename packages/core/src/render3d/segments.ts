/** Subdivision counts as one name. three spells this ten ways (`widthSegments`, `radialSegments`, `tubularSegments`, `detail`, ...); every geometry here takes one {@link Segments3D} and documents the per-axis meaning on the shape. A scalar applies to every axis (just raising resolution); a tuple is per-axis in the shape's documented order. */
export type Segments3D =
    | number
    | readonly [number]
    | readonly [number, number]
    | readonly [number, number, number];
