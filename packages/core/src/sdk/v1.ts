function gone(name: string, instead: string): () => never {
    return () => { throw new TypeError(`"${name}" is no longer in the engine: ${instead}`); };
}

/**
 * The names `/v1` promised that engine 2's 3D no longer has: a component that calls one is told what to write now. The
 * rest of `/v1` is today's API, where a 3D name that stayed says the same of what it no longer takes.
 */
export const V1_REMOVED = {
    evaluateRoundedBox: gone("evaluateRoundedBox", "the renderer makes the shape itself, `Solid.box({ cornerRadius: 0.1 })` from \"@motionscript/sdk/v2\"."),
    segmentsOf: gone("segmentsOf", "a shape reads its own `segments`; pass them to `Solid`, from \"@motionscript/sdk/v2\"."),
} as const;
