---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

`motionscript wrap` lays photos on a finished model. From the cameras `motionscript camera` solved and the photos, every spot takes its colour from the photos that see it, with nothing of the model or of a photo's `hidden` in front, blended softly and evened out where one is brighter or bluer. What no photo shows is made up from what is around it, and the answer says how much of the surface that is and shows it in pink. The light the photos were taken in is taken out as far as the form explains it. `--only` and `--skip` choose the parts, `--light`, `--relief` and `--size` the rest; what lets light through or mirrors is left out by itself.

The result is two pictures in `public/wraps/` and the lines that show them with the new `Mat.wrapped`, which needs no UVs and draws alike on a page and a server. A part keeps its own roughness, `maps`, `relief` and `emission` under the photos. A `.glb` with UVs of its own gets a copy with the photos as its colour, its normal picture kept.

In code: `stageBrightness3D` of `@motionscript/runtime`, `wrapStage3D` of `@motionscript/runtime` and `@motionscript/browser`, `colourGlb` of `@motionscript/runtime`, and `encodeJpeg` of `@motionscript/server`. A stage's `render` takes `materials` to draw parts in others than their own, and its `geometry` and `model` give the meshes.
