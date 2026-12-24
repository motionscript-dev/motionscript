import * as biology from '@motionscript/biology';
import * as biologyKit from '@motionscript/biology/kit';
import * as charts from '@motionscript/charts';
import * as chartsKit from '@motionscript/charts/kit';
import * as code from '@motionscript/code';
import * as codeKit from '@motionscript/code/kit';
import * as core from '@motionscript/core';
import * as coreComponent from '@motionscript/core/component';
import * as coreSdk from '@motionscript/core/sdk';
import * as geography from '@motionscript/geography';
import * as geographyKit from '@motionscript/geography/kit';
import * as math from '@motionscript/math';
import * as mathKit from '@motionscript/math/kit';
import * as mathTex from '@motionscript/math/tex';

/**
 * What a component in `components/` may import, each the very module this package loaded, so a component wrapping a
 * kit's chart builds the kit's own class (two copies of core would draw it as a bare placeholder). `/v2` is what a
 * component imports, `/v1` what one written for engine 1 does; the bare roots and `/kit` link too, as a host's library does. The sdk specifiers themselves are
 * the engine's own (`@motionscript/sdk`, `@motionscript/sdk/v1`, `@motionscript/sdk/v2`).
 */
export const NODE_MODULES: Readonly<Record<string, unknown>> = {
    '@motionscript/biology': biology,
    '@motionscript/biology/v1': biology,
    '@motionscript/biology/v2': biology,
    '@motionscript/biology/kit': biologyKit,
    '@motionscript/charts': charts,
    '@motionscript/charts/v1': charts,
    '@motionscript/charts/v2': charts,
    '@motionscript/charts/kit': chartsKit,
    '@motionscript/code': code,
    '@motionscript/code/v1': code,
    '@motionscript/code/v2': code,
    '@motionscript/code/kit': codeKit,
    '@motionscript/core': core,
    '@motionscript/core/component': coreComponent,
    '@motionscript/core/sdk': coreSdk,
    '@motionscript/geography': geography,
    '@motionscript/geography/v1': geography,
    '@motionscript/geography/v2': geography,
    '@motionscript/geography/kit': geographyKit,
    '@motionscript/math': math,
    '@motionscript/math/v1': math,
    '@motionscript/math/v2': math,
    '@motionscript/math/kit': mathKit,
    '@motionscript/math/tex': mathTex,
    '@motionscript/sdk/component': coreComponent,
    '@motionscript/sdk/v1/component': coreComponent,
    '@motionscript/sdk/v2/component': coreComponent,
};

/** The import paths a component should use: the versioned ones, which keep linking when the API moves on. */
export const STABLE_IMPORTS = ['@motionscript/sdk/v2', '@motionscript/sdk/v2/component', '@motionscript/biology/v2', '@motionscript/charts/v2', '@motionscript/code/v2', '@motionscript/geography/v2', '@motionscript/math/v2'] as const;
