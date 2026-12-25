import { GeoGlobe } from "./globe";
import { GeoMap } from "./map";
import { GeoRegion } from "./region";

// Typed by name, so the declaration names each component rather than spelling out its type through core.
export const NODES: (typeof GeoGlobe | typeof GeoMap | typeof GeoRegion)[] = [GeoGlobe, GeoMap, GeoRegion];
