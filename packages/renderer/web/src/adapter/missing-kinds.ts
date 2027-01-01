// What a frame could not draw.

/** The kinds the adapter could not draw this frame, and the nodes each was found on. */
export class MissingKinds extends Set<string> {
    readonly nodes = new Map<string, Set<string>>();
    /** Times a kind was added. */
    added = 0;

    constructor(private readonly node: () => string | undefined) {
        super();
    }

    override add(kind: string): this {
        super.add(kind);
        this.added++;
        const id = this.node?.();
        if (id !== undefined) {
            let at = this.nodes.get(kind);
            if (!at) this.nodes.set(kind, (at = new Set()));
            at.add(id);
        }
        return this;
    }

    override clear(): void {
        super.clear();
        this.nodes.clear();
    }
}
