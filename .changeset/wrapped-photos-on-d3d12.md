---
"@motionscript/core": patch
---

`Mat.wrapped` draws on Direct3D 12 again: the Windows shader compiler refused a line of it, and what wore it was left out.
