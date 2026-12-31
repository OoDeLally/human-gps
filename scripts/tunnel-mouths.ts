import type { Edge, Graph } from '../src/core/graph.ts'
import { CAR_HALF } from '../src/core/outline.ts'
import { bridgeEnds, cellsNear } from './bridge-ends.ts'
import { SHARP_SIZE, SPLIT, Terrain, type HeightMeta } from '../src/core/terrain.ts'

/** Ground this close to a tunnel mouth is sharp */
const RADIUS = 60
/** Width of the ring where sharp ground fades into the normal grid */
const FADE = 20
/** The flat part reaches this far past the edge of the road, so the slope doesn't cut into the glow along it */
const MARGIN = 5.6
/** Length of road in front of a mouth that gets checked for a false climb */
const APPROACH = 40
/** Steepest climb towards a mouth that is still believed */
const STEEPEST = 0.04
/** The cut goes this far into the tunnel, so the nose of the car never touches the slope above */
const INTO = 5
/** From this depth on, the ground above a cut is kept as well */
const DEEP = 2

export interface Mouth {
  node: number
  x: number
  z: number
  /** Normal road pieces that start here */
  roads: Edge[]
}

/** Every place where a tunnel meets a normal road. */
export function tunnelMouths(g: Graph): Mouth[] {
  return g.byNode.flatMap((ids, node) => {
    const all = ids.map((id) => g.edges[id]!)
    const roads = all.filter((e) => !e.tunnel && !e.bridge)
    return roads.length && all.some((e) => e.tunnel) ? [{ node, x: g.nodeX[node]!, z: g.nodeZ[node]!, roads }] : []
  })
}

/** Grid cells [column, row] around the mouths. */
export function cellsAround(mouths: Mouth[], m: HeightMeta): [number, number][] {
  const out = new Map<number, [number, number]>()
  for (const p of mouths) {
    const i0 = Math.floor((p.x - RADIUS - m.x0) / m.dx), i1 = Math.floor((p.x + RADIUS - m.x0) / m.dx)
    const j0 = Math.floor((p.z - RADIUS - m.z0) / m.dz), j1 = Math.floor((p.z + RADIUS - m.z0) / m.dz)
    for (let j = Math.max(0, j0); j <= Math.min(m.h - 2, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(m.w - 2, i1); i++) {
      const dx = p.x - Math.min(Math.max(p.x, m.x0 + i * m.dx), m.x0 + (i + 1) * m.dx)
      const dz = p.z - Math.min(Math.max(p.z, m.z0 + j * m.dz), m.z0 + (j + 1) * m.dz)
      if (Math.hypot(dx, dz) < RADIUS) out.set(j * m.w + i, [i, j])
    }
  }
  return [...out.values()]
}

/**
 * Adds sharp cells around the tunnel mouths, and where streets are raised to meet a bridge. `sharp` gives the detailed height
 * for a corner of the fine grid (column and row, `SPLIT` per normal cell), or
 * null where the source has a hole. `decks` has measured heights of bridge ends by node.
 */
export function sharpenMouths(g: Graph, grid: Int16Array, mouths: Mouth[], sharp: (gi: number, gj: number) => number | null, decks?: Map<number, number>): Terrain {
  const { terrain: coarse } = g, meta = coarse.meta
  const cells = cellsAround(mouths, meta), columns = meta.w * SPLIT
  const heights = new Map<number, number>()
  const place = (k: number) => {
    const gi = k % columns, gj = Math.floor(k / columns)
    return { gi, gj, x: meta.x0 + (gi / SPLIT) * meta.dx, z: meta.z0 + (gj / SPLIT) * meta.dz }
  }
  const corners = (i: number, j: number) => {
    const out: number[] = []
    for (let b = 0; b <= SPLIT; b++) for (let a = 0; a <= SPLIT; a++) out.push((j * SPLIT + b) * columns + i * SPLIT + a)
    return out
  }
  for (const [i, j] of cells) for (const k of corners(i, j)) {
    if (heights.has(k)) continue
    const { gi, gj, x, z } = place(k)
    const smooth = coarse.at(x, z), fine = sharp(gi, gj) ?? smooth
    const near = Math.min(...mouths.map((p) => Math.hypot(p.x - x, p.z - z)))
    const t = Math.min(1, Math.max(0, (RADIUS - near) / FADE))
    heights.set(k, smooth + (fine - smooth) * t)
  }
  const pack = (banks: [number, number][] = [], old = heights) => {
    const data = new Int16Array(grid.length + (cells.length + banks.length) * SHARP_SIZE)
    data.set(grid)
    const put = (n: number, [i, j]: [number, number], from: Map<number, number>) =>
      data.set([i, j, ...corners(i, j).map((k) => Math.round(from.get(k)! * 10))], grid.length + n * SHARP_SIZE)
    cells.forEach((c, n) => put(n, c, heights))
    banks.forEach((c, n) => put(cells.length + n, c, old))
    return new Terrain({ ...meta, sharp: cells.length, ...(banks.length && { banks: banks.length }) }, data)
  }

  // Bridges first, so a tunnel next to one is cut into the raised ground.
  const { spots, raise } = bridgeEnds(g, pack(), decks), sharpened = new Set(cells.map(([i, j]) => j * meta.w + i))
  const raised = new Map<number, number>()
  const extra = cellsNear(spots, meta), checked = new Set<number>()
  for (const [i, j] of extra) for (const k of corners(i, j)) {
    if (checked.has(k)) continue
    checked.add(k)
    const { x, z } = place(k), h = raise(x, z)
    if (h !== null && h > (heights.get(k) ?? coarse.at(x, z)) + 0.05) raised.set(k, h)
  }
  for (const [i, j] of extra) {
    if (!corners(i, j).some((k) => raised.has(k))) continue
    if (!sharpened.has(j * meta.w + i)) cells.push([i, j])
    for (const k of corners(i, j)) if (!heights.has(k)) { const { x, z } = place(k); heights.set(k, coarse.at(x, z)) }
  }
  for (const [k, h] of raised) heights.set(k, h)

  // The map puts a mouth a few metres off, often on the slope above the tunnel.
  // Cut the road into that slope at the level it has further out.
  const before = pack(), uncut = new Map(heights)
  const approaches = mouths.map((m) => approach(g, before, m))
  // Another road in front of a tunnel has the same false climb, so correct it before comparing.
  const levelOf = (e: Edge, along: number, x: number, z: number) =>
    Math.min(before.at(x, z), ...approaches.map((a) => a.get(e)?.(along) ?? Infinity))
  for (const [n, m] of mouths.entries()) {
    const levels = approaches[n]!
    const into = m.roads.map((e) => { const p = g.pointAt(e, e.a === m.node ? 0 : e.len), s = e.a === m.node ? 1 : -1; return [p.tx * s, p.tz * s] as const })
    const others = g.near(m.x, m.z, APPROACH + 20).filter((e) => !e.tunnel && !e.bridge && !levels.has(e))
    for (const [k, old] of heights) {
      const { x, z } = place(k)
      if (Math.hypot(x - m.x, z - m.z) > APPROACH + 15) continue
      if (into.every(([ox, oz]) => (x - m.x) * ox + (z - m.z) * oz < -INTO)) continue
      // The closest road decides, so a low one does not spill into its neighbour.
      let level = Infinity, closest = Infinity
      for (const [e, line] of levels) {
        const p = g.project(e, x, z)
        // A little wider than the car can get, so the slope starts behind the wall.
        if (p.d >= closest || p.d > g.room(e, p.along, p.side) + CAR_HALF + MARGIN) continue
        const l = line(p.along)
        if (l === Infinity) continue
        closest = p.d
        level = l
      }
      if (level >= old) continue
      // Do not dig into another road that runs above. The middle of our own road
      // still goes through, because some mouths are mapped right under that road.
      const above = closest > 2.2 && others.some((o) => {
        const p = g.project(o, x, z)
        return p.d < o.half + 0.3 && levelOf(o, p.along, p.x, p.z) > level + 2
      })
      if (!above) heights.set(k, level)
    }
  }
  // Keep the old ground wherever a cut went deep, and a little around it.
  const deep = new Set<number>()
  for (const [i, j] of cells) if (corners(i, j).some((k) => uncut.get(k)! - heights.get(k)! > DEEP))
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) deep.add((j + b) * meta.w + i + a)
  return pack(cells.filter(([i, j]) => deep.has(j * meta.w + i)), uncut)
}

/** Believable road level for every piece in front of a mouth, by distance along the piece. */
function approach(g: Graph, t: Terrain, m: Mouth): Map<Edge, (along: number) => number> {
  const levels = new Map<Edge, (along: number) => number>()
  // Walks outward, then comes back limiting the climb. Returns the level at the start.
  const walk = (e: Edge, from: number, done: number): number => {
    const forward = e.a === from, reach = Math.min(e.len, APPROACH - done), n = Math.max(1, Math.ceil(reach))
    const level = new Float64Array(n + 1)
    let goesOn = false
    levels.set(e, (along) => {
      const s = ((forward ? along : e.len - along) / reach) * n
      // Beyond the last checked spot the ground stays as it is.
      if (s > n || (s > n - 1e-6 && !goesOn)) return Infinity
      const i = Math.min(n - 1, Math.floor(s))
      return level[i]! + (level[i + 1]! - level[i]!) * (s - i)
    })
    let limit = Infinity
    if (reach === e.len) {
      const end = forward ? e.b : e.a
      for (const id of g.byNode[end]!) {
        const next = g.edges[id]!
        if (next.tunnel || next.bridge || levels.has(next) || done + e.len >= APPROACH) continue
        goesOn = true
        limit = Math.min(limit, walk(next, end, done + e.len))
      }
    }
    for (let i = n; i >= 0; i--) {
      const s = (i / n) * reach, p = g.pointAt(e, forward ? s : e.len - s)
      level[i] = limit = Math.min(t.at(p.x, p.z), limit)
      limit += (reach / n) * STEEPEST
    }
    return level[0]!
  }
  for (const e of m.roads) if (!levels.has(e)) walk(e, m.node, 0)
  return levels
}
