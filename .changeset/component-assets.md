---
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

A component can keep its own pictures, video, sound and models: files under `components/<slug>/assets/`, imported by relative path (`import logo from "./assets/logo.png"`). The import is a string naming the asset, for an image or video fill's `src`, a sound or a model; the CLI declares the files to the engine. New export: `NODE_ASSET_EXTENSIONS`, and `bundleNodeFiles` takes a media file's manifest key as its text.
