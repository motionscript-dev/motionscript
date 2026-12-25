import { describe, expect, it } from "vitest"
import type { GraphicsOp, Node2D } from "@motionscript/sdk"

import { BarChart } from "../bar-chart"
import { LineChart } from "../line-chart"
import { PieChart } from "../pie-chart"
import { RadarChart } from "../radar-chart"
import { RadialChart } from "../radial-chart"
import { draw } from "./harness"

const data = [{ m: "a", v: 1, w: 2 }, { m: "b", v: 3, w: 1 }, { m: "c", v: 2, w: 2 }]
const series = [{ field: "v", label: "V" }, { field: "w", label: "W" }]
const finish = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }", ink: "#102030", paper: "#f0e0d0" }

const drawn = (node: unknown): GraphicsOp[][] => draw(node as Node2D, { width: 600, height: 400 }).ops()
const finished = (ops: GraphicsOp[][]) => ops.filter((op) => JSON.stringify(op).includes("fn finish("))

describe("a finish", () => {
  it.each<[string, (more: object) => unknown, number]>([
    ["every bar", (more) => new BarChart({ data, categoryField: "m", series, ...more }), 6],
    ["every area", (more) => new LineChart({ data, xField: "m", series, style: { area: "solid" }, ...more }), 2],
    ["every slice", (more) => new PieChart({ data, categoryField: "m", valueField: "v", ...more }), 3],
    ["every radar area", (more) => new RadarChart({ data, categoryField: "m", series, ...more }), 2],
    ["every ring", (more) => new RadialChart({ data, categoryField: "m", valueField: "v", ...more }), 3],
  ])("is laid on %s and on nothing else", (_, chart, marks) => {
    const plain = drawn(chart({}))
    const laid = drawn(chart({ finish }))
    expect(finished(plain)).toHaveLength(0)
    expect(finished(laid)).toHaveLength(marks)
    expect(laid).toHaveLength(plain.length)
  })

  it("outlines a bar in its ink, and leaves a bar with an outline its own", () => {
    const strokes = (more: object) =>
      drawn(new BarChart({ data, categoryField: "m", series, ...more })).filter((ops) => ops[0]?.kind === "rect" && ops.some((op) => op.kind === "stroke"))
    expect(strokes({ finish })).toHaveLength(0)
    expect(strokes({ finish: { ...finish, outline: 2 } })).toHaveLength(6)
    const own = strokes({ finish: { ...finish, outline: 2 }, style: { barStroke: { weight: 7, fill: "red" } } })
    expect(own).toHaveLength(6)
    expect(JSON.stringify(own[0])).toContain('"weight":7')
  })
})
