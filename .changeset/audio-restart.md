---
"@motionscript/core": patch
---

Sound plays again after a restart or a seek while playing. The tick that ends a run, or one a pause overtakes while it loads, synced the sound after the pause had stopped it, which left a sound marked as playing but never heard; the next play started only what was not playing, so a bed stayed silent until another pause. `seekWhilePlaying`, which a player looping on its last frame calls, moved the clock and left every sound playing from where it was. A tick now syncs sound only while the clock plays, and `seekWhilePlaying` stops every sound and starts what lies under the new position.
