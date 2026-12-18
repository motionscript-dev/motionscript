---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
---

**Breaking:** the theme belongs to the clip, not the process. `setTheme` is removed: each clip resolves colour names and text variants against its own `theme`, else its project's, so sessions, exports and stills with different themes can run interleaved in one process and each gets its own colours. Clip themes are honoured on every track of a project (before, only the project's theme was applied).

`withTheme(theme, run)` runs synchronous work with a theme in scope (it throws for a `run` that returns a promise), `themeScope(tokens)` prepares `ThemeTokens` once, `activeTheme()` reads the scope in force (`NO_THEME` outside any), and `parseColor` and `getTypographyPreset` take a scope as an optional last argument. `ClipInstance` takes the project theme as a fourth argument and exposes its `theme` and `run(body)`. `resolveEffectColors` parses an effect list's colours for a renderer that packs them after the frame is recorded.

Migration: stored documents need no change. A host that called `setTheme` puts the theme on the project or clip, or wraps synchronous work in `withTheme`.
