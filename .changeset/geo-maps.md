---
"@motionscript/geography": minor
---

`GeoMap` and `GeoMap3d` draw a map of anywhere from tiles you host. `geoMap` is a 2D map with streets, water, parks, borders, shaded relief and buildings that stand up as it tilts, and a `flyTo` that goes from one place to another in one move; its children are placed by longitude and latitude. `geoMap3d` is a model of a place in a 3D scene: its terrain, streets, trees and every building at its height. Both run a `route` through places, highlight buildings and take every colour as a paint.

`geoTiles.use({ map, buildings, terrain })` says where the tiles are: a PMTiles archive on any static host that answers byte ranges (Cloudflare R2, for one), a `{z}/{x}/{y}` template or a TileJSON. `scripts/maps.mjs`, in the package, cuts an area out of the public OpenStreetMap and elevation sets into archives to upload.
