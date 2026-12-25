---
"@motionscript/cli": patch
---

A video's folder inside another project is a project of its own. The command climbed to any `package.json` above that names `@motionscript/server`, and failed with NOT_INSTALLED there. Now the nearest folder with a `video.json` or a `package.json` settles it, nothing above a repository's root counts, and a package is a code project only if it has a `src/project.ts` too. When that project lacks its engine, the message says which folder was taken and why. A `video.json` in a subfolder of a code project is therefore a document of its own now, without that project's node types: give it another name, such as `scenes/intro.json`, to keep them.
