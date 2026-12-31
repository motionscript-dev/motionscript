import type { AssetCatalog } from "@/assets/catalog";
import { themeScope, withTheme, type ThemeScope } from "@/attributes/shape/fill/color/parser";
import type { Size2D } from "@/attributes/layout/size";
import { clipDocument } from "@/document/audio";
import { toldOfClip } from "@/document/migrate";
import type { Registry } from "@/document/registry";
import { ClipTimeline, type PlacedCommandInfo, type PlacedSound, type TimelineIssue } from "@/document/timeline";
import type { TimelinePatch } from "@/document/timeline-patch";
import type { PropSlot } from "@/props/slot";
import {
    effectiveSpans,
    ROOT_NODE_ID,
    untimed,
    type ClipDocument,
    type NodeSpan,
    type VisualDocument,
} from "@/document/types";
import type { Node } from "@/components/trees/node/node";
import { applyEditorStates, type NodeEditorStates } from "@/components/trees/node/node-editor-state";
import { primeMotionTree, sampleTree } from "@/components/trees/node/node-walk";
import type { ThemeTokens } from "@/project/config";
import { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { nodePath } from "@/project/tree";
import type { MeasureContext2D } from "@/render/measure-context";
import type { RenderPass2D } from "@/render/render-context2d";
import { ContextMap } from "@/util/context";
import { SimPast } from "./sim-past";

export interface RuntimeScope {
    registry: Registry;
    viewport: Size2D;
    fps: number;
    assets: AssetCatalog;
    measurer: MeasureContext2D;
}

/**
 * One track's clip, live: the viewport-sized {@link Canvas2D} it builds into and the timeline compiled over
 * it. Built once, then asked for a time. Nothing resets one (a caller needing a fresh tree builds a new
 * instance), so the measuring pass and the evaluator each hold their own instead of taking turns.
 *
 * Its {@link theme} is the clip's own, else the project's it was given, and every method that builds, writes,
 * measures or draws the tree runs inside it (see `withTheme`), so clips with different themes can be worked on
 * interleaved in one process. Use {@link run} for anything else that touches the tree.
 */
export class ClipInstance {
    readonly canvas: Canvas2D;
    readonly theme: ThemeScope;

    /** `projectTheme` is what the clip resolves against when it carries no `theme` of its own. */
    constructor(clip: ClipDocument, duration: number, private readonly _scope: RuntimeScope, projectTheme?: ThemeTokens) {
        this._clip = clip;
        this._duration = duration;
        this._doc = lowered(clip);
        this.theme = themeScope(("theme" in clip ? clip.theme : undefined) ?? projectTheme);
        const { width, height } = _scope.viewport;
        /**
         * Seeded here because this canvas is the document's root row yet the one node no `Registry.instantiate` makes:
         * `ClipTimeline` applies that row's props with `set()`, which writes property fields only, so an unseeded root
         * would report a UUID no document row mentions.
         */
        this.canvas = this.run(() => new Canvas2D({ id: ROOT_NODE_ID, width, height, flow: "freeform" }));
        this._timeline = this.run(() => new ClipTimeline(this._doc, _scope.registry, this.canvas));
        this.canvas._spanStart = 0;
        const build = (of: ClipDocument) => {
            const replica = new ClipInstance(of, this._duration, _scope, projectTheme);
            replica.build();
            replica._sims.everyFrame = true;
            return replica;
        };
        this.canvas._meshes = _scope.measurer?.meshes3D ?? null;
        this.canvas._sims = this._sims = new SimPast(this, _scope.fps, () => build(this._clip), () => clipAtRest(this._doc), build);
        this._indexRows();
    }

    /** `body` with this clip's theme in scope: colour names and text variants resolve against it. Synchronous only. */
    run<T>(body: () => T): T {
        return withTheme(this.theme, body);
    }

    get duration(): number {
        return this._duration;
    }

    get clip(): ClipDocument {
        return this._clip;
    }

    /** See `ClipTimeline.compile`. `measurer` stands in for the scope's during the build only. */
    build(measurer: MeasureContext2D = this._scope.measurer): void {
        this.run(() => {
            this.attach(0);
            this._timeline.build();
            this._placeSpans();
            this.sample();
            this.layout(measurer);
            this._timeline.compile(() => {
                this.sample();
                this.layout(measurer);
            });
            this.layout(measurer);
        });
    }

    /**
     * `false` means the change needs a fresh instance (see `planTimelinePatch`); the tree is untouched then. A
     * throw leaves the tree unusable: dispose it and build fresh.
     */
    update(next: ClipDocument, duration: number): boolean {
        if (next === this._clip) {
            this._duration = duration;
            return true;
        }
        const patch = this.planUpdate(next);
        if (!patch) return false;
        this.applyUpdate(patch, next, duration);
        return true;
    }

    planUpdate(next: ClipDocument): TimelinePatch | null {
        return this.run(() => this._timeline.planUpdate(lowered(next)));
    }

    applyUpdate(
        patch: TimelinePatch,
        next: ClipDocument,
        duration: number,
        measurer: MeasureContext2D = this._scope.measurer,
    ): void {
        this.run(() => {
            this.attach(0);
            const relayout = () => {
                this.sample();
                this.layout(measurer);
            };
            this._timeline.applyUpdate(patch, relayout, relayout);
            this.layout(measurer);
        });
        this._clip = next;
        this._doc = patch.next.doc;
        this._duration = duration;
        this._indexRows();
        this._placeSpans();
        this._sims.reset();
    }

    placedCommands(): readonly PlacedCommandInfo[] {
        return this._timeline.placedCommands();
    }

    issues(): TimelineIssue[] {
        const told = toldOfClip(this._clip).map(({ message, nodeId }): TimelineIssue => ({ code: "older-format", type: "canvas3d", message, ...(nodeId !== undefined && { nodeId }) }));
        return [...told, ...this.run(() => this._timeline.issues())];
    }

    commandSounds(): PlacedSound[] {
        return this._timeline.commandSounds();
    }

    /** Before a frame's tree is evaluated, at however many times it is: when that frame is. */
    showing(at: number): void {
        this._sims.shownAt = at;
    }

    /** While something in it is changed by hand, it is seen to follow the hand: no scene waits for a step of its clock. */
    set changedByHand(changed: boolean) {
        this._sims.everyFrame = changed;
    }

    /** When the nodes that are here are from. */
    get presentAt(): number {
        return this._timeline.presenceTime;
    }

    /** The presence is put back after. */
    atPresence<T>(seconds: number, read: () => T): T {
        return this.run(() => {
            const was = this._timeline.presenceTime;
            this._timeline.syncPresence(seconds);
            try {
                return read();
            } finally {
                this._timeline.syncPresence(was);
            }
        });
    }

    /** `presenceAt` decides which nodes exist, apart from the time their props are read at: a frame's subframes all keep the frame's nodes. */
    evaluateAt(seconds: number, onWrite?: (index: number, slot: PropSlot<unknown>) => void, presenceAt = seconds): void {
        this.run(() => {
            this._timeline.syncPresence(presenceAt);
            this._timeline.evaluateAt(seconds, onWrite);
        });
        this._sims.evaluatedAt = seconds;
    }

    attach(seconds: number, editor?: NodeEditorStates): void {
        this.run(() => {
            this.canvas.attach({ assets: this._scope.assets, context: ContextMap.EMPTY, time: seconds });
            /**
             * Before layout, so a node that appeared this frame gets its editor state on that frame, and a hidden one is
             * out of the flow before it is measured.
             */
            applyEditorStates(this.canvas, editor);
        });
        this._sims.editor = editor;
    }

    layout(measurer: MeasureContext2D = this._scope.measurer): void {
        const { width, height } = this._scope.viewport;
        this.run(() => this.canvas.layout({ x: 0, y: 0, width, height }, measurer));
    }

    render(pass: RenderPass2D): void {
        this.run(() => this.canvas.render(pass));
    }

    sample(): void {
        this.run(() => sampleTree(this.canvas));
    }

    primeMotion(at: number): void {
        this.run(() => primeMotionTree(this.canvas, at));
    }

    node(rowId: string): Node | undefined {
        return this._timeline.liveNode(rowId);
    }

    baselineProps(rowId: string): Record<string, unknown> | undefined {
        return this._timeline.baselineProps(rowId);
    }

    rowSpans(): NodeSpan[] {
        return [...this._rows.values()].map((row) => row.span);
    }

    rowSpan(id: string): NodeSpan | undefined {
        return this._rows.get(id)?.span;
    }

    ownerKeyOf(node: Node): string | undefined {
        let below = "";
        for (let current: Node = node; ;) {
            if (current === this.canvas || this._timeline.liveNode(current.id) === current) {
                const row = current === this.canvas ? ROOT_NODE_ID : current.id;
                return below === "" ? row : `${row}/${below}`;
            }
            const parent = current.parent;
            if (!parent) return undefined;
            const index = parent._allChildren.indexOf(current);
            below = below === "" ? String(index) : `${index}.${below}`;
            current = parent;
        }
    }

    /** A composite-built node takes the nearest row ancestor's span. The canvas spans the clip. */
    spanOf(node: Node): NodeSpan | undefined {
        for (let current: Node | null = node; current; current = current.parent) {
            if (current === this.canvas) return { start: 0, end: this.duration };
            const span = this._rowSpan(current);
            if (span) return { ...span };
        }
        return undefined;
    }

    /**
     * Visit every mounted node, parents first, with its span, structural path and owner key: the nearest row's id
     * plus the path below that row for a composite-built node. A UUID changes on every build and a root path
     * whenever an earlier sibling enters or leaves; this does neither.
     */
    forEachOwner(visit: (node: Node, ownerKey: string, span: NodeSpan, path: string) => void): void {
        const walk = (node: Node, row: string, below: string, span: NodeSpan, path: string): void => {
            if (!node.mounted) return;
            const own = node === this.canvas ? undefined : this._rowSpan(node);
            if (own) {
                row = node.id;
                below = "";
                span = own;
            }
            visit(node, below === "" ? row : `${row}/${below}`, span, path);
            const children = node._allChildren;
            for (let i = 0; i < children.length; i++) {
                walk(children[i], row, below === "" ? String(i) : `${below}.${i}`, span, nodePath(path, i));
            }
        };
        walk(this.canvas, ROOT_NODE_ID, "", { start: 0, end: this.duration }, "");
    }

    dispose(): void {
        this._sims.dispose();
        this.run(() => {
            for (const child of this.canvas.children) child.dispose();
            this.canvas.dispose();
        });
    }

    private _clip: ClipDocument;
    private _doc: VisualDocument;
    private _duration: number;
    private readonly _timeline: ClipTimeline;
    private readonly _rows = new Map<string, { parentId: string | null; span: NodeSpan }>();
    private readonly _sims: SimPast;

    private _placeSpans(): void {
        for (const [id, row] of this._rows) {
            const node = this._timeline.liveNode(id);
            if (node) node._spanStart = row.span.start;
        }
    }

    private _indexRows(): void {
        this._rows.clear();
        const spans = effectiveSpans(this._doc.nodes);
        for (const spec of this._doc.nodes) {
            if (spec.id === ROOT_NODE_ID) continue;
            this._rows.set(spec.id, { parentId: spec.parentId, span: spans.get(spec.id)! });
        }
    }

    /**
     * The parent is checked as well as the id, because a composite can hand its own id down to a child it builds.
     */
    private _rowSpan(node: Node): NodeSpan | undefined {
        const row = this._rows.get(node.id);
        if (!row) return undefined;
        const parent = node.parent;
        const placed = row.parentId === null || row.parentId === ROOT_NODE_ID
            ? parent === this.canvas
            : parent !== null && parent.id === row.parentId;
        return placed ? row.span : undefined;
    }
}

/** The clip as its rows are written, all there at once. */
function clipAtRest(doc: VisualDocument): VisualDocument {
    return { ...doc, ...("commands" in doc && { commands: [] }), nodes: doc.nodes.map(untimed) } as VisualDocument;
}

function lowered(clip: ClipDocument): VisualDocument {
    return clipDocument(clip);
}
