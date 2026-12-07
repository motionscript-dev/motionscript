---
"@motionscript/browser": patch
---

The playhead no longer jumps back and forth between the first frames when you press play before the audio device has started. A new `AudioContext` (a session's first play, or a resume that has not landed yet) reads the same time until its device runs. The ticker used to run on display time meanwhile and snap back to that time every 50 ms. It now holds where play started until the audio clock moves. An audio clock that stalls mid-run is waited for, never stepped back to.
