/** One thing done to the page during an import. Each one's effect, and the motion it starts, is recorded. */
export interface Step {
    action: 'click' | 'hover' | 'type' | 'press' | 'scroll' | 'wait';
    /** A CSS selector, or `text=Sign in` to find a control by what it says (or its label or placeholder). */
    target?: string;
    /** What `type` writes, or the key `press` sends (`Escape`, `Enter`, `Tab`). */
    text?: string;
    /** How long `wait` holds, in seconds; for `scroll`, how far to scroll down in CSS px. */
    amount?: number;
}

export interface ImportOptions {
    /** The video frame the UI is laid out for, in video px. */
    width: number;
    height: number;
    /** Video px per CSS px. Defaults to 2 for a frame whose short side is 1000 px or more, else 1. */
    scale?: number;
    fps?: number;
    steps?: Step[];
    theme?: 'light' | 'dark';
    /** Draw a pointer that travels to each target. Defaults to true when there are steps. */
    cursor?: boolean;
    /** Import only the element this selector matches (and whatever the steps open), centred in the frame. */
    selector?: string;
    /** Prefixes every node and command id, so two imports never collide. */
    idPrefix?: string;
    /** The font that replaces system fonts, which the engine cannot use: given to the page so both lay out alike. */
    fallbackFont?: { family: string; faces: Array<{ weight: number | string; base64: string }> };
    /** Seconds before the first step, between a step's motion and the next, and after the last. */
    lead?: number;
    gap?: number;
    hold?: number;
}

export interface UiNode {
    id: string;
    type: 'rect' | 'text' | 'path';
    parentId: string | null;
    layerOrder: number;
    props: Record<string, unknown>;
    startAt?: number;
    endAt?: number;
}

export interface UiCommand {
    id: string;
    type: string;
    targetId: string;
    at: number;
    duration: number;
    easing?: Easing;
    args: Record<string, unknown>;
    loop?: { count: number | null; direction?: 'alternate' };
}

export type Easing = { kind: 'linear' } | { kind: 'custom'; args: Array<{ x: number; y: number; in?: { x: number; y: number }; out?: { x: number; y: number } }> };

/** A picture the layers name, to be stored beside the document under `name`. */
export interface UiImage {
    name: string;
    base64: string;
}

export interface UiFont {
    family: string;
    weights: number[];
    italic: boolean;
}

export interface ImportResult {
    /** One `rect` frame holding everything (the first row), then its descendants. */
    nodes: UiNode[];
    commands: UiCommand[];
    duration: number;
    fps: number;
    /** Families the engine needs files for. The fallback font is not listed. */
    fonts: UiFont[];
    images: UiImage[];
    /** The browser's own picture after each step (the first is the page at rest), to compare renders against. */
    references: Array<{ at: number; base64: string }>;
    warnings: string[];
}

/** Anything that speaks the Chrome DevTools Protocol to one page: a headless Chrome tab, or an Electron window's debugger. */
export interface CdpSession {
    send(method: string, params?: Record<string, unknown>): Promise<any>;
}
