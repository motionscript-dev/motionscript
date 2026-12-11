---
"@motionscript/cli": minor
---

A style library: 22 styles, each a document `theme` (eight colour tokens and six type presets every style shares) with its fonts, a way of moving (entrance, stagger, eases, overshoot) and what to avoid. `motionscript styles [--tag]` lists them; `init --style <id|auto>` starts a project in one, fetching its fonts (bundled faces stand in offline) and recording the pick, so `auto` takes the least recently used; `still --style a,b,c` renders the same frame under each into `out/style-frames/`.
