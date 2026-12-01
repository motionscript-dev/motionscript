---
"@motionscript/server": patch
---

A sound file or a video's own sound is heard in the mix when its MP4 index follows its media, as phones and most editors write it: sources are decoded from a file rather than piped into ffmpeg, which decoded nothing from such a file past a megabyte or so (a sound track failed the render with `no audio in the source`).
