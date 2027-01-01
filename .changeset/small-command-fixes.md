---
"@motionscript/cli": patch
"@motionscript/runtime": patch
---

- `motionscript check` no longer asks for `Types.fill` where a component gives a colour to a script's `uniforms`, a light, a sky or fog.
- `motionscript still --at 59f` is frame 59, as `filmstrip` writes it.
- `motionscript init --component "…" --3d --duration 4` fits its camera move into those four seconds.
- A component that imports from a `shared/` folder that isn't there is told where to put one.
