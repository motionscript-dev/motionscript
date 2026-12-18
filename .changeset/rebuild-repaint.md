---
"@motionscript/core": patch
---

A project handed back to a running player rebuilds the clips whose node class was registered or replaced since they were built, even when the document is the same. Before, a component recompiled with `registerNode(source, { replace: true })` kept drawing its old code until something else in the document changed.
