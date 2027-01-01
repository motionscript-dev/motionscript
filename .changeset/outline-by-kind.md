---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/docs": minor
---

`Post.outline` draws lines by kind: `edge` where an object ends, `crease` where one folds, each with a `weight` and a `color` of its own. `only` names the nodes it is for, by `key` or `id`.

Migration: an outline's `thickness` is `weight` now, in `Post.outline`, in a document's `post` and in `postTo`. `Post.outline({ thickness: 3 })` becomes `Post.outline({ weight: 3 })`. The `thickness` of `ssr` stays.
