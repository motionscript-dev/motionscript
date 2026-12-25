---
"@motionscript/geography": minor
"@motionscript/renderer": patch
"@motionscript/core": patch
---

`geoTileWorkers(() => new Worker(…))` has maps make their tiles in workers, of a module that calls `serveGeoTiles()` from `@motionscript/geography/worker`, so a page stays smooth while a map loads. The tiles still come from `geoTiles`.

3D scenes that change every frame cost less: a buffer marked `staticData` is sent once however the drawables around it come and go, a scene that sends geometry is not hashed, and data textures get their mipmaps faster.
