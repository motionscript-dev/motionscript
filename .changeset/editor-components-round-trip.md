---
"@motionscript/cli": minor
---

Components travel between a document project and an editor. An editor's status may list `features`; `open` refuses a project with `components/` (`NOT_SUPPORTED`, nothing imported) unless its editor lists `"components"`. `pull` reports the component folders the editor wrote under `components/`: one line each, and `components: [{ slug, key }]` under `--json`.
