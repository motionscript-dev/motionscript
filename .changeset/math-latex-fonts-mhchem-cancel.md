---
"@motionscript/math": patch
---

LaTeX draws three things it dropped. Accented Latin and Cyrillic text (`\text{héllo}`, `\text{Привет}`, in upright, bold and italic) typesets (it threw "MathJax retry"): its font files load on demand, and each formula declares a loader, `loadLatex(latex)` under `latexLoaderKey(latex)`, that a host waits for before layout. Until then the formula throws `LatexFontsLoading` (a `LatexNotLoaded`) rather than drawing without the letter. mhchem reaction arrows (`\ce{2H2 + O2 -> 2H2O}`) draw, from mhchem's font extension, now a dependency. `\cancel`, `\bcancel` and `\xcancel` draw their strikes, `\boxed` draws a frame rather than a filled box over its content, and `\cancelto` tilts its arrow. A character only a font file the package leaves out has (`\checkmark`, Greek or Hebrew text) is now a `LatexError` naming it, not the retry error.
