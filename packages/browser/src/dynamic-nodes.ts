import type { DynamicNodeConfig } from "@motionscript/core";
import * as sdk from "@motionscript/core/sdk";
import { DYNAMIC_NODE_TRANSFORM, dynamicNodeConfig } from "@motionscript/runtime";
import * as esbuild from "esbuild-wasm";

/** `browser`'s working default for `Registry.addNodeFromSource`: esbuild's WASM build with the transform every platform uses (`@motionscript/runtime`), initialized on the first compile so an app that never registers a source-string node never pays for it. */

// Resolved lazily: `import.meta.url` is empty in a non-ESM output, and `new URL("…", "")` would throw on import before a caller could pass an explicit URL.
function defaultCompilerWasmUrl(): string {
    return new URL("esbuild-wasm/esbuild.wasm", import.meta.url).href;
}

let compilerPromise: Promise<(source: string) => Promise<string>> | undefined;

/** Loaded once, memoized process-wide. */
function defaultCompiler(wasmUrl?: string): Promise<(source: string) => Promise<string>> {
    return (compilerPromise ??= (async () => {
        await esbuild.initialize({ wasmURL: wasmUrl ?? defaultCompilerWasmUrl() });
        return async (source: string) => (await esbuild.transform(source, DYNAMIC_NODE_TRANSFORM)).code;
    })());
}

/** Resolves a full `DynamicNodeConfig`, filling unset fields with `browser`'s default. Synchronous: the WASM loads on `compile`'s first call, so attaching this to every engine is free until a source string is registered. */
export function resolveDynamicNodes(
    partial: Partial<DynamicNodeConfig> | undefined,
    compilerWasmUrl?: string,
): DynamicNodeConfig {
    return dynamicNodeConfig(partial, { sdk, compile: async (source) => (await defaultCompiler(compilerWasmUrl))(source) });
}
