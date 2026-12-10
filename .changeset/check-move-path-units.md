---
"@motionscript/cli": patch
---

`check` warns when a `moveTo` path is written in the unit box a `path` node uses: a move walks its path in x/y pixels, so such a path barely moves the node.
