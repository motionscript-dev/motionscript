---
"@motionscript/core": minor
---

**Breaking:** in a freeform parent, a node with a `transformOrigin` set is placed by that point: `x`/`y` say where the origin sits, so it holds still while the box resizes (a hugging text as its text changes, a `layoutTo`), as an anchor point does in a design tool. Measured from the parent's alignment point, which for a centred parent is its centre. A node with no `transformOrigin` and a child of a run or grid are placed as before. A step that points the origin elsewhere (`moveTo`, `rotateTo` or `scaleTo` with `pivot`, or a named alignment target) restates `x`/`y` so the node does not jump. A saved document whose nodes set `transformOrigin` draws them shifted by the origin's offset from the centre; it ships in a minor because the engine has not launched and has no outside users yet.
