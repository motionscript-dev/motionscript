import type { Node } from "@/components/trees/node/node";

/** The node at a structural path (`""` = root, `"0.2"` = third child of the first), walking the authored list. */
export function findNodeByPath(root: Node, path: string): Node | null {
    if (path === "") return root;
    let node: Node = root;
    for (const seg of path.split(".")) {
        const next = node._allChildren[Number(seg)];
        if (!next) return null;
        node = next;
    }
    return node;
}
