/** Unpacks what a server or an archive compressed, with the platform's own `DecompressionStream` (browsers, Electron, Node 18+). */
async function through(bytes: Uint8Array, format: "gzip" | "deflate"): Promise<Uint8Array> {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream(format))
    return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
    return through(bytes, "deflate")
}

/** `bytes` unzipped when they start as gzip does, else as they are: a server may have unpacked them already. */
export function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
    return bytes[0] === 0x1f && bytes[1] === 0x8b ? through(bytes, "gzip") : Promise.resolve(bytes)
}
