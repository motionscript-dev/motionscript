import { beforeEach, describe, expect, it } from "vitest"
import { ClipTimeline, ManifestAssetCatalog, NullRenderContext, sampleTree } from "@motionscript/core"
import { Canvas2D, ContextMap, Registry, type CompositionDocument, type Node3D, type Scene3D, type Scene3DOp } from "@motionscript/sdk"

import { bioRegistry, clearBioFiles } from "../data"
import { readSequence } from "../helix"
import { NODES } from "../nodes"
import { COMPOUND, mmcif } from "./samples"

type Row = { id: string; type: string; props?: Record<string, unknown> }
type Step = { type: string; targetId: string; at?: number; duration?: number; args?: Record<string, unknown> }

const registry = new Registry({ nodes: NODES })

/** What `row` draws `at` seconds in, and the node. */
function drawn(row: Row, steps: Step[] = [], at = 0): { ops: Scene3DOp[]; node: Node3D } {
    const document = {
        kind: "composition",
        nodes: [
            { id: "", type: "canvas2d", parentId: null, layerOrder: 0, props: {} },
            { id: "view", type: "canvas3d", parentId: "", layerOrder: 0, props: { width: 400, height: 300 } },
            { parentId: "view", layerOrder: 0, props: {}, ...row },
        ],
        commands: steps.map((step, i) => ({ id: `c${i}`, at: 0, duration: 1, args: {}, easing: { kind: "linear" }, ...step })),
    } as unknown as CompositionDocument
    const root = new Canvas2D({ id: "", width: 400, height: 300, flow: "freeform" } as never)
    const timeline = new ClipTimeline(document, registry, root)
    const assets = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} })
    const layout = () => root.layout({ x: 0, y: 0, width: 400, height: 300 }, new NullRenderContext())
    const attach = (time: number) => root.attach({ assets, context: ContextMap.EMPTY, time })
    attach(0)
    timeline.build()
    layout()
    timeline.compile(() => {
        sampleTree(root)
        layout()
    })
    attach(at)
    timeline.syncPresence(at)
    timeline.evaluateAt(at)
    layout()
    const find = (id: string) => timeline.liveNode(id) as unknown
    const ops = (find("view") as { _scene3D(): Scene3D })._scene3D().ops()
    return { ops: ops.filter((op) => ["mesh", "instances", "particles"].includes(op.kind)), node: find(row.id) as Node3D }
}

beforeEach(() => {
    bioRegistry.reset()
    clearBioFiles()
    bioRegistry.define({ one: mmcif({ second: true }), two: mmcif({ second: true, shift: 0.4 }), far: mmcif({ length: 3 }), form: COMPOUND })
})

describe("the components", () => {
    it("draws a structure as its ribbon and what it carries, each with an outline", () => {
        expect(drawn({ id: "m", type: "macroMolecule", props: { structure: "one" } }).ops).toHaveLength(4)
        expect(drawn({ id: "m", type: "macroMolecule", props: { structure: "one", stroke: [] } }).ops).toHaveLength(2)
        expect(drawn({ id: "m", type: "macroMolecule", props: { structure: "one", stroke: [], atoms: 1 } }).ops).toHaveLength(1)
    })

    it("hangs in the air, so it leaves no shadow unless asked", () => {
        for (const type of ["macroMolecule", "dnaHelix", "smallMolecule"]) {
            expect(drawn({ id: "m", type }).node.shadow, type).toBe(false)
            expect(drawn({ id: "m", type, props: { shadow: true } }).node.shadow, type).toBe(true)
        }
    })

    it("casts the shadow of its shape, not of the outline around it", () => {
        const { ops } = drawn({ id: "m", type: "macroMolecule", props: { structure: "one", shadow: true } })
        const lines = ops.map((op) => ("transform" in op ? op.transform?.shadow : undefined))
        expect(lines).toEqual([true, false, true, false])
        for (const op of ops) expect("material" in op && op.material).not.toHaveProperty("castShadow")
    })

    it("draws nothing for a structure that is not there", () => {
        expect(drawn({ id: "m", type: "macroMolecule", props: { structure: "nope" } }).ops).toHaveLength(0)
    })

    it("keeps lying as the structure it came from once a change is done", () => {
        const step: Step = { type: "morphTo", targetId: "m", args: { structure: "two" } }
        const row: Row = { id: "m", type: "macroMolecule", props: { structure: "one" } }
        const midway = drawn(row, [step], 0.5).node as unknown as { structure: unknown }
        expect(midway.structure).toEqual({ source: "two", like: "one", blend: { from: "one", t: 0.5 } })
        const done = drawn(row, [step], 2).node as unknown as { structure: unknown }
        expect(done.structure).toEqual({ source: "two", like: "one" })
    })

    it("draws a small molecule as balls and sticks", () => {
        expect(drawn({ id: "c", type: "smallMolecule", props: { molecule: "form", stroke: [] } }).ops).toHaveLength(2)
    })

    it("draws a helix from letters, and nothing from fewer than two", () => {
        expect(drawn({ id: "h", type: "dnaHelix", props: { sequence: "ATGC", stroke: [] } }).ops).toHaveLength(2)
        expect(drawn({ id: "h", type: "dnaHelix", props: { sequence: "A" } }).ops).toHaveLength(0)
        expect(readSequence(" atg-c 10\nNNu")).toBe("ATGCNNU")
    })

    it.each([
        ["macroMolecule", { structure: "one" }],
        ["smallMolecule", { molecule: "form" }],
        ["dnaHelix", { sequence: "ATGC" }],
    ])("lays a finish on all of %s", (type, props) => {
        const finish = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }" }
        const programs = (more: object) =>
            drawn({ id: "n", type, props: { ...props, ...more } }).ops.map((op) => (op as unknown as { material: { source: string } }).material.source)
        const plain = programs({})
        const laid = programs({ finish })
        expect(plain.some((source) => source.includes("fn finish("))).toBe(false)
        expect(laid).toHaveLength(plain.length)
        expect(laid.every((source) => source.includes("fn finish("))).toBe(true)
    })
})
