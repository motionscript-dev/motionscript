---
"@motionscript/core": patch
---

Text on a path is measured by the glyphs it draws and centred on its node, padded by the font size. Before, its box was that of the path alone, and the text sat where the path's own coordinates put it, so a path not centred on the origin now draws shifted by the offset of its centre.
