import { GeoBorder } from "./border";
import { GeoGlobe, GeoGlobe3d } from "./globe";
import { GeoMap, GeoMap3d } from "./map";

// Typed by name, so the declaration names each component rather than spelling out its type through core.
export const NODES: (typeof GeoBorder | typeof GeoGlobe | typeof GeoGlobe3d | typeof GeoMap | typeof GeoMap3d)[] = [
    GeoBorder,
    GeoGlobe,
    GeoGlobe3d,
    GeoMap,
    GeoMap3d,
];
