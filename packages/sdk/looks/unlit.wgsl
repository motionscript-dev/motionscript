// The surface's own colour, whatever the light. `{ type: "unlit" }` keeps its colour from the stage's tone curve too:
// this is for a look that starts flat and adds to it.
//
// Lighting.shader(UNLIT)

fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
    return s.color;
}
