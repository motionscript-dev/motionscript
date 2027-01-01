/**
 * What a render issue is about:
 *
 * - `missing`: a feature the backend does not draw (`feature` names it).
 * - `shader`: a user shader that does not compile.
 * - `params`: a shader's uniforms and its `struct Params` disagree (a value with no member, a member with no value).
 * - `data`: something the frame draws from could not be loaded, and is left out (a map tile the network did not give).
 * - `gpu`: a WebGPU validation or out-of-memory error.
 * - `device-lost`: the GPU device was lost; the backend is drawing on a new one.
 * - `crashed`: the backend itself failed and draws nothing more on this page.
 */
export type RenderIssueKind = "missing" | "shader" | "params" | "data" | "gpu" | "device-lost" | "crashed";

/** Something a frame drew without throwing but not as the document says. */
export interface RenderIssue {
    kind: RenderIssueKind;
    message: string;
    /** What is affected, as the backend names it (`blend:color-dodge`, `text:path`, `fill:shader`). */
    feature?: string;
    /** The node it was found on, when the backend knows. */
    nodeId?: string;
    /** Where in its WGSL a shader does not compile: the text it was given, and the line and column in it, from 1. */
    at?: { source: string; line: number; column: number };
    /**
     * What the picture is without because of it: a whole `object` that isn't in it, or a `detail` of one that is
     * (a bevel, a crease, triangles as fine as asked for). Unset where nothing is known to be missing.
     */
    lacks?: "object" | "detail";
}

/** One key per kind, feature and node: what an issue list is deduplicated by. */
export function renderIssueKey(issue: RenderIssue): string {
    return `${issue.kind}|${issue.feature ?? ""}|${issue.nodeId ?? ""}|${issue.feature ? "" : issue.message}`;
}

/**
 * The backend lost what it draws with while a render was under way, so the
 * frames already drawn cannot be trusted. Thrown by exports and stills on a
 * `device-lost` or `crashed` issue; `retryable` says whether the same render
 * can simply run again (the backend recovered on a new device).
 */
export class RenderBackendError extends Error {
    override readonly name = "RenderBackendError";
    readonly retryable: boolean;

    constructor(readonly issue: RenderIssue) {
        super(issue.message);
        this.retryable = issue.kind === "device-lost";
    }
}

/** Whether an issue means the frames drawn around it are not to be trusted. */
export function isFatalRenderIssue(issue: RenderIssue): boolean {
    return issue.kind === "device-lost" || issue.kind === "crashed";
}
