import type { DynamicNodeConfig } from "@motionscript/core";
import { BUNDLED_MARK } from "./node-bundle";

/** How a node given as TypeScript source is compiled: a component is written with calls, so there is no JSX, and it runs as CommonJS against the injected `sdk`. Every platform passes these to its own esbuild (WASM in the browser, native on a server), so the two compile alike. */
export const DYNAMIC_NODE_TRANSFORM = { loader: "ts", format: "cjs", target: "es2020" } as const;

/** A full `DynamicNodeConfig` from `partial` and the platform's defaults: its `@motionscript/core/sdk` module and its compiler. The platform imports the sdk itself, so a module that only mixes audio never loads it. */
export function dynamicNodeConfig(
    partial: Partial<DynamicNodeConfig> | undefined,
    defaults: Pick<DynamicNodeConfig, "sdk" | "compile">,
): DynamicNodeConfig {
    return {
        sdk: partial?.sdk ?? defaults.sdk,
        modules: partial?.modules,
        compile: passBundles(partial?.compile ?? defaults.compile),
    };
}

/** A component already bundled (`bundleNodeFiles`) is the script itself: compiling it again would only cost time. */
function passBundles(compile: DynamicNodeConfig["compile"]): DynamicNodeConfig["compile"] {
    return (source) => (source.startsWith(BUNDLED_MARK) ? Promise.resolve(source) : compile(source));
}
