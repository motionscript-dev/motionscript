---
"@motionscript/core": minor
---

The stage (`canvas2d`) takes a `stroke` and a `strokeTo` command: a border drawn over the children and the overlay, outside the camera so it stays on the frame, and always inside the frame whatever its `align` (half of a centred stroke would fall off the picture). A profiled or brushed stroke stays centred on the edge. It takes no room from the layout.
