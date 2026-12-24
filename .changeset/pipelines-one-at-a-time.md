---
"@motionscript/renderer": patch
---

Two renderers on one device no longer compile their 3D pipelines at once. They share the list of missing ones, so the second could take it from under the first, which then drew with the wrong pipeline or stopped with "parameter 1 is not of type 'GPURenderPipeline'".
