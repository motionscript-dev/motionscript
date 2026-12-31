---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

Draws a mesh of many triangles, or one repeated many times, only as fine as its pixels show. A thousand statues of 200,000 triangles take 2.5 ms a frame instead of 24 on a desktop graphics card, or 7.5 instead of 72 with shadows and indirect light, and flicker less far off.

It comes on by itself for meshes of 20,000 triangles or more that add up to 2 million or more in a scene. A preview draws such a mesh whole until its levels are made in the background; stills and exports of model files, solids and large crowds wait for them. How such a mesh looks changes by less than what drawing it whole is off already.
