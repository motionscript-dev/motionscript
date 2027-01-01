---
"@motionscript/core": major
"@motionscript/sdk": major
"@motionscript/cli": minor
"@motionscript/math": minor
"@motionscript/code": minor
---

**Breaking:** a component has one set of imports: `@motionscript/sdk/v1`, `@motionscript/sdk/v1/component` and each kit's `/v1`. `motionscript` and `motion-script` no longer resolve, and what 3D had in 1.12 and has no more (`Geo.box(…)`, `Mat.standard(…)`) is gone from `/v1` too. A node that a `Types.nodeRef()` entry reads has no `frame`: ask it `toHere(point)`, a point of that node as one of yours, or `fromHere(point)`, the way back.

Migration: a stored document needs nothing, as it holds no component code. A component that imports `motionscript` or `motion-script` imports `@motionscript/sdk/v1`. `node.frame.x` and `node.frame.y` are `node.toHere({ x: 0, y: 0 })`, and any other point of that node goes in the same way, with no turning by hand.

- `toHere` and `fromHere` work in 3D as in 2D. They count position, turn and scale and those of every group around either node, on the very frame that is drawn, and answer `null` where there is no such place, such as in another 3D canvas.
- `createContext(value, "bank/money")` is the same context wherever that name is made, so an edited copy of a kit's part still finds the axes, theme or stage of an untouched one. Start the name with your kit's or your component's.
