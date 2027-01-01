---
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

Exports keep fine detail that all moves, such as grass, rain and confetti. The default bitrate is four times what it was (0.8 bits per pixel per frame, 50 Mbps at 1080p30, at most 200 Mbps): on moving grass the encode went from VMAF 68 to 96 (NVENC). Encoders spend it only where the picture needs it, so calm graphics stay about as small as they were, and a busy 3D scene comes out two to four times larger. `quality: "standard"` is still half of it, and an explicit `bitrate` is as before.

An H.264 file at 1080p30 can now say level 5.0 where it said 4.0, which some old players refuse: a lower `bitrate` brings it down. `motionscript render --bitrate 12M` sets it, in place of `--quality`.
