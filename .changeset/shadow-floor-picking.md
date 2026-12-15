---
"@motionscript/core": patch
---

A mesh drawn only with a `shadow` material no longer counts toward its 3D node's pick box or the bounds `projectNode3D` reports. A shadow-catching floor is usually far wider than what stands on it, so a node that grounded itself with one claimed the whole frame: a click on empty background selected it, its selection outline wrapped the floor, and `check` warned that the invisible floor ran far past the frame.
