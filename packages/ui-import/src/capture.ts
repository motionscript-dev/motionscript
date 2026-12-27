/** Drives a loaded page through the steps, reading it after each one. */
import { convert, type PageState } from './convert.js';
import { installPageProbe, type PageElement } from './page.js';
import type { CdpSession, ImportOptions, ImportResult, Step, UiImage } from './types.js';

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
    Enter: { code: 'Enter', keyCode: 13, text: '\r' },
    Escape: { code: 'Escape', keyCode: 27 },
    Tab: { code: 'Tab', keyCode: 9 },
    ArrowUp: { code: 'ArrowUp', keyCode: 38 },
    ArrowDown: { code: 'ArrowDown', keyCode: 40 },
    ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
    ArrowRight: { code: 'ArrowRight', keyCode: 39 },
    ' ': { code: 'Space', keyCode: 32, text: ' ' },
};

export const defaultScale = (width: number, height: number): number => (Math.min(width, height) >= 1000 ? 2 : 1);

/** Runs `expression` in the page and returns its value. */
export async function evaluate<T>(cdp: CdpSession, expression: string): Promise<T> {
    const reply = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) {
        const { exception, text } = reply.exceptionDetails;
        throw new Error(String(exception?.description ?? exception?.value ?? text).split('\n')[0]);
    }
    return reply.result.value as T;
}

/** A few painted frames: long enough for a framework to commit, mount its portals and start its transitions. */
const SETTLE = `new Promise((done) => {
    let frames = 8;
    const next = () => (--frames ? requestAnimationFrame(next) : setTimeout(done, 30));
    requestAnimationFrame(next);
    setTimeout(done, 800);
})`;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Imports the page `cdp` is attached to. The caller loads the page; this sets its viewport, plays the steps and returns
 * the layers, their motion, and what else the document needs.
 */
export async function importUi(cdp: CdpSession, options: ImportOptions): Promise<ImportResult> {
    const { width, height, steps = [] } = options;
    const scale = options.scale ?? defaultScale(width, height);
    const fps = options.fps ?? 60;
    const prefix = options.idPrefix ?? 'ui-';
    const withCursor = options.cursor ?? steps.length > 0;
    const fallback = options.fallbackFont;
    const cssWidth = Math.round(width / scale);
    const cssHeight = Math.round(height / scale);
    const warnings: string[] = [];

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: cssWidth, height: cssHeight, deviceScaleFactor: scale, mobile: false });
    if (options.theme) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: options.theme }] });

    let installs = 0;
    const install = async () => {
        const present = await evaluate<boolean>(cdp, '!!window.__ui');
        if (!present) await evaluate(cdp, `(${installPageProbe.toString()})(${installs++ * 100_000})`);
    };
    await evaluate(cdp, `new Promise((done) => (document.readyState === 'complete' ? done() : addEventListener('load', () => done(), { once: true }), setTimeout(done, 15000)))`);
    await install();
    // shadcn and Tailwind switch themes on a class.
    if (options.theme) await evaluate(cdp, `document.documentElement.classList.toggle('dark', ${options.theme === 'dark'})`);
    if (fallback) {
        await evaluate(cdp, `Promise.all(${JSON.stringify(fallback.faces)}.map((f) => {
            const face = new FontFace(${JSON.stringify(fallback.family)}, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)), { weight: String(f.weight) });
            document.fonts.add(face);
            return face.load();
        })).then(() => true)`);
    }
    await evaluate(cdp, 'document.fonts.ready.then(() => true)');
    await sleep(250);
    if (fallback) await evaluate(cdp, `window.__ui.replaceSystemFonts(${JSON.stringify(fallback.family)})`);
    if (withCursor) await evaluate(cdp, `window.__ui.cursor(${cssWidth * 0.88}, ${cssHeight * 0.9})`);

    const states: PageState[] = [];
    const references: ImportResult['references'] = [];
    const selector = JSON.stringify(options.selector ?? null);
    let time = 0;
    let longest = 0;

    /** Reads the page as it now is, after letting its motion run out. */
    const read = async (scrolled = false, picture = true) => {
        await evaluate(cdp, SETTLE);
        await install();
        const animations = await evaluate<PageState['animations']>(cdp, 'window.__ui.animations()');
        longest = Math.max(0, ...animations.filter((a) => !a.infinite).map((a) => (a.delay + a.duration) / 1000));
        for (let i = 0; i < 2; i++) {
            await evaluate(cdp, 'window.__ui.finish()');
            await evaluate(cdp, SETTLE);
        }
        const snapshot = await evaluate<{ root: PageElement; background: string }>(cdp, `window.__ui.snapshot(${selector} ?? undefined)`);
        states.push({ at: Math.round(time * 100) / 100, ...snapshot, animations, scrolled });
        if (picture) {
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            // A tenth after the motion ends, well inside the pause that follows.
            references.push({ at: Math.round((time + longest + (states.length > 1 ? 0.1 : 0)) * 100) / 100, base64: shot.data });
        }
    };
    const pass = (seconds: number) => (time += Math.max(seconds, longest));

    await read();
    pass(options.lead ?? 0.6);

    const mouse = (type: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra });
    const locate = async (step: Step) => {
        if (!step.target) throw new Error(`A "${step.action}" step needs a target.`);
        const at = await evaluate<{ x: number; y: number } | null>(cdp, `window.__ui.locate(${JSON.stringify(step.target)})`);
        if (!at) throw new Error(`Nothing on the page matches "${step.target}" (step "${step.action}"). Use a CSS selector, or text= with what the control says.`);
        return at;
    };
    const point = async (at: { x: number; y: number }) => {
        if (withCursor) {
            await evaluate(cdp, `window.__ui.cursor(${at.x - 3}, ${at.y - 2})`);
            await read(false, false);
            pass(0.5);
        }
        await mouse('mouseMoved', at);
        await read(false, false);
        pass(0.2);
    };
    const click = async (at: { x: number; y: number }) => {
        await point(at);
        await mouse('mousePressed', at, { button: 'left', clickCount: 1 });
        await read(false, false);
        pass(0.14);
        await mouse('mouseReleased', at, { button: 'left', clickCount: 1 });
        await read();
    };
    const gap = options.gap ?? 0.6;

    for (const step of steps) {
        switch (step.action) {
            case 'click':
                await click(await locate(step));
                pass(gap);
                break;
            case 'hover':
                await point(await locate(step));
                pass(gap);
                break;
            case 'type':
                if (step.target) await click(await locate(step));
                pass(0.25);
                for (const [i, char] of [...(step.text ?? '')].entries()) {
                    await cdp.send('Input.insertText', { text: char });
                    await read(false, i === [...(step.text ?? '')].length - 1);
                    time += 0.07;
                }
                pass(gap);
                break;
            case 'press': {
                const name = step.text ?? 'Enter';
                const key = KEYS[name];
                if (!key) throw new Error(`"press" knows ${Object.keys(KEYS).join(', ')}; not "${name}".`);
                const event = { key: name, code: key.code, windowsVirtualKeyCode: key.keyCode };
                await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(key.text ? { text: key.text } : {}) });
                await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
                await read();
                pass(gap);
                break;
            }
            case 'scroll':
                await evaluate(cdp, `window.scrollBy({ top: ${Number(step.amount ?? cssHeight * 0.8)}, behavior: 'instant' })`);
                await read(true);
                pass(0.6 + gap);
                break;
            case 'wait':
                await sleep(Math.min(5, step.amount ?? 1) * 1000);
                await read();
                pass(step.amount ?? 1);
                break;
        }
    }
    const duration = Math.round((time + (options.hold ?? 1.5)) * fps) / fps;

    // Pictures are read out of the page, so sign-ins and relative paths work as the page sees them.
    const sources = new Set<string>();
    const gather = (el: PageElement) => {
        if (el.image) sources.add(el.image.src);
        for (const child of el.children) if (!('text' in child)) gather(child);
    };
    for (const state of states) gather(state.root);
    const images: UiImage[] = [];
    const names = new Map<string, string>();
    for (const src of sources) {
        const data = await evaluate<string | null>(cdp, `new Promise((done) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                const c = document.createElement('canvas');
                c.width = Math.min(4096, img.naturalWidth || 512);
                c.height = Math.min(4096, img.naturalHeight || 512);
                c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                try { done(c.toDataURL('image/png')); } catch { done(null); }
            };
            img.onerror = () => done(null);
            setTimeout(() => done(null), 8000);
            img.src = ${JSON.stringify(src)};
        })`);
        if (!data) {
            warnings.push(`A picture could not be read and is left out: ${src.slice(0, 120)}`);
            continue;
        }
        const name = `${prefix}image-${images.length + 1}.png`;
        images.push({ name, base64: data.slice(data.indexOf(',') + 1) });
        names.set(src, name);
    }

    const converted = convert(states, { width, height, scale, duration, prefix, fallbackFamily: fallback?.family ?? 'Inter', images: names });
    return { ...converted, duration, fps, images, references, warnings };
}
