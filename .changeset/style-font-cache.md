---
"@motionscript/cli": patch
---

`still --style` sets each style frame in the style's own families instead of the bundled fallbacks: they are fetched once into a font cache outside the project (`$MOTIONSCRIPT_HOME/fonts/`) and served from there, never written to `public/`. `init --style` copies its fonts from the same cache. A fallback stands in only for a family that cannot be fetched, or with `--no-install` for one not cached.
