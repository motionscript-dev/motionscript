---
"@motionscript/core": minor
"@motionscript/react": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
---

A player can look round a `Canvas3D`'s scene without moving its camera. `Player.setSceneView` takes the viewport's id and a view of its own (orbit, elevation, distance, target), draws the scene from there over the whole surface with the frame small in a corner, and answers `pickNode` and the 3D measurements for it; the view's floor grid is left out with `grid: false`; `Player.projectScene3D` places points of the scene in it. The view belongs to the session: it is never written to the document, and exports, stills and captures leave it out.

`Canvas3D`'s `orbitTo` also takes `target` and `frustumHeight`, so one move can turn the camera, move it and change where it looks.
