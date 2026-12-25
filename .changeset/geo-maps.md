---
"@motionscript/geography": minor
---

`GeoMap` draws a map of anywhere from tiles you host, with one camera from a street to the whole Earth. Straight down it is a street map; tilted, a city with its terrain and every building at its height, under a sky that runs off into the haze; zoomed out, the globe. `flyTo` goes from one to another in one move. `hour` is the time of day, with shadows, dusk and lit windows at night, `haze` how far you see, and `lighting: 0` leaves a drawn map in the paints as picked. It writes the names of places and streets, runs a `route`, highlights buildings and takes every colour as a paint; its children are placed by longitude and latitude.

`geoTiles.use({ map, buildings, terrain })` says where the tiles are: a PMTiles archive on any static host that answers byte ranges (Cloudflare R2, for one), a `{z}/{x}/{y}` template or a TileJSON. `scripts/maps.mjs`, in the package, cuts an area out of the public OpenStreetMap and elevation sets into archives to upload.
