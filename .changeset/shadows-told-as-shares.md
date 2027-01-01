---
"@motionscript/renderer": patch
"@motionscript/renderer-native": patch
---

A script is told a soft box's shadow as a share from 0 to 1 in every sample of a still or an export: `l.shadow`, `light_here(i).shadow`, `main_light(in).shadow` and the `in.lit` of a light's own `fn shadow`. It went over 1, and far over where a face turns away from the soft box, which drew white specks and a white line along the edge of the light. What no script draws looks as it did.
