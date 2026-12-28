import { AssetManager } from "../assets/manager";
import { MeasureContext2D } from "../render/measure-context";
import { CanvasRenderContext2D } from "../render/canvas-render-context2d";
import { asTextBlockSource } from "../render/text-layout";
import { renderIssueKey, type RenderIssue } from "../render/render-issue";
import type { SvgExport, SvgExportOptions } from "../render/render-context2d";
import type { Canvas2D } from "@/components/trees/root/canvas2d-node";
import { StateEvaluator } from "./state-evaluator";
import { renderSettled, SETTLE_PASSES, type SettleOutcome } from "./settle";
import { NodeState, TreeState, WaveformInfo, nodePath } from "@/project/tree";
import { AudioRequest } from "@/attributes/audio/request";
import { StorageAdapter } from "../platform/storage-adapter";
import { BuildError, AssetTimeline, AssetTimelineResult, type AssetTimelineProfile } from "./asset-timeline";
import { ClipStore, DEFAULT_PRECOMP_BUDGET_MS } from "./clip-store";
import { recordOf } from "@/assets/asset-index";
import { AssetDeclaration, type AssetDecl } from "@/assets/scope";
import { now, yieldToScheduler } from "@/util/scheduler";
import { withArrivals } from "./arrivals";
import { Ticker, TimeCallback } from "@/platform/ticker";
import { AudioSink } from "@/platform/audio-sink";
import { AssetCatalog } from "@/assets/catalog";
import { AssetNotLoadedError } from "@/assets/errors";
import type { AssetRecord } from "@/assets/record";
import { Size2D } from "@/attributes/layout/size";
import { Node } from "@/components/trees/node/node";
import { Node2D, type NodeHandle } from "@/components/trees/2d/node2d";
import { bindDetached, forEachOwner } from "@/components/trees/node/node-walk";
import type { NodeEditorStates } from "@/components/trees/node/node-editor-state";
import type { ProjectDocument } from "@/document/project";
import type { Registry } from "@/document/registry";
import { Vector2 } from "@/attributes/layout/vector2";
import { NodeBox, childFramePointAt, childPlanePointAt, collectBoxes, handleValueAt, nodeAt, nodeBoxAt, nodeHandlesAt, parentPlanePointAt, pickNode, pickSceneView, projectNode3DAt, projectScene3DAt, reparentPlacementAt, viewportSpot, type ReparentPlacement } from "./node-picking";
import { drawnIds3D, isViewport3D, type Node3DFrame, type Viewport3D } from "./node-picking3d";
import type { MaterialMark, MaterialMarkDraw, MaterialPlace } from "./material-place";
import { sceneViewCamera, sceneViewGrid, solidFillOf, type SceneView, type SceneViewDraw } from "./scene-view";
import type { Composite } from "@/components/factory/views";
import type { Vector3 } from "@/render3d/vector3";
import { NodeTextLayout, nodeTextLayout } from "./text-geometry";
import { spanFrames, spansCovering, trackFrameCount, type TrackSpan } from "./placement";
import { clipFrameToTime, clipTimeToFrame } from "./frame-time";

/** Keys are prop names the node accepts; see {@link PlaybackController.setNodeOverride}. */
export type NodeOverride = Record<string, unknown>;

export type ControllerParams = {
    project: ProjectDocument;
    registry: Registry;
    renderContext: CanvasRenderContext2D;
    measurer: MeasureContext2D;
    storageAdapter: StorageAdapter;
    masterClock: Ticker;
    audioDevice: AudioSink;
    assets: AssetCatalog;
    /**
     * Wall-clock ms background discovery may run before yielding. `0` in tests yields between every sample
     * interval, making preemption deterministic.
     */
    precompBudgetMs?: number;
    precompProfile?: AssetTimelineProfile;
    /** Passed at construction so a fast first track cannot publish before the caller attaches. */
    onPrecompProgress?: (result: AssetTimelineResult) => void;
};

/** How long a preview is held for a load it could be drawn without. */
const LATE_GRACE_MS = 60;
/** How often what lands late is painted while more of it is on its way: a paint each would hold the rest up. */
const LATE_EVERY_MS = 120;
/** How long a late load takes to come in, for a component that eases it (`arrived`). */
const ARRIVE_MS = 700;
/** A swap this soon after another is a drag, which no paint is held for. */
const DRAG_MS = 250;

/**
 * Plays a project document: discovers what frame 0 needs, then streams the rest of the asset timeline in
 * behind the first paint. Each tick loads the frame's assets, evaluates and lays out the tracks on screen,
 * renders, then prefetches upcoming frames.
 */
export class PlaybackController {
    private renderContext: CanvasRenderContext2D;
    private measurer: MeasureContext2D;
    private storageAdapter: StorageAdapter;
    private masterClock: Ticker;
    private stateEvaluator: StateEvaluator;
    private assetManager: AssetManager;
    private audioDevice: AudioSink;
    /**
     * Held because {@link recoverMissingAsset} must build a record for a source no pass declared, from what the
     * catalog knows of it.
     */
    private readonly assetCatalog: AssetCatalog;
    /**
     * Called synchronously at the end of every painted frame, on the same task as the draw, for a host drawing
     * over the canvas (a selection box, a caret) that must measure the tree for the frame just drawn rather than
     * trail a fast scrub. Called after the draw, so a throwing listener is never mistaken for a render failure.
     */
    onFramePainted?: (frame: number) => void;

    private disposed = false;
    private precompRunning = false;
    /**
     * Every render pass but {@link repaint} loads the frame's assets first, so `repaint` waits on this before
     * drawing one of its own.
     */
    private hasPainted = false;
    /**
     * Bumped by every seek, tick and swap. A render pass captures it at entry and bails before painting if a newer
     * pass began, so a superseded seek never stamps a stale frame over a newer one.
     */
    private seekGeneration = 0;
    private readonly precompBudgetMs: number;
    private readonly onPrecompProgress?: (result: AssetTimelineResult) => void;
    readonly fps: number;
    readonly viewport: Size2D;
    private readonly precomper: AssetTimeline;
    private readonly store: ClipStore;
    /**
     * Re-applied after every state evaluation, keyed by structural path so they survive a rebuild. See {@link
     * setNodeOverride}.
     */
    private readonly overrides = new Map<string, NodeOverride>();
    precomp: AssetTimelineResult;

    get spans(): readonly TrackSpan[] {
        return this.precomp.tracks.map((track, index) => ({
            id: track.id,
            index,
            startFrame: track.startFrame,
            endFrame: track.startFrame + track.frameCount - 1,
        }));
    }

    get totalFrames(): number {
        return this.precomp.totalFrames;
    }

    get totalDuration(): number {
        return this.precomp.totalDuration;
    }

    get currentTrackId(): string | null {
        return this.stateEvaluator.currentTrackId;
    }

    /**
     * Discovery errors plus any thrown while drawing: one list, because a consumer says the same thing about both
     * (this frame is not what the document says).
     */
    get buildErrors(): BuildError[] {
        if (this.renderErrors.length === 0) return this.precomp.buildErrors;
        return [...this.precomp.buildErrors, ...this.renderErrors];
    }

    /**
     * Deduplicated by message. A render throws per frame, at pointer rate while scrubbing, and left to propagate
     * it would be an unhandled rejection and a canvas that stopped drawing.
     */
    private readonly renderErrors: BuildError[] = [];

    onRenderError?: (errors: BuildError[]) => void;

    /**
     * Swallowing is the point: one bad frame must not take down the clock loop. Reported once per distinct
     * message.
     */
    private captureRenderError(error: unknown, frame?: number, issue?: RenderIssue): void {
        const e = error instanceof Error ? error : new Error(String(error));
        /**
         * A frame can reach for an asset no pass declared (an override previewing an edit puts a picture on a node
         * before the rebuild that would declare it has run). The error names the source, so load it and paint again.
         */
        if (frame !== undefined && this.recoverMissingAsset(e, frame)) return;
        if (issue) {
            const key = renderIssueKey(issue);
            if (this.renderErrors.some((prior) => prior.issue && renderIssueKey(prior.issue) === key)) return;
        } else if (this.renderErrors.some((prior) => !prior.issue && prior.message === e.message)) return;
        this.renderErrors.push({
            trackId: this.stateEvaluator.currentTrackId ?? "",
            message: e.message,
            ...(issue ? { issue, ...(issue.nodeId !== undefined && { nodeId: issue.nodeId }) } : { stack: e.stack }),
        });
        this.onRenderError?.(this.buildErrors);
    }

    /**
     * Widen the drawing track's index by what the draw found missing, so the next visit to this frame loads it
     * ahead. The owner is the node the error names, else whoever declared the source elsewhere in the clip.
     */
    private learnMissingAsset(error: AssetNotLoadedError, frame: number): void {
        const decl = declOf(error, this.assetCatalog);
        if (!decl) return;
        for (const trackId of [...this.stateEvaluator.activeTrackIds].reverse()) {
            const instance = this.store.instanceOf(trackId);
            const track = this.precomp.tracks.find((t) => t.id === trackId);
            if (!instance || !track) continue;
            let ownerKey: string | undefined;
            if (error.nodeId !== undefined) {
                instance.forEachOwner((node, key) => {
                    if (ownerKey === undefined && node.id === error.nodeId) ownerKey = key;
                });
            }
            ownerKey ??= this.store.ownersOf(trackId, error.src).values().next().value;
            if (ownerKey === undefined) continue;
            const next = this.precomper.learn(trackId, ownerKey, decl, Math.floor(frame) - track.startFrame);
            if (next !== this.precomp) this.adoptPrecomp(next);
            return;
        }
    }

    /**
     * Sources already tried by {@link recoverMissingAsset}, so a picture that cannot be fetched is reported rather
     * than re-fetched every frame of a drag. Cleared by {@link clearRenderErrors}.
     */
    private readonly rescuedAssets = new Set<string>();

    /**
     * Deliberately narrow: only {@link AssetNotLoadedError}, only a source the catalog can describe, once per
     * source.
     */
    private recoverMissingAsset(error: Error, frame: number): boolean {
        if (!(error instanceof AssetNotLoadedError)) return false;
        // Audio is fetched on demand by the audio device, not through the storage adapter.
        if (error.assetType === "audio") return false;
        const token = `${error.assetType}:${error.src}`;
        if (this.rescuedAssets.has(token)) return false;
        this.rescuedAssets.add(token);
        // Once per source, like the rescue: a source that never loads would otherwise republish every frame.
        this.learnMissingAsset(error, frame);

        const record = this.recordFor(error.assetType, error.src, frame);
        if (!record) return false;

        void this.storageAdapter.loadAsset(error.src, record)
            .then(() => {
                if (this.disposed) return;
                this.renderAt(this.stateEvaluator.currentFrame);
                this.settleTrailing();
            })
            .catch((cause) => {
                if (this.disposed) return;
                // No `frame`, so it cannot come back through here a second time.
                this.captureRenderError(
                    new Error(`${error.message}\n\nLoading it directly also failed: ${String(cause)}`),
                );
            });
        return true;
    }

    /** `null` when the catalog has never heard of `src`. */
    private recordFor(type: AssetNotLoadedError["assetType"], src: string, frame: number): AssetRecord | null {
        try {
            if (type === "font") {
                // 400 is what an unsuffixed font key assumes.
                return {
                    type: "font", src, startFrame: frame, endFrame: frame,
                    fontFamily: src, fontWeight: 400,
                };
            }
            if (type === "image") {
                // Throws for a source the catalog has never heard of.
                this.assetCatalog.getImageMeta(src);
                return { type: "image", src, startFrame: frame, endFrame: frame };
            }
            this.assetCatalog.getVideoMeta(src);
            return {
                type: "video", src, startFrame: frame, endFrame: frame,
                trimStart: 0, trimEnd: this.assetCatalog.getVideoDuration(src),
            };
        } catch {
            return null;
        }
    }

    clearRenderErrors(): void {
        this.rescuedAssets.clear();
        if (this.renderErrors.length === 0) return;
        this.renderErrors.length = 0;
        this.onRenderError?.(this.buildErrors);
    }

    constructor(params: ControllerParams) {
        const { project } = params;
        if (project.fps === undefined || project.viewport === undefined) {
            throw new Error("PlaybackController takes a project whose fps and viewport are resolved — see Session.");
        }
        this.renderContext = params.renderContext;
        this.measurer = params.measurer;
        this.masterClock = params.masterClock;
        this.storageAdapter = params.storageAdapter;
        this.audioDevice = params.audioDevice;
        this.fps = project.fps;
        this.viewport = project.viewport;
        this.precompBudgetMs = params.precompBudgetMs ?? DEFAULT_PRECOMP_BUDGET_MS;
        this.onPrecompProgress = params.onPrecompProgress;
        this.assetCatalog = params.assets;

        const scope = {
            registry: params.registry,
            viewport: this.viewport,
            fps: this.fps,
            assets: params.assets,
            measurer: this.measurer,
        };
        this.store = new ClipStore(project, scope, {
            profile: params.precompProfile,
            // Nothing is resident before the manager exists, which is what the first build should see.
            isReady: (key) => this.assetManager?.isReady(key) ?? false,
        });
        this.precomper = new AssetTimeline(project, scope, { store: this.store });
        /**
         * Only what frame 0 needs; the rest streams in behind the first paint, so time-to-first-frame is O(tracks on
         * screen), not O(project).
         */
        this.precomp = this.precomper.ensureCovering(0);
        this.stateEvaluator = new StateEvaluator(project, scope, this.store);
        this.assetManager = new AssetManager(
            this.precomp, this.storageAdapter, this.audioDevice,
            (error) => this.captureRenderError(error),
        );

        this.masterClock.setDuration(this.totalDuration);

        this.masterClock.onPlay((t, speed, reverse) => {
            this.audioDevice.play(t, speed, reverse);
            this.storageAdapter.setPlaying(true);
        });
        this.masterClock.onPause(() => {
            this.audioDevice.stop();
            this.storageAdapter.setPlaying(false);
            // A tick draws what is in so far; the frame left on screen is settled.
            if (this.landedAt === this.renders) this.repaintLate();
            this.settleTrailing();
        });
        this.masterClock.onTick(async (currentTime: number) => {
            /**
             * A tick is also a render pass: claim a generation so a stale paused seek cannot paint after the clock moved
             * on, and vice versa.
             */
            const gen = ++this.seekGeneration;
            const frame = clipTimeToFrame(currentTime, this.fps);
            if (frame >= this.totalFrames) this.masterClock.pause();
            this.discoverThrough(frame);
            await this.loadFrame(frame, "playing");
            if (!this.isCurrent(gen)) return;
            /**
             * Not once the clock has paused (the end of the run above, or a pause during the load): a source started after
             * the pause's stop goes unheard, and the next play, which starts only what is not playing, skips it.
             */
            if (this.masterClock.isPlaying) this.audioDevice.syncTo(currentTime);
            this.renderAt(frame);
            this.assetManager.prefetch(frame);
            this.trimAround(frame);
        });

        this.startBackgroundPrecomp();
    }

    /** Deferred behind a yield so the first frame paints before this competes for the main thread. */
    private startBackgroundPrecomp(): void {
        if (this.precompRunning || this.disposed || this.precomp.complete) return;
        this.precompRunning = true;
        void (async () => {
            try {
                await yieldToScheduler();
                /**
                 * Looped: a document swapped in during the pass's last step has no yield left for the pass to notice it by.
                 */
                while (!this.disposed && !this.precomp.complete) {
                    const final = await this.precomper.runAsync({
                        budgetMs: this.precompBudgetMs,
                        isCancelled: () => this.disposed,
                        onProgress: result => this.adoptPrecomp(result),
                    });
                    if (this.disposed) return;
                    if (!this.precomp.complete) this.adoptPrecomp(final);
                }
            } finally {
                this.precompRunning = false;
            }
        })();
    }

    /**
     * `setPrecomp` resets the asset manager's audio signature, which reschedules audio a new result changed.
     */
    private adoptPrecomp(next: AssetTimelineResult): void {
        if (this.disposed) return;
        this.precomp = next;
        this.assetManager.setPrecomp(next);
        this.masterClock.setDuration(this.totalDuration);
        this.onPrecompProgress?.(next);
    }

    /**
     * A track nobody discovered has no asset windows, so its frame would reach for decodes nothing loaded. Cheap
     * once they are: runs every tick.
     */
    private discoverThrough(frame: number): void {
        const next = this.precomper.ensureCovering(Math.floor(frame));
        if (next !== this.precomp) this.adoptPrecomp(next);
    }

    /**
     * Also the layout gates of every track covering it: a face must be resident before text measures, whatever its
     * window says. A preview is not held by what it can be drawn without; see {@link paintBehind}. Nor is a playing
     * frame, not even for a moment: the clock runs on while it waits.
     */
    private async loadFrame(frame: number, preview?: "still" | "playing"): Promise<void> {
        const dragged = now() - this.swappedAt < DRAG_MS;
        const gates: AssetRecord[] = [];
        for (const span of spansCovering(this.store.spans, Math.floor(frame))) {
            for (const record of this.store.layoutGates(span.id)) {
                if (!this.assetManager.isReady(record.src)) gates.push(record);
            }
        }
        const behind = new Map<Promise<void>, string>();
        await Promise.all([
            this.assetManager.loadAt(frame, preview ? { behind: (job, key) => behind.set(job, key) } : {}),
            ...(gates.length > 0 ? [this.assetManager.loadRecords(gates)] : []),
            this.loadOverrides(),
        ]);
        if (behind.size === 0) return;
        const patient = this.late.size === 0 && !dragged;
        this.follow(behind);
        if (preview === "still") await this.paintBehind([...behind.keys()], patient);
    }

    /** Loads the last paint went ahead of, each of which paints once more as it lands. */
    private readonly late = new Set<Promise<void>>();
    /** Set while a paint is being held for such loads: when the first frame it kept back was asked for. */
    private heldSince: number | null = null;
    private lateRepaint = false;
    /** `renders` when a late load last landed: while it stands, nothing has drawn that load. A playing clock's next tick does, unless a pause comes first. */
    private landedAt = -1;
    private latePaintedAt = -Infinity;
    /** When the swap before the one under way came. */
    private swappedAt = -Infinity;
    /** When each late load landed, and when it was first drawn after that. */
    private readonly arrivals = new Map<string, { readonly landed: number; drawn: number | null }>();
    /** Whether the last paint drew something still coming in, which owes another. */
    private arriving = false;
    private paintedAt = 0;
    private paintCost = 0;

    private readonly arrivalOf = (key: string): number => {
        const arrival = this.arrivals.get(key);
        if (arrival === undefined) return 1;
        // One first drawn well after it landed was ready in time: nothing was shown without it.
        const ready = arrival.drawn === null && this.paintedAt - arrival.landed > LATE_EVERY_MS * 2;
        arrival.drawn ??= this.paintedAt;
        const t = ready ? 1 : (this.paintedAt - arrival.drawn) / ARRIVE_MS;
        if (t >= 1) {
            this.arrivals.delete(key);
            return 1;
        }
        this.arriving = true;
        return t;
    };

    private follow(jobs: ReadonlyMap<Promise<void>, string>): void {
        for (const [job, key] of jobs) {
            if (this.late.has(job)) continue;
            this.late.add(job);
            const before = this.renders;
            job.catch((error) => {
                console.error("[PlaybackController] load behind the paint failed:", error);
            }).finally(() => {
                this.late.delete(job);
                this.landedAt = this.renders;
                if (this.renders > before) this.arrivals.set(key, { landed: now(), drawn: null });
                if (!this.isPlaying) this.repaintLate();
            });
        }
    }

    /**
     * Holds a paint for a moment, so what comes from memory or a near disk never shows a hole, then lets it go. The
     * moment is one for a whole run of swaps, and is not given again until everything late is in: a drag into
     * ground that has to be fetched moves with the pointer.
     */
    private async paintBehind(jobs: readonly Promise<void>[], patient: boolean): Promise<void> {
        const landed = Promise.allSettled(jobs);
        this.heldSince ??= patient ? now() : -Infinity;
        const left = this.heldSince + LATE_GRACE_MS - now();
        if (left <= 0) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([landed, new Promise<void>((resolve) => { timer = setTimeout(resolve, left); })]);
        clearTimeout(timer);
    }

    /** One paint for all that land together, and one after another while any of it is coming in. */
    private repaintLate(): void {
        if (this.lateRepaint) return;
        this.lateRepaint = true;
        // Coming in, a paint may take half the time there is; the rest is for what is still being made.
        const every = this.arriving ? Math.min(LATE_EVERY_MS, Math.max(16, this.paintCost * 2)) : this.late.size > 0 ? LATE_EVERY_MS : 0;
        const wait = every > 0 ? this.latePaintedAt + every - now() : 0;
        const turn = wait > 0 ? new Promise<void>((resolve) => { setTimeout(resolve, wait); }) : yieldToScheduler();
        void turn.then(() => {
            this.lateRepaint = false;
            this.latePaintedAt = now();
            if (this.disposed || this.isPlaying || !this.hasPainted || this.overrideHold !== 0) return;
            if (this.paintInFlight !== 0) {
                this.repaintOwedSince = this.renders;
                return;
            }
            // A paint since they landed has drawn them.
            if (!this.arriving && this.renders !== this.landedAt) return;
            this.stateEvaluator.invalidate();
            this.renderAt(this.stateEvaluator.currentFrame);
            this.settleTrailing();
        });
    }

    private trimAround(frame: number): void {
        if (Math.abs(frame - this.lastTrimFrame) < this.fps) return;
        this.lastTrimFrame = frame;
        this.store.trim(Math.floor(frame), Math.ceil(TRIM_HORIZON_SECONDS * this.fps));
    }

    private lastTrimFrame = 0;

    get isPlaying(): boolean {
        return this.masterClock.isPlaying;
    }

    get currentTime(): number {
        return this.masterClock.currentTime;
    }

    get currentFrame(): number {
        return clipTimeToFrame(this.masterClock.currentTime, this.fps);
    }

    onTime(cb: TimeCallback): void {
        this.masterClock.onTime(cb);
    }

    onPlay(cb: () => void): void {
        this.masterClock.onPlay(() => cb());
    }

    onPause(cb: () => void): void {
        this.masterClock.onPause(cb);
    }

    private isCurrent(gen: number): boolean {
        return !this.disposed && gen === this.seekGeneration;
    }

    /** `kept` draws everything as wholly arrived: a capture is not glanced at. */
    private renderAt(frame: number, kept = false): void {
        /**
         * A disposed controller's surface is freed; an in-flight seek (StrictMode double-mount, HMR) can resolve after
         * `dispose()`.
         */
        if (this.disposed) return;
        this.hasPainted = true;
        this.heldSince = null;
        this.renders++;
        this.arriving = false;
        this.paintedAt = now();
        try {
            withArrivals(kept ? () => 1 : this.arrivalOf, () => this.paint(frame));
        } catch (error) {
            this.captureRenderError(error, frame);
        }
        this.paintCost = now() - this.paintedAt;
        this.announcePaint(frame);
        if (this.arriving && !this.isPlaying) this.repaintLate();
    }

    private paint(frame: number): void {
        /** A track whose compile measured a face before it loaded builds again now that it has. */
        this.store.settleGates(spansCovering(this.store.spans, Math.floor(frame)).map((span) => span.id));
        /**
         * Inside the guard too: a command can throw at a time, and a missing font throws while measuring.
         */
        this.stateEvaluator.stateAt(frame);
        /**
         * After evaluation, before layout: an override beats what the document evaluated to, and layout sees it.
         */
        this.applyOverrides();
        this.stateEvaluator.layout(this.measurer);
        this.renderContext.execute(() => {
            const draw = () => this.stateEvaluator.render(this.renderContext);
            const view = this.capturing ? null : this.sceneViewDraw();
            this.renderContext.markMaterial(this.capturing ? null : this.materialMarkDraw());
            if (!view || !this.renderContext.drawSceneView(view, draw)) draw();
        });
        for (const issue of [...this.renderContext.takeRenderIssues(), ...this.assetManager.loadIssues(Math.floor(frame))]) {
            this.captureRenderError(new Error(issue.message), undefined, issue);
        }
    }

    private announcePaint(frame: number): void {
        if (!this.onFramePainted) return;
        try {
            this.onFramePainted(Math.floor(frame));
        } catch (error) {
            console.error("[PlaybackController] onFramePainted listener threw:", error);
        }
    }

    /** Pauses playback first. Waits for required assets before rendering, then prefetches upcoming frames. */
    async seek(frame: number): Promise<void> {
        if (this.disposed) return;
        const gen = ++this.seekGeneration;
        this.paintInFlight = gen;
        try {
            const clamped = Math.max(0, Math.min(frame, this.totalFrames));
            this.masterClock.pause();
            this.discoverThrough(clamped);
            this.masterClock.seek(clipFrameToTime(clamped, this.fps));
            await this.loadFrame(clamped, "still");
            if (!this.isCurrent(gen)) return;
            /**
             * A cold seek can land on a video frame or image no draw has asked for yet: the render asks, the adapter
             * warms, the frame paints again.
             */
            if (await this.settle(() => this.renderAt(clamped), gen) === "superseded") return;
            this.assetManager.prefetch(clamped);
            this.trimAround(clamped);
        } finally {
            this.paintLanded(gen);
        }
    }

    /**
     * A track whose clip is unchanged keeps its tree and discovery; one whose clip patches in place re-declares
     * only the owners the edit can reach, and republishes the asset timeline only when that changed it.
     *
     * The swap does not paint: it loads the frame's assets first and the canvas keeps the last complete frame
     * until then, better than a current frame with a hole where an added picture has not arrived. See {@link
     * pendingSwap}.
     */
    setProject(next: ProjectDocument): void {
        if (this.disposed) return;
        /**
         * Claimed before anything is touched, so a seek parked on a yield unwinds rather than painting into a timeline
         * that moved under it.
         */
        const gen = ++this.seekGeneration;

        this.precomper.setProject(next);
        this.stateEvaluator.setProject(next);
        // Adopts only when the swap changed what is published — an edit no declaration read changes nothing.
        this.discoverThrough(this.currentFrame);
        // An equal document publishes nothing, and is how a host asks again for what a lost connection left out.
        this.assetManager.retryLoaders();
        this.clearRenderErrors();
        this.masterClock.setDuration(this.totalDuration);

        // The timeline may now be shorter than where the playhead sat.
        const frame = Math.min(this.currentFrame, Math.max(0, this.totalFrames - 1));
        this.pendingSwap = gen;
        this.paintInFlight = gen;
        this.lastReplacePaint = this.loadAndRepaint(frame, gen);
        this.startBackgroundPrecomp();
    }

    /**
     * Build every track again and repaint, as a swap to the same document would if it could tell: a clip that
     * failed for want of an entry the catalog now has builds, and one measured against an old size is measured
     * again.
     */
    reconcileCatalog(): void {
        if (this.disposed) return;
        this.store.reset();
        this.setProject(this.store.project);
    }

    whenReplaced(): Promise<void> {
        return this.lastReplacePaint;
    }

    private lastReplacePaint: Promise<void> = Promise.resolve();

    /**
     * The generation claimed by the swap whose paint has not landed, or `0`. {@link repaint} stands down while it
     * names the current generation: the swap owes a paint that reads every override as it stands. A generation,
     * not a flag, because a seek can supersede the swap and an uncleared flag would disable `repaint` for the
     * session.
     */
    private pendingSwap = 0;

    private async loadAndRepaint(frame: number, gen: number): Promise<void> {
        try {
            try {
                const loaded = this.loadFrame(frame, "still");
                this.swappedAt = now();
                await loaded;
            } catch (err) {
                console.error("[PlaybackController] swap asset load failed:", err);
                return;
            }
            await this.settle(() => this.renderAt(frame), gen);
        } finally {
            // Only this swap's claim is released: a newer one has written its own.
            if (this.pendingSwap === gen) this.pendingSwap = 0;
            this.paintLanded(gen);
        }
    }

    /** Reposition the clock to `frame` without interrupting playback; the sound starts again from there. */
    seekWhilePlaying(frame: number): void {
        // Invalidate any in-flight paused seek so its late render can't paint over
        // the live playback position.
        ++this.seekGeneration;
        const clamped = Math.max(0, Math.min(frame, this.totalFrames));
        this.masterClock.seek(clipFrameToTime(clamped, this.fps));
        // A playing source runs on from where it was, and `syncTo` starts only what is not playing.
        this.audioDevice.stop();
        // The clock, not `clamped`: a time listener may have moved or paused it again (a host looping on the end).
        if (this.masterClock.isPlaying) this.audioDevice.syncTo(this.masterClock.currentTime);
    }

    /**
     * Renders afresh (the drawing buffer may have been cleared since the last tick) and loads the frame's assets
     * first.
     */
    async screenshot(): Promise<string | undefined> {
        return this.capture(() => this.renderContext.screenshot());
    }

    /** The current frame as SVG, drawn afresh as {@link screenshot} draws it; `undefined` when the backend writes none. */
    async svg(options?: SvgExportOptions): Promise<SvgExport | undefined> {
        return this.capture(() => this.renderContext.svg(options));
    }

    private async capture<T>(take: () => T | undefined): Promise<T | undefined> {
        const frame = this.stateEvaluator.currentFrame;
        const gen = ++this.seekGeneration;
        this.paintInFlight = gen;
        let seen = false;
        try {
            await this.loadFrame(frame);
            if (!this.isCurrent(gen)) return undefined;
            // The frame, never a host's view of a scene in it.
            seen = true;
            this.capturing++;
            // A capture is kept, not glanced at, so it waits for the upgrades a preview paints behind.
            if (await this.settle(() => this.renderAt(frame, true), gen, true) === "superseded") return undefined;
            return take();
        } finally {
            if (seen) this.capturing--;
            this.paintLanded(gen);
            if (seen && (this.sceneView || this.materialMark)) this.repaint();
        }
    }

    private async settle(render: () => void, gen: number, upgrades = false): Promise<SettleOutcome> {
        const adapter = upgrades ? settlingUpgrades(this.storageAdapter) : this.storageAdapter;
        const outcome = await renderSettled(render, adapter, () => this.isCurrent(gen));
        if (outcome === "exhausted") {
            console.warn(`[PlaybackController] frame ${this.stateEvaluator.currentFrame} still had decodes pending after ${SETTLE_PASSES} passes`);
        }
        return outcome;
    }

    /**
     * The generation of the seek, swap or screenshot still on its way to its paint, or `0`. A repaint behind
     * decodes leaves that paint to it; see {@link settleTrailing}.
     */
    private paintInFlight = 0;

    private renders = 0;

    private repaintOwedSince: number | null = null;

    /** Unless a newer paint has claimed since; repaints behind what it drew. */
    private paintLanded(gen: number): void {
        if (this.paintInFlight !== gen || this.disposed) return;
        this.paintInFlight = 0;
        if (this.repaintOwedSince !== null) {
            const stale = this.renders === this.repaintOwedSince;
            this.repaintOwedSince = null;
            if (stale && !this.isPlaying) this.renderAt(this.stateEvaluator.currentFrame);
        }
        this.settleTrailing();
    }

    /**
     * With each node's frame range on the project timeline and its waveforms attached. `null` before any track is
     * built.
     */
    getTreeState(): TreeState | null {
        const instance = this.stateEvaluator.currentInstance;
        if (!instance) return null;
        const track = this.precomp.tracks.find(t => t.id === this.stateEvaluator.currentTrackId);
        const trackStart = track?.startFrame ?? 0;
        const frameCount = track?.frameCount ?? trackFrameCount(instance.duration, this.fps);

        const bars = new Map<string, { startFrame: number; endFrame: number }>();
        const pathOfOwner = new Map<string, string>();
        instance.forEachOwner((_node, ownerKey, span, path) => {
            pathOfOwner.set(ownerKey, path);
            const frames = spanFrames(span, this.fps, frameCount);
            if (frames) {
                bars.set(path, { startFrame: trackStart + frames.startFrame, endFrame: trackStart + frames.endFrame });
            }
        });
        const waveformsByPath = waveformsByOwner(track?.audioRequests ?? [], pathOfOwner);
        return instance.run(() => nodeToTreeState(instance.canvas, "", bars, waveformsByPath));
    }

    getNodeState(nodeId: string): NodeState | null {
        return this.onCurrent((canvas) => {
            const node = findNode(canvas, nodeId);
            if (!node) return null;
            return { id: node.id, type: node.className, properties: node.properties };
        }, null);
    }

    /**
     * What a document node holds before any command acted on it, whatever frame is showing: the props an editor
     * shows for the node itself, where {@link getNodeState} is the node at this frame.
     */
    getNodeInitialProps(nodeId: string): NodeState["properties"] | null {
        return this.stateEvaluator.currentInstance?.baselineProps(nodeId) ?? null;
    }

    getNodeBox(path: string): NodeBox | null {
        // Through `nodeBoxAt`, so a path naming a mesh inside a `Canvas3D`
        // resolves too — see `node-picking3d.ts`.
        return this.onCurrent((canvas) => nodeBoxAt(canvas, path), null);
    }

    /** In the node's own coordinate space, the space {@link setNodeOverride} writes into. */
    getNodePropsAt(path: string): NodeState["properties"] | null {
        return this.onCurrent((canvas) => {
            const node = nodeAt(canvas, path);
            return node ? node.properties : null;
        }, null);
    }

    getNodeBoxes(): NodeBox[] {
        return this.onCurrent((canvas) => {
            const out: NodeBox[] = [];
            collectBoxes(canvas, "", out, true);
            return out;
        }, []);
    }

    projectNode3D(
        path: string,
        parentPoints: readonly Vector3[],
        localPoints: readonly Vector3[],
    ): Node3DFrame | null {
        return this.onCurrent((canvas) => projectNode3DAt(canvas, path, parentPoints, localPoints), null);
    }

    parentPlanePoint(path: string, point: Vector2): Vector2 | null {
        return this.onCurrent((canvas) => parentPlanePointAt(canvas, path, point), null);
    }

    childPlanePoint(path: string, point: Vector2): Vector2 | null {
        return this.onCurrent((canvas) => childPlanePointAt(canvas, path, point), null);
    }

    childFramePoint(path: string, point: Vector2): Vector2 | null {
        return this.onCurrent((canvas) => childFramePointAt(canvas, path, point), null);
    }

    reparentPlacement(path: string, parentPath: string, offsets: readonly Vector2[]): ReparentPlacement | null {
        return this.onCurrent((canvas) => reparentPlacementAt(canvas, path, parentPath, offsets), null);
    }

    nodeHandles(path: string): NodeHandle[] | null {
        return this.onCurrent((canvas) => nodeHandlesAt(canvas, path), null);
    }

    handleValue(path: string, prop: string, point: Vector2): Vector2 | null {
        return this.onCurrent((canvas) => handleValueAt(canvas, path, prop, point), null);
    }

    /** `null` when the path does not resolve, the node is not text, or the measurer has no caret model. */
    getTextLayout(path: string): NodeTextLayout | null {
        return this.onCurrent((canvas) => {
            const node = findNodeByPath(canvas, path);
            return node instanceof Node2D
                ? this.textLayoutOf(node, path)
                : null;
        }, null);
    }

    private textLayoutOf(node: Node2D, path: string): NodeTextLayout | null {
        const source = asTextBlockSource(this.measurer);
        return source ? nodeTextLayout(node, path, source) : null;
    }

    /** `tolerance` is grab-slop in scene units: the host's pixel slop divided by its preview zoom. */
    pickNode(point: Vector2, tolerance = 0): NodeBox | null {
        return this.onCurrent((canvas) => {
            const seen = this.lookThrough(canvas);
            return seen ? pickSceneView(seen.node, seen.path, point, tolerance) : pickNode(canvas, point, tolerance);
        }, null);
    }

    /**
     * Layer transient prop values over a node, on top of what the document evaluates to, re-applied after every
     * evaluation until cleared. The {@link repaint} after it waits for the pictures and models they name. For an editor dragging at pointer rate without rebuilding anything; the host
     * commits to its document on drop and clears the override.
     */
    setNodeOverride(path: string, props: NodeOverride): void {
        const existing = this.overrides.get(path);
        this.overrides.set(path, existing ? { ...existing, ...props } : { ...props });
        this.applyOverrides();
        // A drag's numbers name nothing to load, and come at pointer rate.
        if (Object.values(props).some((value) => typeof value === "object" || typeof value === "string")) this.declareOverride(path);
    }

    /** What each override's node declares with it applied: the document's own pass never saw these. */
    private readonly overrideAssets = new Map<string, ReadonlyMap<string, AssetDecl>>();
    /** Ones that could not be loaded, which the draw reports rather than each repaint asking again. */
    private readonly failedOverrideAssets = new Set<string>();
    /** The wait a paint is held for, or `0`: until it lands the canvas keeps the last whole frame. */
    private overrideHold = 0;
    private overrideHolds = 0;

    private declareOverride(path: string): void {
        const decls = new Map<string, AssetDecl>();
        this.readCurrent((canvas) => {
            const root = findNodeByPath(canvas, path);
            if (!root) return;
            forEachOwner(root, (node) => {
                const scope = new AssetDeclaration(this.assetCatalog, { bindSubtree: (sub) => bindDetached(node, sub) });
                try {
                    node.declareAssets(scope);
                } catch {
                    // The draw hits the same error, and reports it.
                }
                for (const [key, decl] of scope.declarations) decls.set(key, decl);
            });
        }, undefined);
        this.overrideAssets.set(path, decls);
    }

    /** Starts what the overrides name and is not loaded; `null` when a frame would be drawn whole without waiting. */
    private loadOverrides(): Promise<void> | null {
        if (this.overrideAssets.size === 0) return null;
        const frame = this.stateEvaluator.currentFrame;
        const waits: Promise<void>[] = [];
        const behind = new Map<Promise<void>, string>();
        for (const decls of this.overrideAssets.values()) {
            for (const [key, decl] of decls) {
                if (this.assetManager.isReady(key) || this.failedOverrideAssets.has(key)) continue;
                const late = decl.type === "loader" && decl.gate === "export";
                const job = this.assetManager.loadRecords([recordOf(decl, frame, frame, late)])
                    .catch(() => { this.failedOverrideAssets.add(key); });
                if (late) behind.set(job, key);
                else waits.push(job);
            }
        }
        if (behind.size > 0) this.follow(behind);
        return waits.length > 0 ? Promise.all(waits).then(() => undefined) : null;
    }

    /** True while the paint waits for what an override names; it comes by itself once that is in. */
    private holdForOverrides(): boolean {
        this.overrideHold = 0;
        const loads = this.loadOverrides();
        if (!loads) return false;
        const hold = this.overrideHold = ++this.overrideHolds;
        void loads.then(() => {
            if (this.overrideHold !== hold || this.disposed) return;
            this.overrideHold = 0;
            this.repaint();
        });
        return true;
    }

    /**
     * Drop one node's overrides, or all when `path` is omitted, and repaint.
     *
     * Rebuilds the current track's tree: an override was written straight onto a live prop, and the timeline only
     * restores what its own commands write. Cheap enough for pointer-up, the only place it belongs. `path` is
     * structural, not an id: a node a composite built for itself has no authored one.
     */
    clearNodeOverrides(path?: string): void {
        const cleared = path === undefined
            ? (this.overrides.size > 0 && (this.overrides.clear(), true))
            : this.overrides.delete(path);
        if (!cleared) return;
        if (path === undefined) this.overrideAssets.clear();
        else this.overrideAssets.delete(path);
        this.failedOverrideAssets.clear();
        this.stateEvaluator.rebuild();
        // Through `repaint` for both of its guards — see there.
        this.repaint();
    }

    /**
     * Look round one 3D viewport's scene, or back at the frame (`null`), and repaint. Until then every read of the
     * viewport's 3D nodes (their boxes, {@link projectNode3D}, {@link pickNode}) answers for the view.
     */
    setSceneView(view: SceneView | null): void {
        if (!view && !this.sceneView) return;
        this.sceneView = view;
        this.readCurrent((canvas) => this.lookThrough(canvas), null);
        this.repaint();
    }

    /** Points of the scene in the viewport at `path`, on screen; `null` entries are behind the camera. */
    projectScene3D(path: string, points: readonly Vector3[]): (Vector2 | null)[] | null {
        return this.onCurrent((canvas) => projectScene3DAt(canvas, path, points), null);
    }

    /**
     * Which material is under `point` in the frame showing: what a click there would find is a 3D scene or in one, and
     * a material shows. The answer comes from the GPU, so ask once a frame at most.
     */
    async materialAt(point: Vector2): Promise<MaterialPlace | null> {
        const asked = this.onCurrent((canvas) => {
            const seen = this.lookThrough(canvas) ?? viewportOver(canvas, pickNode(canvas, point)?.path);
            const spot = seen && viewportSpot(seen.node, seen.path, point);
            return spot && { id: seen.node.id, spot, paths: drawnIds3D(seen.node, seen.path) };
        }, null);
        const found = asked && await this.renderContext.materialAt(asked.id, asked.spot.x, asked.spot.y);
        const path = found && asked.paths.get(found.nodeId);
        return found && path !== undefined && path !== null ? { path, ...(found.part !== undefined && { part: found.part }), layer: found.layer } : null;
    }

    /** Shows where a material is until told otherwise (`null`): over the picture here, never in a capture or an export. */
    markMaterial(mark: MaterialMark | null): void {
        if (!mark && !this.materialMark) return;
        this.materialMark = mark;
        this.repaint();
    }

    private materialMark: MaterialMark | null = null;

    private materialMarkDraw(): MaterialMarkDraw | null {
        const mark = this.materialMark;
        const node = mark && this.readCurrent((canvas) => findNodeByPath(canvas, mark.path), null);
        return node ? { nodeId: node.id, part: mark!.part, layer: mark!.layer, color: mark!.color } : null;
    }

    private sceneView: SceneView | null = null;
    /** Captures under way, which draw the frame whatever the view. */
    private capturing = 0;
    private viewed: Viewport3D | null = null;

    /** Hands the view to the viewport it names in the tree showing now, and takes it from the last. */
    private lookThrough(canvas: Canvas2D): { node: Viewport3D; path: string } | null {
        const found = this.sceneView && findViewport(canvas, "", this.sceneView.nodeId);
        if (this.viewed && this.viewed !== found?.node) this.viewed._sceneView = null;
        this.viewed = found?.node ?? null;
        if (found) found.node._sceneView = this.sceneView;
        return found;
    }

    private sceneViewDraw(): SceneViewDraw | null {
        const view = this.sceneView;
        const node = view && this.viewed;
        if (!view || !node) return null;
        const background = solidFillOf((node as unknown as { fill?: unknown }).fill) ?? view.background;
        return {
            nodeId: node.id,
            rect: view.rect,
            inset: view.inset,
            background,
            scene: (extent) => {
                // What the frame just drew, or a fresh one where it did not get to it.
                const drawn = (node as unknown as { _record?: Composite | null })._record?.scene ?? node._scene3D();
                return drawn && drawn._seenBy(sceneViewCamera(view, drawn.cameraDescriptor(), extent)).draw(sceneViewGrid(view, background));
            },
        };
    }

    /** Not authored, so it rides beside the document. */
    setEditorStates(trackId: string, states: NodeEditorStates | undefined): void {
        this.stateEvaluator.setEditorStates(trackId, states);
        this.repaint();
    }

    /**
     * Cheap enough for a pointer-rate drag loop: `stateAt` early-returns for the frame already current.
     *
     * Does nothing before the first frame has been drawn (the last complete frame is a blank surface, which should
     * stay up), nor between a swap and its paint, which owes one of its own. See {@link pendingSwap}.
     */
    repaint(): void {
        if (!this.hasPainted) return;
        if (this.pendingSwap !== 0 && this.isCurrent(this.pendingSwap)) return;
        if (!this.isPlaying && this.holdForOverrides()) return;
        this.renderAt(this.stateEvaluator.currentFrame);
        this.settleTrailing();
    }

    /**
     * Repaint a paused frame as the decodes its draw asked for land: one it could not draw at all, and an upgrade
     * of one drawn below demand, which no paint waits for. Never while playing (the next tick picks them up). A
     * seek, swap or screenshot still on its way paints for itself, and once more when it lands if an upgrade
     * arrived after its render.
     */
    private settleTrailing(): void {
        if (this.trailingSettle || this.disposed || this.isPlaying || !this.hasBackgroundDecodes()) return;
        void this.repaintBehindDecodes().catch((error) => {
            console.error("[PlaybackController] background decode failed:", error);
        });
    }

    private trailingSettle = false;

    private hasBackgroundDecodes(): boolean {
        return this.storageAdapter.hasPendingDecodes() || this.storageAdapter.hasPendingUpgrades();
    }

    private async repaintBehindDecodes(): Promise<void> {
        // Released in `finally` on the same turn as the return, so a paint landing
        // right after this gives up can start the next one.
        this.trailingSettle = true;
        try {
            for (let pass = 0; pass < SETTLE_PASSES && this.hasBackgroundDecodes(); pass++) {
                const [decoded, upgraded] = await Promise.all([
                    this.storageAdapter.warmPendingDecodes(),
                    this.storageAdapter.warmPendingUpgrades(),
                ]);
                if (!(decoded || upgraded) || this.disposed || this.isPlaying || this.overrideHold !== 0) return;
                if (this.paintInFlight !== 0) {
                    this.repaintOwedSince = this.renders;
                    return;
                }
                this.renderAt(this.stateEvaluator.currentFrame);
            }
        } finally {
            this.trailingSettle = false;
        }
    }

    private applyOverrides(): void {
        if (this.sceneView) this.readCurrent((canvas) => this.lookThrough(canvas), null);
        if (this.overrides.size === 0) return;
        this.readCurrent((canvas) => {
            for (const [path, props] of this.overrides) {
                findNodeByPath(canvas, path)?.set(props as never);
            }
        }, undefined);
    }

    /** {@link readCurrent} of the frame showing, also between a swap and its paint. */
    private onCurrent<T>(read: (canvas: Canvas2D) => T, none: T): T {
        try {
            if (this.hasPainted && this.stateEvaluator.restore()) {
                this.applyOverrides();
                this.stateEvaluator.layout(this.measurer);
            }
        } catch {
            // The paint that is on its way hits the same error, and reports it.
        }
        return this.readCurrent(read, none);
    }

    /** `read` over the current track's tree, in its clip's theme; `none` before any track is built. */
    private readCurrent<T>(read: (canvas: Canvas2D) => T, none: T): T {
        const instance = this.stateEvaluator.currentInstance;
        return instance ? instance.run(() => read(instance.canvas)) : none;
    }

    play(speed: number = 1, reverse: boolean = false): void {
        if (this.currentFrame >= this.totalFrames) {
            this.seek(0).then(() => this.masterClock.play(speed, reverse)).catch(() => { });
            return;
        }
        this.masterClock.play(speed, reverse);
    }

    pause(): void {
        this.masterClock.pause();
    }

    setMuted(muted: boolean): void {
        this.audioDevice.setMuted(muted);
    }

    dispose(): void {
        this.disposed = true;
        this.masterClock.dispose();
        this.audioDevice.dispose();
        this.stateEvaluator.dispose();
        this.store.dispose();
        this.assetManager.dispose();
    }
}

/** How far from the playhead a built tree is kept, in seconds. */
const TRIM_HORIZON_SECONDS = 30;

function settlingUpgrades(adapter: StorageAdapter): Pick<StorageAdapter, "warmPendingDecodes"> {
    return {
        async warmPendingDecodes() {
            const [decoded, upgraded] = await Promise.all([adapter.warmPendingDecodes(), adapter.warmPendingUpgrades()]);
            return decoded || upgraded;
        },
    };
}

function declOf(error: AssetNotLoadedError, catalog: AssetCatalog): AssetDecl | undefined {
    switch (error.assetType) {
        case "image":
            return { type: "image", src: error.src };
        case "font":
            return { type: "font", family: error.src, weight: 400 };
        case "video":
            try {
                return { type: "video", src: error.src, trimStart: 0, trimEnd: catalog.getVideoDuration(error.src) };
            } catch {
                return undefined;
            }
        default:
            return undefined;
    }
}

/**
 * Indexed over the authored child list, the one every structural-path walk reads, so selection, bars and
 * `getNodeBox` share one set of paths.
 */
function nodeToTreeState(
    node: Node,
    path: string,
    bars: ReadonlyMap<string, { startFrame: number; endFrame: number }>,
    waveformsByPath: ReadonlyMap<string, WaveformInfo[]>,
): TreeState {
    const state: TreeState = {
        id: node.id,
        path,
        type: node.className,
        children: node._allChildren.map((c, i) => nodeToTreeState(c, nodePath(path, i), bars, waveformsByPath)),
    };
    const waveform = waveformsByPath.get(path);
    if (waveform && waveform.length > 0) state.waveform = waveform;
    const bar = bars.get(path);
    if (bar) {
        state.startFrame = bar.startFrame;
        state.endFrame = bar.endFrame;
    }
    return state;
}

/**
 * Keyed by the structural path their owner has in the tree right now; a request whose owner is not in the tree
 * has no bar to land on.
 */
function waveformsByOwner(
    requests: readonly AudioRequest[],
    pathOfOwner: ReadonlyMap<string, string>,
): Map<string, WaveformInfo[]> {
    const byPath = new Map<string, WaveformInfo[]>();
    for (const req of requests) {
        const path = req.ownerId !== undefined ? pathOfOwner.get(req.ownerId) : "";
        if (path === undefined) continue;
        const info: WaveformInfo = {
            src: req.src,
            startTime: req.startAt,
            endTime: Number.isFinite(req.endAt) ? req.endAt : null,
        };
        const list = byPath.get(path);
        if (list) list.push(info);
        else byPath.set(path, [info]);
    }
    return byPath;
}

/** The node at a structural path (`""` = root, `"0.2"` = third child of the first), walking the authored list. */
function findNodeByPath(root: Node2D, path: string): Node | null {
    if (path === "") return root;
    let node: Node = root;
    for (const seg of path.split(".")) {
        const next = node._allChildren[Number(seg)];
        if (!next) return null;
        node = next;
    }
    return node;
}

function findViewport(node: Node, path: string, id: string): { node: Viewport3D; path: string } | null {
    if (node.id === id) return isViewport3D(node) ? { node, path } : null;
    for (const [i, child] of node._allChildren.entries()) {
        const found = findViewport(child, nodePath(path, i), id);
        if (found) return found;
    }
    return null;
}

/** The viewport at `path` or the nearest one around it. */
function viewportOver(canvas: Canvas2D, path: string | undefined): { node: Viewport3D; path: string } | null {
    if (path === undefined) return null;
    const node = nodeAt(canvas, path);
    if (isViewport3D(node)) return { node, path };
    return node instanceof Node2D || path === "" ? null : viewportOver(canvas, path.slice(0, Math.max(0, path.lastIndexOf("."))));
}

function findNode(root: Node, id: string): Node | null {
    if (root.id === id) return root;

    for (const child of root._allChildren) {
        const found = findNode(child, id);
        if (found) return found;
    }

    return null;
}
