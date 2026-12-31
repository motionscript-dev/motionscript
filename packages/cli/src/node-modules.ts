import * as code from '@motionscript/code';
import * as codeKit from '@motionscript/code/kit';
import * as core from '@motionscript/core';
import * as coreComponent from '@motionscript/core/component';
import * as coreSdk from '@motionscript/core/sdk';
import * as math from '@motionscript/math';
import * as mathKit from '@motionscript/math/kit';
import * as mathTex from '@motionscript/math/tex';

/**
 * What a component in `components/` may import, each the very module this package loaded, so a component wrapping a
 * formula builds the class the engine knows (two copies of core would draw it as a bare placeholder). `/v1` is what a
 * component imports; the bare roots and `/kit` link too, as a host's library does. The sdk specifiers themselves are the
 * engine's own (`@motionscript/sdk`, `@motionscript/sdk/v1`).
 */
export const NODE_MODULES: Readonly<Record<string, unknown>> = {
    '@motionscript/code': code,
    '@motionscript/code/v1': code,
    '@motionscript/code/kit': codeKit,
    '@motionscript/core': core,
    '@motionscript/core/component': coreComponent,
    '@motionscript/core/sdk': coreSdk,
    '@motionscript/math': math,
    '@motionscript/math/v1': math,
    '@motionscript/math/kit': mathKit,
    '@motionscript/math/tex': mathTex,
    '@motionscript/sdk/component': coreComponent,
    '@motionscript/sdk/v1/component': coreComponent,
};

/** The import paths a component should use: the versioned ones, which keep linking when the API moves on. */
export const STABLE_IMPORTS = ['@motionscript/sdk/v1', '@motionscript/sdk/v1/component', '@motionscript/code/v1', '@motionscript/math/v1'] as const;
