import { describe, expect, it } from "vitest"
import { fillOps, Text, type ThemeTokens } from "@motionscript/sdk"
import { withTheme } from "@motionscript/core"

import { attachAt, layOut } from "../tests/harness"
import { BarChart } from "../bar-chart"
import { ChartBars } from "../bar-chart/chart-bars"
import { ChartCanvas } from "./chart-canvas"
import { VerticalAxis } from "./vertical-axis"
import { descendants, partOf, partsOf } from "./tests/parts"

const BOX = { width: 760, height: 460 }
const ROWS = [
  { m: "Jan", a: 10, b: 20 },
  { m: "Feb", a: 30, b: 10 },
]

const THEME: ThemeTokens = {
  colors: { surface: "#101820", rule: "#334455", "series-1": "#ff0000", muted: "#00ff00" },
  typography: { label: { fontFamily: "Theme Sans", letterSpacing: 2, fontSize: 99 } },
}

function bar(theme?: ThemeTokens): BarChart {
  return withTheme(theme, () => {
    const node = attachAt(new BarChart({ ...BOX, data: ROWS, categoryField: "m", series: [{ field: "a" }, { field: "b" }] } as never))
    layOut(node, BOX)
    return node
  })
}

const solid = (color: string) => fillOps.resolve(color)

describe("a chart under a theme", () => {
  it("takes the plot from surface, the grid from rule and the first series from series-1", () => {
    const node = bar(THEME)
    const plot = partOf(node, ChartCanvas)!
    expect(plot.fill).toEqual(solid("#101820"))
    expect(plot.yGridStroke[0].fill).toEqual(solid("#334455"))
    const [first, second] = partsOf(node, ChartBars)
    expect(first.fill).toEqual(solid("#ff0000"))
    // A series the theme does not colour keeps the kit's own.
    expect(second.fill).toEqual(solid("#2fbf8f"))
  })

  it("sets axis markers in muted and in the theme's label style, the kit's own sizes kept", () => {
    const marker = descendants(partOf(bar(THEME), VerticalAxis)!).find((n) => n instanceof Text.node) as unknown as Record<string, unknown>
    expect(marker.fill).toEqual(solid("#00ff00"))
    expect(marker.variant).toBe("label")
    expect(marker.fontFamily).toBe("Theme Sans")
    expect(marker.letterSpacing).toBe(2)
    expect(marker.fontSize).not.toBe(99)
  })

  it("renders as it always has with no theme", () => {
    const node = bar()
    const plot = partOf(node, ChartCanvas)!
    expect(plot.fill).toEqual(solid("transparent"))
    expect(plot.yGridStroke[0].fill).toEqual(solid("white/15"))
    expect(partsOf(node, ChartBars).map((b) => b.fill)).toEqual([solid("#4f8cff"), solid("#2fbf8f")])
  })
})
