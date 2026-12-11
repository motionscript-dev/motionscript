---
"@motionscript/cli": minor
---

`doctor --json` is a summary: `{ version, ok, stills, video, node, gpu, ffmpeg, problems: [{ what, fix }], editors: [{ name, running, ready }] }`, each problem on one line of at most 300 characters. `--verbose` gives the full report as before: every probe's detail, the project and the editor files.
