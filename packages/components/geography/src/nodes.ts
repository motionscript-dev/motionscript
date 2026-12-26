import { GeoGlobe } from "./globe";
import { GeoRegion } from "./region";

// Typed by name, so the declaration names each component rather than spelling out its type through core.
export const NODES: (typeof GeoGlobe | typeof GeoRegion)[] = [GeoGlobe, GeoRegion];
