# @motionscript/ui-import

Web UI as editable layers and motion. A browser lays the page out, so nothing here interprets CSS: the importer reads
what was computed, plays the steps you give it, and records the transitions and keyframe animations the page itself
starts. What comes back is ordinary document content: `rect`, `text` and `path` nodes, and `moveTo`, `fadeTo`,
`fillTo`, `scaleTo`… commands with the page's own durations and easings.

Command line: `motionscript import <url | page.html | Component.tsx>` (`@motionscript/cli`).

## API

```ts
import { importUi } from '@motionscript/ui-import';
import { launchChrome, serve } from '@motionscript/ui-import/chrome';
import { bundlePage } from '@motionscript/ui-import/bundle';

const page = await bundlePage({ file: 'src/components/login-form.tsx' });
const server = await serve(page.roots, { '/ui.html': page.html });
const chrome = await launchChrome();
await chrome.load(`${server.origin}/ui.html`);
const { nodes, commands, duration, fonts, images, references } = await importUi(chrome.cdp, {
    width: 1920,
    height: 1080,
    steps: [{ action: 'click', target: 'text=Sign in' }],
});
await chrome.close();
await server.close();
```

`importUi` needs only `send(method, params)` of the Chrome DevTools Protocol, so an Electron window's `debugger` works
as well as the bundled headless launcher. Pass `fallbackFont` (a family and its files): system fonts have no file the
engine can draw with, so the page is laid out in the fallback instead.

| Entry | Holds |
| --- | --- |
| `.` | `importUi`, the converter and types. No Node APIs beyond what the caller passes in. |
| `./chrome` | Launch the installed Chrome/Edge/Chromium, and serve a folder to it over loopback. |
| `./styles` | shadcn's stock theme and class scanning, for a host that renders components itself. |
| `./bundle` | A `.tsx` file or pasted code as a page, with the project's React and Tailwind (v4; v3 through `@config`). |

## What carries over

Boxes, borders (per side), radii, box shadows and rings, outlines, linear/radial/conic gradients, pictures, SVG icons
and charts, text as it wrapped (truncation included), inputs and their placeholders, `::before`/`::after` boxes,
rotation, opacity, backdrop blur, clipping, z-order. CSS transitions, `@keyframes` (enter/exit, accordion, spin,
pulse) and steps that add, remove or move elements.

## What does not

Video playback, canvas animation (one picture is taken), 3D transforms, masks, `clip-path`, blend modes, drop-shadow
filters, inset gradients on borders, and motion driven by JavaScript frame by frame (spring libraries): those land as
a change between states without their curve. `ImportResult.references` holds the browser's own pictures to compare
renders against.
