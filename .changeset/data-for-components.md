---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/browser": minor
"@motionscript/renderer": minor
"@motionscript/cli": minor
"@motionscript/geography": minor
"@motionscript/biology": minor
---

Components have one way to bring in data. A component names what it draws from in `data` (`Data.json`, `Data.csv`, `Data.text`, or an item of a `Data.collection`) and reads it as `ctx.data`; `Types.data({ region: "text", total: "number" })` is a setting a person fills with a file, values or an item. The engine has it ready before the frame is drawn: a preview says what is missing, and an export stops instead of leaving a blank.

An engine's `data` option says where a collection comes from in your app: `createBrowserEngine({ data: { "geography/regions": "https://my.site/geo/{id}.json" } })`, an address or a function, with `"*"` for every collection.

**Breaking.** `geoRegistry`, `geoUrlSource`, `geoLoaderSource`, `bioRegistry`, `bioUrlSource`, `bioLoaderSource` and `rcsbSource` are gone: use `data`. Maps and molecules need no setup now, as their files come from `files.motionscript.dev` unless an app answers for them. The CLI keeps what it downloads, and reads a project's own files from `public/data/<collection>/` (`public/data/biology/structures/spike.pdb`) in place of `public/geo` and `public/bio`.
