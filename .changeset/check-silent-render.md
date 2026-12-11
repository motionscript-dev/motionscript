---
"@motionscript/cli": patch
---

`check` warns on a component whose `render` never draws (it returns a Graphics2D, or builds one and drops it), with the call that paints it. A render that hands its context to a helper, or a spec with `children`, is left alone.
