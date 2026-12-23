/** Which tiles an area takes. */

const RAD = Math.PI / 180
const EARTH = 40075016.68557849
const MAX_LATITUDE = 85.05112878

const worldX = (longitude) => longitude / 360 + 0.5
const worldY = (latitude) => {
  const s = Math.sin(Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * RAD)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}

/** The box `span` kilometres across around a place: west, south, east, north. */
export function boxAround([longitude, latitude], span) {
  const half = (span * 1000) / 2 / EARTH * 360
  const across = half / Math.cos(latitude * RAD)
  return [longitude - across, latitude - half, longitude + across, latitude + half]
}

/**
 * The tiles of a box at each zoom, and `around` more past every side. A camera flying in from far shows more than the
 * box: the margin is what it passes over, and is why a small box still reaches the whole world at the low zooms.
 */
export function tilesOf([west, south, east, north], [from, to], around) {
  const out = []
  for (let z = from; z <= to; z++) {
    const n = 2 ** z
    const [x0, x1] = [Math.floor(worldX(west) * n) - around, Math.ceil(worldX(east) * n) - 1 + around]
    const [y0, y1] = [Math.max(0, Math.floor(worldY(north) * n) - around), Math.min(n - 1, Math.ceil(worldY(south) * n) - 1 + around)]
    // Past a whole turn the columns repeat.
    for (let i = 0; i < Math.min(n, x1 - x0 + 1); i++) for (let y = y0; y <= y1; y++) out.push({ z, x: (((x0 + i) % n) + n) % n, y })
  }
  return out
}
