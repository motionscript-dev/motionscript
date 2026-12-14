import { mathjax } from '@mathjax/src/js/mathjax.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { browserAdaptor } from '@mathjax/src/js/adaptors/browserAdaptor.js';
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import { handleRetriesFor, retryAfter } from '@mathjax/src/js/util/Retries.js';

import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js';
import '@mathjax/src/js/input/tex/cancel/CancelConfiguration.js';
import '@mathjax/src/js/input/tex/color/ColorConfiguration.js';
import '@mathjax/src/js/input/tex/mhchem/MhchemConfiguration.js';
import '@mathjax/src/js/input/tex/physics/PhysicsConfiguration.js';
import '@mathjax/src/js/input/tex/bbox/BboxConfiguration.js';
import '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js';
import type { DynamicFileList } from '@mathjax/src/js/output/common/FontData.js';
import { MathJaxNewcmFont } from '@mathjax/mathjax-newcm-font/js/svg.js';
import { MathJaxMhchemFontExtension } from '@mathjax/mathjax-mhchem-font-extension/js/svg.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/calligraphic.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/double-struck.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/fraktur.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/monospace.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/sans-serif.js';
import '@mathjax/mathjax-newcm-font/js/svg/dynamic/script.js';

// `browserAdaptor()` reads `window` at construction, so it cannot run in Node; `liteAdaptor` is DOM-free.
// Elements are only touched through the adaptor's accessors, so their type is opaque.
export const adaptor: any = typeof window === 'undefined' && typeof document === 'undefined'
    ? liteAdaptor()
    : browserAdaptor();
RegisterHTMLHandler(adaptor);

const texJax = new TeX({
    packages: [
        'base', 'ams', 'boldsymbol', 'newcommand',
        'cancel', 'color', 'mhchem', 'physics',
        'bbox', 'mathtools',
    ],
});

// The font files behind the `mathcal`/`mathbb`/... alphabets. MathJax would fetch them asynchronously,
// which a synchronous typesetter cannot wait for, so they are bundled and set up before anything is typeset.
const BUNDLED_FONT_FILES = ['calligraphic', 'double-struck', 'fraktur', 'monospace', 'sans-serif', 'script'];

// Accented Latin and Cyrillic text. Each file is hundreds of kB, so it loads only when a formula needs it:
// MathJax asks through `asyncLoad`, and a formula's loader waits for that (`prepare`).
const LAZY_FONT_FILES: Record<string, () => Promise<unknown>> = {
    'latin': () => import('@mathjax/mathjax-newcm-font/js/svg/dynamic/latin.js'),
    'latin-b': () => import('@mathjax/mathjax-newcm-font/js/svg/dynamic/latin-b.js'),
    'latin-i': () => import('@mathjax/mathjax-newcm-font/js/svg/dynamic/latin-i.js'),
    'latin-bi': () => import('@mathjax/mathjax-newcm-font/js/svg/dynamic/latin-bi.js'),
    'cyrillic': () => import('@mathjax/mathjax-newcm-font/js/svg/dynamic/cyrillic.js'),
};

/** Font files on their way, each settling once it is set up. */
const loading = new Set<Promise<unknown>>();

mathjax.asyncLoad = (name: string) => {
    const file = name.slice(name.lastIndexOf('/') + 1).replace(/\.js$/, '');
    const load = LAZY_FONT_FILES[file];
    if (!load) return Promise.reject(new Error(`MathJax font file "${file}" is not bundled`));
    // Set up here as well as by MathJax, which does it a tick later: `convert` must not find the file loaded but bare.
    const promise: Promise<unknown> = load()
        .then(() => fontFiles[file].setup(svgJax.font))
        .finally(() => loading.delete(promise));
    loading.add(promise);
    return promise;
};

// mhchem's arrows are drawn from a font extension; without it `\ce{A -> B}` loses its arrow. Added before the
// output jax is built, which copies the font's variants.
MathJaxNewcmFont.addExtension(MathJaxMhchemFontExtension);

const svgJax = new SVG({ fontCache: 'local', fontData: MathJaxNewcmFont });
const fontFiles = (MathJaxNewcmFont as unknown as { dynamicFiles: DynamicFileList }).dynamicFiles;
for (const file of BUNDLED_FONT_FILES) fontFiles[file].setup(svgJax.font);

/** A character only a font file left out of the build has. */
export class UnbundledGlyph extends Error {
    constructor(readonly char: string, readonly file: string) {
        super(`"${char}" is only in the font file "${file}", which is not bundled`);
        this.name = 'UnbundledGlyph';
    }
}

// MathJax would ask to retry while such a file loads, which it never does, and its variants inherit the entry
// it clears before retrying, so a synchronous typesetter would retry forever: fail at the lookup instead.
const font = svgJax.font as unknown as {
    variant: Record<string, { chars: Record<number, unknown> }>;
    delimiters: Record<number, unknown>;
    getChar(name: string, n: number): unknown;
    getDelimiter(n: number): unknown;
};
const unbundled = (entry: unknown): entry is { file: string } =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) && 'file' in entry
    && !BUNDLED_FONT_FILES.includes(String(entry.file)) && !(String(entry.file) in LAZY_FONT_FILES);
const getChar = font.getChar.bind(font);
font.getChar = (name, n) => {
    const entry = font.variant[name]?.chars[n];
    if (unbundled(entry)) throw new UnbundledGlyph(String.fromCodePoint(n), entry.file);
    return getChar(name, n);
};
const getDelimiter = font.getDelimiter.bind(font);
font.getDelimiter = (n) => {
    const entry = font.delimiters[n];
    if (unbundled(entry) && !('dir' in entry)) throw new UnbundledGlyph(String.fromCodePoint(n), entry.file);
    return getDelimiter(n);
};

const mjDoc = mathjax.document('', { InputJax: texJax, OutputJax: svgJax });

/**
 * Typeset `text` as display math and hand back MathJax's container, read through {@link adaptor}.
 * Throws MathJax's retry error, its `retry` the load to wait on, while a font file it needs is on its way.
 */
export function convert(text: string): unknown {
    // Asked for a glyph whose file is still loading, MathJax leaves it out rather than ask again: wait for them all.
    if (loading.size > 0) retryAfter(Promise.all(loading));
    return mjDoc.convert(text, {
        display: true,
        em: 16,
        ex: 8,
        containerWidth: 80 * 16,
    });
}

/** Runs `typeset` until it no longer waits on a font file, again each time MathJax asks to retry. */
export function prepare<T>(typeset: () => T): Promise<T> {
    return handleRetriesFor(typeset);
}
