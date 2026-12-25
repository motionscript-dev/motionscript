/** What to say of a 3D scene that is written as engine 1 took it, or in two ways at once. */

export const NO_DOF = "depth of field is the camera's: set `fStop` (2.8 blurs much of the background, 16 hardly anything) and `focus`, a distance, a point or a node, on the stage or the camera.";

export const NO_SSAO = "what darkens creases is the stage's `indirect`: `true`, or `{ strength, reach }`, with `bounce: 0` for no light coming back.";

/** What to say of a post pass that is something else now. */
export const NO_PASS: Readonly<Record<string, string>> = { dof: NO_DOF, ssao: NO_SSAO };

export const TWO_LENSES = "`lens` and `fov` both say how much the camera sees, and `fov` wins: set one of them.";

/** The shapes `Geo` built in engine 1, and what builds each now. */
export const MOVED_SHAPES: Readonly<Record<string, string>> = {
    ...Object.fromEntries(["box", "sphere", "plane", "cylinder", "cone", "torus", "torusKnot", "circle", "ring", "capsule", "extrude", "lathe", "tube"].map((shape) => [shape, `Solid.${shape}({ … })`])),
    ...Object.fromEntries(["tetrahedron", "octahedron", "icosahedron", "dodecahedron"].map((shape) => [shape, `Solid.polyhedron({ shape: "${shape}", … })`])),
};
