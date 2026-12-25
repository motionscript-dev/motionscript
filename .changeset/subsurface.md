---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A material takes `subsurface: { amount, color, radius }`: light that gets into skin, wax, marble, milk, jade or a leaf and comes out elsewhere. The edge of the shade goes soft, red in skin, thin parts glow with a light behind them, and a flame inside a candle shines out of it. `radius` is in metres, 0.02 by default, and one larger than the mesh is reported. A mesh with `faces: 'both'` that isn't closed is a sheet, lit from either side, as is `Geo.grass`, and scattered leaves and petals too.
