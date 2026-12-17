---
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

Theme modes, assets and default styles. `checkTheme` checks a theme's `components` map (a component type to a saved style id), and `themeAssetFiles` / `themeAssetSrc` list the files a theme's assets name per mode. The CLI gains `graphite`, a built-in theme in a light and a dark mode over aliased base colours (`init --theme graphite --mode dark`); `themes --json` lists each theme's `modes`. `init --theme` copies a theme's file assets into `public/themes/<id>/` and lists them in `THEME.md` with their kind, role and usage, beside the theme's default component styles; `check` warns when one is missing.
