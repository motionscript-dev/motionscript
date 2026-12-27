---
"@motionscript/react": patch
---

`MotionStage` rebuilds its surface before a parent's layout effect can repaint, so a stage that grows while its view changes is no longer stretched from its old size.
