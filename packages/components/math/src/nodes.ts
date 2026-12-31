import { Latex } from "./tex/node";

/** Every node type this package publishes, for `new Engine(platform, { nodes: NODES })`. Listing the values survives `sideEffects: false` bundling. */
// Typed by name, so the declaration names each component rather than spelling out its type through core.
export const NODES: (typeof Latex)[] = [Latex];
