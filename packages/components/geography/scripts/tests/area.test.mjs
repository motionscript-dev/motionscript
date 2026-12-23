import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { boxAround, tilesOf } from "../lib/area.mjs"

const BOSTON = [-71.064, 42.3555]

describe("boxAround", () => {
  test("is as many kilometres across as asked, both ways, at any latitude", () => {
    for (const place of [BOSTON, [18.95, 69.65], [103.8, 0]]) {
      const [west, south, east, north] = boxAround(place, 18)
      const degree = 40075.01668557849 / 360
      assert.ok(Math.abs((north - south) * degree - 18) < 1e-6)
      assert.ok(Math.abs((east - west) * degree * Math.cos((place[1] * Math.PI) / 180) - 18) < 1e-6)
    }
  })
})

describe("tilesOf", () => {
  const at = (tiles, zoom) => tiles.filter(({ z }) => z === zoom)

  test("covers the box, and a margin past every side of it", () => {
    const box = boxAround(BOSTON, 2)
    const inside = tilesOf(box, [14, 14], 0)
    const with3 = tilesOf(box, [14, 14], 3)
    assert.ok(inside.some(({ x, y }) => x === 4957 && y === 6059))
    const width = (tiles) => new Set(tiles.map(({ x }) => x)).size
    assert.equal(width(with3), width(inside) + 6)
  })

  test("takes the whole world at the low zooms, each tile once", () => {
    const tiles = tilesOf(boxAround(BOSTON, 18), [0, 2], 3)
    assert.deepEqual([at(tiles, 0).length, at(tiles, 1).length, at(tiles, 2).length], [1, 4, 16])
    assert.equal(new Set(tiles.map(({ z, x, y }) => `${z}/${x}/${y}`)).size, tiles.length)
  })

  test("goes on round the world past the date line, and stops at the poles", () => {
    const xs = at(tilesOf([179.9, -1, 180, 1], [6, 6], 2), 6).map(({ x }) => x)
    assert.ok(xs.includes(63) && xs.includes(0) && xs.includes(1))
    assert.ok(tilesOf([0, 84, 1, 85], [4, 4], 3).every(({ y }) => y >= 0 && y < 16))
  })
})
