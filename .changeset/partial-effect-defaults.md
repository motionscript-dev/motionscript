---
"@motionscript/core": patch
"@motionscript/renderer": patch
---

An effect written by hand with only some of its fields, such as `{ "type": "glow" }` or `{ "type": "grain", "amount": 0.1 }`, takes the defaults of the rest as `Effects.glow()` does. It passed `check` and then failed every frame with "Cannot read properties of undefined (reading 'length')".
