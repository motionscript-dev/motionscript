---
"@motionscript/cli": patch
---

`check` warns where a track holds still for more than 2.5 s: no command running (each loop pass counted, an unlimited loop to the end of the clip) and no video playing. The last track's final 1.5 s is its end card and never counts. The warning names the span in seconds and frames, on `tracks[i]`.
