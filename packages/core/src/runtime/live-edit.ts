import type { Node } from "@/components/trees/node/node";
import { applySnapshotLayer, captureLayer, type PropLayer, type ReactiveHost } from "@/components/trees/node/node-reactive";
import type { ClipInstance } from "./clip-instance";
import { findNodeByPath } from "./node-path";

/** Values by the names of the props they are given to. */
export type LiveProps = Readonly<Record<string, unknown>>;

/**
 * A change someone is making by hand, shown before the document has it: values laid over what nodes evaluate to, at
 * every frame until it ends. Nothing is built again for them, so they may come at pointer rate. Of two edits that give
 * one prop, the one begun later is shown.
 */
export interface LiveEdit {
    /** Gives the node at `path` these values, beside those it was given before. Painted with the next frame. */
    set(path: string, props: LiveProps): void;
    /** Takes back what this edit gave the node at `path`. */
    unset(path: string): void;
    /** Ends it for the document to take over: what it gave stays until the next document is set, which has to carry it. Where none is coming, {@link cancel}. */
    commit(): void;
    /** Ends it, and shows what the document says. */
    cancel(): void;
}

interface Layer {
    /** Paths are of one track's tree. */
    readonly trackId: string | null;
    readonly given: Map<string, Record<string, unknown>>;
    committed: boolean;
}

/** The tree edits are laid over: the current track's. */
interface EditedTree {
    readonly currentTrackId: string | null;
    readonly currentInstance: ClipInstance | null;
}

/**
 * The edits open on a player. What a node held under them is kept as they are laid, so taking them off is putting that
 * back: they come off before the tree is evaluated or changed (`lift`) and go on again after (`lay`), and neither
 * evaluation nor a document swap ever sees them.
 */
export class LiveEdits {
    constructor(private readonly tree: EditedTree) {}

    /** Told of what a node was given, and with no path of something having come off. */
    onChange: ((path: string | null, props?: LiveProps) => void) | null = null;

    /** Laid or lifted since the tree was last laid out. */
    unmeasured = false;

    begin(): LiveEdit {
        const layer: Layer = { trackId: this.tree.currentTrackId, given: new Map(), committed: false };
        this.layers.push(layer);
        const open = () => !layer.committed && this.layers.includes(layer);
        return {
            set: (path, props) => {
                if (!open()) return;
                layer.given.set(path, { ...layer.given.get(path), ...props });
                this.lay(path);
                this.onChange?.(path, props);
            },
            unset: (path) => {
                if (open() && layer.given.has(path)) this.takeOff(() => layer.given.delete(path));
            },
            commit: () => {
                if (open()) layer.committed = true;
            },
            cancel: () => {
                if (open()) this.takeOff(() => this.layers.splice(this.layers.indexOf(layer), 1));
            },
        };
    }

    /** Whether anything is being changed by hand on the track they are laid over. */
    get active(): boolean {
        return this.shown().length > 0;
    }

    /** Whether an edit gives the node at `path` anything. */
    covers(path: string): boolean {
        return this.shown().some(({ given }) => given.has(path));
    }

    /** Lays the edits over the tree as it stands: all of them, or what they give the node at `path`. */
    lay(path?: string): void {
        const instance = this.tree.currentInstance;
        if (instance) instance.changedByHand = this.active;
        if (!instance || this.layers.length === 0) return;
        instance.run(() => {
            for (const { given } of this.shown()) {
                for (const [at, props] of given) if (path === undefined || at === path) this.give(findNodeByPath(instance.canvas, at), props);
            }
        });
    }

    lift(): void {
        if (this.under.size === 0) return;
        for (const [node, layer] of this.under) applySnapshotLayer(reactive(node), layer);
        this.under.clear();
        this.unmeasured = true;
    }

    /** A document is about to be set: what was committed is its to show from here on. */
    handOver(): void {
        this.lift();
        this.layers = this.layers.filter((layer) => !layer.committed);
    }

    private layers: Layer[] = [];
    /** What each node held in the props it was given. */
    private readonly under = new Map<Node, PropLayer>();

    private shown(): readonly Layer[] {
        const { currentTrackId } = this.tree;
        return this.layers.filter((layer) => layer.trackId === currentTrackId);
    }

    private give(node: Node | null, props: LiveProps): void {
        if (!node) return;
        const before = captureLayer(reactive(node));
        node.set(props as never);
        let under = this.under.get(node);
        if (!under) this.under.set(node, under = new Map());
        for (const [key, held] of captureLayer(reactive(node))) {
            const was = before.get(key);
            if (was && !under.has(key) && (was.fn !== held.fn || !Object.is(was.value, held.value))) under.set(key, was);
        }
        this.unmeasured = true;
    }

    private takeOff(change: () => void): void {
        this.lift();
        change();
        this.lay();
        this.onChange?.(null);
    }
}

const reactive = (node: Node) => node as unknown as ReactiveHost;
