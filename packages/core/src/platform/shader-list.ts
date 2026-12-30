/**
 * What a session has been drawn with ({@link Session.shaderList}): its shaders, checked, and the pipelines made of them.
 * A host keeps it beside the document, on any day and in any store that takes a structured clone, and hands it to
 * {@link Engine.prepareShaders} before it opens that document again. Only the platform reads what is in it, and only the
 * build of the renderer named here: another one, as after an update, prepares nothing from it.
 */
export interface ShaderList {
    readonly build: string;
}

export interface PrepareShadersOptions {
    /** For a document that may never be opened: a few at a time, so one that is opened meanwhile hardly waits behind them. */
    idle?: boolean;
    /** Stops asking for more. What is being compiled is finished. */
    signal?: AbortSignal;
}
