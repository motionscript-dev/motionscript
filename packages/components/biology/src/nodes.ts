import { MacroMolecule } from "./macro";
import { SmallMolecule } from "./small";

// Typed by name, so the declaration names each component rather than spelling out its type through core.
export const NODES: (typeof MacroMolecule | typeof SmallMolecule)[] = [MacroMolecule, SmallMolecule];
