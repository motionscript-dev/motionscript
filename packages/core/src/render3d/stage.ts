/** The size a stage is drawn at, in the picture's pixels, while its scene is recorded: what a finish measures its texture and lines in. */
const ACTIVE = { height: 1080 };

export function stageHeight(): number {
    return ACTIVE.height;
}

/** Runs `run` with the stage `height` pixels tall. Synchronous, as {@link withTheme} is. */
export function withStage<T>(height: number | undefined, run: () => T): T {
    const previous = ACTIVE.height;
    ACTIVE.height = height && Number.isFinite(height) && height > 0 ? height : previous;
    try {
        return run();
    } finally {
        ACTIVE.height = previous;
    }
}
