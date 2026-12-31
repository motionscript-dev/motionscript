# Looks

Lightings in WGSL, for `Lighting.shader(SOURCE, { uniforms })` on a stage or a material. They are here to be copied and changed: each file
is whole, says at its top what to give it, and names its numbers in `Params`.

| File | What it is | Writes |
|---|---|---|
| `realistic.wgsl` | real light, one lamp at a time | `respond` |
| `toon.wgsl` | two flat bands | `respond`, `bounce` |
| `unlit.wgsl` | the colour as it is | `lighting` |
| `hatching.wgsl` | pen strokes that cross where it is darker | `lighting` |
| `risograph.wgsl` | two inks in dots, on paper | `lighting` |
| `clay.wgsl` | soft light and a glowing outline | `respond`, `bounce` |

The first three say what `{ type: 'realistic' }`, `{ type: 'toon' }` and `{ type: 'unlit' }` do, to begin from. Use the types themselves when
nothing is to change: they know more (a soft box's shape, brushed metal, films, light under the skin, a toon `ramp`) and have nothing to compile first.

- `respond` is asked once a light and added up; `lighting` once for all of it, and walks the lights with `light_count()` and `light_here(i)`.
- Answers are linear light, `1` the white of the page. A colour in `Params` comes as it was written: `to_linear` it.
- For the colours of a print or a drawing as they were written, give the stage `tone: null`.
- `in.pixel` counts the picture's pixels, `fwidth` those it is drawn with, of which an export has more: `fwidth(in.pixel.x)` is how wide one of
  them is. Measure a pattern in the first, soften its edges by the second (`hatching.wgsl`).
- What a script can call and every hook there is: the docs' [Looks](https://motionscript.dev/docs/custom-node/graphics-3d/looks) page.
