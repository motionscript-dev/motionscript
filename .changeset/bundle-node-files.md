---
"@motionscript/runtime": minor
"@motionscript/server": minor
---

`bundleNodeFiles(esbuild, files)` makes one script from a component's folder (`node.tsx` and the files it imports by relative path), for `registerNode`: relative imports are inlined and bare ones are left for the registry's `require`, so a component never carries a second copy of core. esbuild is the host's (native, or esbuild-wasm in a page). `@motionscript/server` re-exports it with `componentKeyOf`, `NODE_ENTRY` and `NODE_SOURCE_EXTENSIONS`. A bundle passes through a platform's compile untouched.
