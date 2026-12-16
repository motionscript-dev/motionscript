---
"@motionscript/sdk": minor
"@motionscript/cli": minor
---

Theme rules. `checkThemeRules({ theme, base, mode, nodes, frames })` in `@motionscript/sdk/theme` checks a document against its theme's `rules` (`maxPerFrame`, `onlyFonts`, `noRawColors`, `contrast`, `safeArea`, `textLength`) and answers warnings, each with a fix, plus notes on what it skipped. It is pure and host-neutral: a host passes nodes as written and, for the frame rules, what it drew at the frames it sampled. `paintsOf`, `paintColor`, `contrastRatio`, `colorDistance` and `describeRule` come with it. `motionscript check` reports a theme's rules as warnings, its frame rules over the frames it already measures for layout; a theme's own `noRawColors` and `safeArea` replace the generic hex and title-safe warnings.
