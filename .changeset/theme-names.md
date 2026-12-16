---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/charts": minor
"@motionscript/code": minor
"@motionscript/geography": minor
"@motionscript/math": minor
---

Conventional theme names, and kit defaults that follow them. A colour string may name a theme token with a literal fallback, `var(--surface, #15130e)`: the theme's `surface`, else the fallback. The SDK (its barrel and `@motionscript/sdk/theme`) exports the names kits use, `THEME_COLOR_NAMES` (`background`, `surface`, `ink`, `muted`, `primary`, `secondary`, `accent`, `rule`), `seriesColor(n)` (`series-1`…) and `THEME_TEXT_NAMES` (`title`, `heading`, `body`, `label`, `figure`), and `themeColor(name, fallback)`, which writes the `var()` form. A `Types.typography` default now resolves its colours when it is written, against that node's theme, not once at declaration.

The kits' defaults name these tokens with their old literal as the fallback, so an unthemed document renders as before and a themed one follows its theme with no per-component setup. Charts: series fills from `series-1`…`series-5`, the plot from `surface`, grid lines, rings, spokes and tracks from `rule`, axis and label text from `muted`, values, legend and centre text from `ink`; axis, legend and caption text is set in the theme's `label` style and figures in `figure`. Presets stay literal.
