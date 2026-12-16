---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

The Theme format. `@motionscript/sdk/theme` defines a theme as one JSON file (`<id>.theme.json`): colours, fonts, text styles, roles, modes, aliases, motion, assets, rules and a Markdown guide, each entry with a usage note, with a JSON Schema at `@motionscript/sdk/theme/schema.json`. `compileTheme(theme, { mode, base })` turns one into the tokens a document renders with (merging the theme it `extends`, picking the mode, following `{alias}` colours, writing `typography.default` from `roles.text` and `series-1`… from `roles.series`) and throws a `ThemeError` naming every problem; `checkTheme` lists them without throwing; `slugId` makes an entry id from a name.

The engine's `Theme` type is renamed `ThemeTokens`, with no alias; document fields named `theme` are unchanged. Documents may carry `themeSource` (`{ id, revision, mode }`), the theme their `theme` was compiled from, which rendering never reads. `colorOps.literal` reads a colour string without theme names, answering `null` for anything else.

The CLI's styles are themes now: `themes [id]` replaces `styles`, `init --theme <id|auto|path>` (with `--mode`) replaces `--style` and also writes `themeSource` and a `THEME.md` for agents to read first, `still --theme a,b,c` replaces `still --style` (into `out/theme-frames/`), picks are recorded in `themes-recent.json`, and the error code is `UNKNOWN_THEME`. `check` warns on problems in the theme a document names and on a theme revision newer than the one compiled. The 22 built-in themes compile to the same colours and type the styles held, plus `series-1` to `series-3`.
