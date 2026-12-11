---
"@motionscript/cli": minor
---

`check --motion` renders the timeline at 160 px wide, ten samples a second, and warns where the picture holds for more than 2.5 s even though commands are running: a slow drift under the whole clip no longer hides a hold. A sample counts as still when a frame 0.7 to 1.3 s before it looks the same tile by tile, so a drift or a pulse reads as still and a 0.4 s entrance does not. The end card, stills and stretches the command check already reports are left out. It costs a few seconds (about 4.5 s for a 30 s clip on a fast GPU), so it is not on by default.
