# Credits

The outlines in `data/` are derived from [Natural Earth](https://www.naturalearthdata.com/)
v5.1.2 — `ne_10m_admin_0_countries_lakes`, `ne_10m_admin_0_countries_iso` and
`ne_10m_admin_1_states_provinces_lakes` — which is in the public domain.

`scripts/generate.mjs` merges, re-keys and simplifies them; `sources.lock.json`
pins the exact files it reads.

`GeoMap` and `GeoMap3d` ship no data: they draw the tiles a host names. The sets
`scripts/maps.mjs` cuts an area from ask for credit wherever a map is shown:
streets and buildings are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
(ODbL), in tiles by [Protomaps](https://protomaps.com); elevation is
[Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), with
[credits of its own](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
