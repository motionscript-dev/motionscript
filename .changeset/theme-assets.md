---
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

Theme assets and default styles. A theme has one set of colours: a video mixes light and dark grounds scene by scene, so there are no theme modes. `checkTheme` checks a theme's `components` map (a component type to a saved style id), and `themeAssetFiles` lists the files a theme's assets name. The CLI gains `graphite`, a built-in theme over aliased base colours. `init --theme` copies a theme's file assets into `public/themes/<id>/` and lists them in `THEME.md` with their kind, role and usage, beside the theme's default component styles; `check` warns when one is missing.
