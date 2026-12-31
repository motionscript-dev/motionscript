---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
"@motionscript/react": minor
---

A player can look round a `Canvas3D`'s scene without moving its camera. `Player.setSceneView` takes the viewport's id and a view of its own (orbit, elevation, distance, target), draws the scene from there over the whole surface with the frame small in a corner, and answers `pickNode` and the 3D measurements for it; the view's floor grid is left out with `grid: false`. `Player.projectScene3D` places points of the scene in it, and `player.prepareSceneView()` compiles what it draws and a frame doesn't, so that the first look round is there at once. The view belongs to the session: it is never written to the document, and exports, stills and captures leave it out.
