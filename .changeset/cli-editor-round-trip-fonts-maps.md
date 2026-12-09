---
"@motionscript/cli": minor
---

`open` no longer imports a new copy every time. The first `open` records the project the document became in `.motionscript/editor.json` beside it, and later ones update that project in place (`--into <projectId>` names another, `--new` imports a copy; an editor that cannot update in place is reported). The new `pull` writes the project open in the editor back to the document, with its media in `public/`, keeping the replaced file in `.motionscript/`; a family it reports missing that `public/fonts/` already holds is not repeated.

Italic fonts work: a face is declared under the family, weight and slant the file itself declares, so `Lora-BoldItalic.ttf` no longer replaces `Lora-Bold.ttf`, and `PlayfairDisplay-Bold.ttf` declares "Playfair Display". The new `fonts` command lists the faces a render can use, and `fonts add "<Family>"` downloads a Google Fonts family, every weight and italic, into `public/fonts/`.

Map nodes draw: the geography kit's outlines are read from the data `@motionscript/geography` ships (or `public/geo/v1/`), where before no source was registered and every globe and border rendered blank.

`check` also warns about italic text with no italic face, a family named "X Italic", `path` data written in pixels instead of its unit box, and map nodes with no map data.

An image's size is read from its bytes when its extension names another format (a `.png` holding WebP, as an editor may store it), where before it was left undeclared.

`init`'s `.gitignore` also leaves out `.motionscript/`, where `open` and `pull` keep the editor link and backups.
