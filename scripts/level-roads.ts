import { type Edge, type Graph, type Projected } from '../src/core/graph.ts'
import { SPLIT, type HeightMeta, type Terrain } from '../src/core/terrain.ts'

/**
 * The height data knows nothing about roads. It smears hillsides and retaining
 * walls over the lanes, and then a street seems to lean to one side. Real lanes
 * are flat across. So every street gets one height per spot along it, worked out
 * from all the ground across it, and the ground there is moved to that.
 */

/** Streets lean at most this much to one side, as a slope */
const MOST_TILT = 0.03
/** Distance between two spots with a known height along a street */
const STEP = 2
/** The ground is read this far apart across a street */
const ACROSS = 0.75
/** Bumps along a street shorter than about this are noise */
const SMOOTH = 8
/** Streets meet at the same height, and get there within this distance */
const MEET = 15
/** Ends of streets further apart than this in height do not really meet */
const APART = 1.5
/** The flat part goes this far past the kerb, because the ground between two points of the grid is mixed from both */
const MARGIN = 2.9
/** Ground that is off by less than this stays as it is */
const ENOUGH = 0.08
/** Around a junction, this far past the widest road, the ground goes smoothly from street to street */
const JUNCTION = 6
/** Rounds of smoothing there */
const ROUNDS = 120

interface Level { height: Float64Array; tilt: Float64Array }

/** Gives the new height for points of the fine grid, by `row * columns + column`. `terrain` is the ground so far. */
export function levelRoads(g: Graph, terrain: Terrain, meta: HeightMeta): Map<number, number> {
  const columns = meta.w * SPLIT, dx = meta.dx / SPLIT, dz = meta.dz / SPLIT
  const street = (e: Edge) => !e.tunnel && !e.bridge
  /** Same choice as `onTop` of the graph */
  const onBank = (own: number, x: number, z: number) => {
    const h = terrain.at(x, z), b = terrain.bank(x, z)
    return b !== null && b > h && Math.abs(b - own) < Math.abs(h - own)
  }
  const read = (own: number, x: number, z: number) => (onBank(own, x, z) ? terrain.bank(x, z)! : terrain.at(x, z))

  const levels = new Map<Edge, Level>()
  for (const e of g.edges) if (street(e)) levels.set(e, profile(g, e, read, terrain))
  meet(g, levels)

  const want = (e: Edge, p: Projected, x: number, z: number): number => {
    const { height, tilt } = levels.get(e)!, n = height.length - 1, u = e.len ? (p.along / e.len) * n : 0, i = Math.min(n - 1, Math.floor(u)), t = u - i
    const c = g.pointAt(e, p.along), o = (z - c.z) * c.tx - (x - c.x) * c.tz
    const mix = (a: Float64Array) => a[i]! + (a[i + 1]! - a[i]!) * t
    return mix(height) + mix(tilt) * Math.max(-12, Math.min(12, o))
  }

  // Only points close to streets, and every one just once.
  const near = new Set<number>()
  for (const e of levels.keys()) for (let s = 0; s <= e.len + 1; s++) {
    const p = g.pointAt(e, Math.min(s, e.len)), r = Math.max(g.brink(e, s, -1), g.brink(e, s, 1)) + MARGIN
    for (let o = -r; o <= r + 1; o++) for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const i = Math.floor((p.x - p.tz * o - meta.x0) / dx) + a, j = Math.floor((p.z + p.tx * o - meta.z0) / dz) + b
      if (i > SPLIT && j > SPLIT && i < (meta.w - 2) * SPLIT && j < (meta.h - 2) * SPLIT) near.add(j * columns + i)
    }
  }
  const all = new Map<number, number>(), mixed = new Set<number>()
  for (const k of near) {
    const x = meta.x0 + (k % columns) * dx, z = meta.z0 + Math.floor(k / columns) * dz
    const found: { e: Edge; f: number; h: number }[] = []
    const around = g.near(x, z, 16)
    // Past the end of a street the ground belongs to the bridge or tunnel that goes on there.
    const goesOn = around.some((e) => { const p = street(e) ? null : g.project(e, x, z); return p && p.along > 0.01 && p.along < e.len - 0.01 && p.d < g.brink(e, p.along, p.side) + MARGIN })
    for (const e of around) {
      if (!street(e)) continue
      const p = g.project(e, x, z), f = p.d - g.kerb(e, p, x, z)
      if (goesOn && (p.along < 0.01 || p.along > e.len - 0.01)) continue
      if (f < MARGIN) found.push({ e, f, h: want(e, p, x, z) })
    }
    if (!found.length) continue
    found.sort((a, b) => a.f - b.f)
    // Where streets cross, the ground goes over from one to the other.
    // One on another level, or a spot past the kerb, only belongs to the closest.
    const first = found[0]!
    let sum = 0, weight = 0, used = 0
    for (const { f, h } of found) {
      if (Math.abs(h - first.h) > APART || (f > 0 && f > first.f)) continue
      const w = f > 0 ? 1 : (0.2 - f) ** 2
      sum += h * w; weight += w; used++
    }
    all.set(k, sum / weight)
    if (used > 1) mixed.add(k)
  }
  g.byNode.forEach((ids, n) => {
    const streets = ids.map((id) => g.edges[id]!).filter(street)
    if (ids.length < 3 || !streets.length) return
    const r = JUNCTION + Math.max(...streets.flatMap((e) => [-1, 1].map((s) => g.brink(e, e.a === n ? 0 : e.len, s))))
    const x = g.nodeX[n]!, z = g.nodeZ[n]!
    for (let j = Math.ceil((z - r - meta.z0) / dz); j <= (z + r - meta.z0) / dz; j++) for (let i = Math.ceil((x - r - meta.x0) / dx); i <= (x + r - meta.x0) / dx; i++)
      if (all.has(j * columns + i) && Math.hypot(meta.x0 + i * dx - x, meta.z0 + j * dz - z) < r) mixed.add(j * columns + i)
  })
  // Every point there goes to the middle of its neighbours, until it is as even as the streets around allow.
  const keys = [...all.keys()], height = Float64Array.from(all.values()), at = new Map(keys.map((k, i) => [k, i]))
  // Four places per point, -1 where there is no neighbour
  const spots: number[] = [], links: number[] = []
  for (const k of mixed) {
    const own = at.get(k)!, beside = [k - 1, k + 1, k - columns, k + columns].map((o) => at.get(o) ?? -1).map((o) => (o >= 0 && Math.abs(height[o]! - height[own]!) < APART ? o : -1))
    if (beside.filter((o) => o >= 0).length < 2) continue
    spots.push(own); links.push(...beside)
  }
  const spot = Int32Array.from(spots), link = Int32Array.from(links)
  for (let round = 0; round < ROUNDS; round++) for (let i = 0; i < spot.length; i++) {
    let sum = 0, count = 0
    for (let n = i * 4; n < i * 4 + 4; n++) if (link[n]! >= 0) { sum += height[link[n]!]!; count++ }
    height[spot[i]!] = sum / count
  }
  keys.forEach((k, i) => all.set(k, height[i]!))
  // Where a street runs above a road into a tunnel, the road below decides. The
  // ground hanging over it is only for show, and its edge is shaped by `Banks`.
  for (const [k, h] of all) if (onBank(h, meta.x0 + (k % columns) * dx, meta.z0 + Math.floor(k / columns) * dz)) all.delete(k)
  return all
}

/** Height and tilt of a street, every `STEP` metres or so. */
function profile(g: Graph, e: Edge, read: (own: number, x: number, z: number) => number, terrain: Terrain): Level {
  const n = Math.max(1, Math.ceil(e.len / STEP)), height = new Float64Array(n + 1), tilt = new Float64Array(n + 1)
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * e.len, p = g.pointAt(e, s), own = terrain.at(p.x, p.z), left = g.brink(e, s, -1), right = g.brink(e, s, 1)
    const count = Math.max(2, Math.ceil((left + right) / ACROSS)), at: [number, number][] = []
    for (let j = 0; j <= count; j++) {
      const o = -left + (j / count) * (left + right)
      at.push([o, read(own, p.x - p.tz * o, p.z + p.tx * o)])
    }
    // The slope most pairs of spots agree on. A wall on one side does not change it.
    const slopes: number[] = []
    for (let a = 0; a < at.length; a++) for (let b = a + 2; b < at.length; b++) slopes.push((at[b]![1] - at[a]![1]) / (at[b]![0] - at[a]![0]))
    const lean = tilt[i] = Math.max(-MOST_TILT, Math.min(MOST_TILT, middle(slopes)))
    height[i] = middle(at.map(([o, h]) => h - lean * o))
  }
  const reach = Math.round(SMOOTH / STEP), soft = (a: Float64Array) => a.map((_, i) => {
    let sum = 0, weight = 0
    // The same number of spots on both sides, or the ends of a street on a hill would move.
    const r = Math.min(reach, i, n - i)
    for (let d = -r; d <= r; d++) { const w = r + 1 - Math.abs(d); sum += a[i + d]! * w; weight += w }
    return sum / weight
  })
  return { height: soft(height), tilt: soft(tilt) }
}

/** Brings the ends of streets that meet to one height. */
function meet(g: Graph, levels: Map<Edge, Level>): void {
  const change = new Map<Edge, [number, number]>([...levels.keys()].map((e) => [e, [0, 0]]))
  g.byNode.forEach((ids, n) => {
    const ends = ids.flatMap((id) => { const e = g.edges[id]!, l = levels.get(e); return l ? [{ e, end: e.a === n ? 0 : 1, h: l.height[e.a === n ? 0 : l.height.length - 1]! }] : [] })
    if (ends.length < 2) return
    const typical = middle(ends.map((v) => v.h)), close = ends.filter((v) => Math.abs(v.h - typical) < APART)
    const h = close.reduce((sum, v) => sum + v.h, 0) / close.length
    for (const v of close) change.get(v.e)![v.end] = h - v.h
  })
  for (const [e, [a, b]] of change) {
    const { height, tilt } = levels.get(e)!, n = height.length - 1, over = Math.min(MEET, e.len) || 1
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * e.len, k = Math.max(0, 1 - s / over), m = Math.max(0, 1 - (e.len - s) / over)
      height[i]! += a * k + b * m
      // At the very end other streets come in from the side.
      if (g.byNode[e.a]!.length > 2) tilt[i]! *= 1 - k
      if (g.byNode[e.b]!.length > 2) tilt[i]! *= 1 - m
    }
  }
}

function middle(v: number[]): number {
  v.sort((a, b) => a - b)
  return (v[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2
}

/** Cells [column, row] where the ground has to change, by what it is now. */
export function cellsToLevel(moved: Map<number, number>, now: (x: number, z: number) => number, meta: HeightMeta): Map<number, [number, number]> {
  const columns = meta.w * SPLIT, out = new Map<number, [number, number]>()
  for (const [k, h] of moved) {
    const gi = k % columns, gj = Math.floor(k / columns)
    if (Math.abs(now(meta.x0 + (gi / SPLIT) * meta.dx, meta.z0 + (gj / SPLIT) * meta.dz) - h) < ENOUGH) continue
    for (const b of [-1, 0]) for (const a of [-1, 0]) { const i = Math.floor((gi + a) / SPLIT), j = Math.floor((gj + b) / SPLIT); out.set(j * meta.w + i, [i, j]) }
  }
  return out
}
