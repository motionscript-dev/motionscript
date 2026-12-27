---
"@motionscript/geography": major
---

**Breaking:** the kit is three components: `geoMap`, `geoGlobe` and `geoRegion`. `geoBorder` (`GeoBorder`) is now `geoRegion` (`GeoRegion`), with the same props and commands, since it draws countries, states and any group of them. `geoGlobe3d` (`GeoGlobe3d`) is removed: `geoGlobe` is the drawn globe, and `geoMap` zoomed out is the Earth in 3D.

Migration: the engine rewrites nothing on open. In stored rows, change a node's type from `geoBorder` to `geoRegion`; its props and commands stay as they are. A `geoGlobe3d` has no counterpart inside a 3D scene: replace it with a `geoGlobe` on a 2D canvas, whose `fill`, `land`, `coast`, `borders`, `graticule`, `longitude`, `latitude`, `highlight`, `shading` and `farSide` read the same.
