---
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

Theme interchange. `@motionscript/sdk/theme` converts a theme to and from W3C DTCG tokens (`toDtcg` / `fromDtcg`, the theme's other fields carried in `$extensions["dev.motionscript"]`), Figma variables (`toFigmaVariables` / `fromFigmaVariables`, a multi-mode file read in its default mode) and a design-system `tokens.json` (`toDesignSystem` / `fromDesignSystem`), detects which one a file is (`detectThemeFormat`), and writes a printable HTML theme sheet (`themeSheet`) and a HyperFrames-style `frame.md` (`toFrameMd`). The CLI adds `themes import <file> [--from dtcg|figma|design-system]` and `themes export <id|path> --to dtcg|figma|design-system|sheet|frame`.
