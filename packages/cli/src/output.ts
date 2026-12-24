/** A failure the person (or agent) can act on: `fix` says what to run or change. */
export class CliError extends Error {
    override readonly name = 'CliError';

    constructor(
        message: string,
        readonly fix?: string,
        readonly code: string = 'FAILED',
        readonly exitCode = 1,
        /** More fields for the `--json` error, beside `code`, `message` and `fix`. */
        readonly details?: Record<string, unknown>,
    ) {
        super(message);
    }
}

/** What a command answers: `json` under `--json`, `text` otherwise. */
export interface Outcome {
    json: unknown;
    text: string;
    exitCode?: number;
}

export interface Io {
    out(text: string): void;
    /** Progress and warnings: never part of `--json` output. */
    err(text: string): void;
}

export const processIo: Io = {
    out: (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
    err: (text) => process.stderr.write(text.endsWith('\n') ? text : `${text}\n`),
};

export function errorJson(error: unknown): { error: { code: string; message: string; fix?: string; [field: string]: unknown } } {
    if (error instanceof CliError) return { error: { code: error.code, message: error.message, ...(error.fix && { fix: error.fix }), ...error.details } };
    const coded = error as { code?: unknown; message?: unknown; fix?: unknown };
    return { error: { code: typeof coded?.code === 'string' ? coded.code : 'FAILED', message: String(coded?.message ?? error), ...(typeof coded?.fix === 'string' && { fix: coded.fix }) } };
}

export function errorText(error: unknown): string {
    const { error: e } = errorJson(error);
    return e.fix ? `Error: ${e.message}\nFix: ${e.fix}` : `Error: ${e.message}`;
}
