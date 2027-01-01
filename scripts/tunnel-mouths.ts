import type { Edge, Graph } from '../src/core/graph.ts'
import { CAR_HALF } from '../src/core/outline.ts'
import { cellsToLevel, levelRoads } from './level-roads.ts'
import { smoothWalls } from './smooth-walls.ts'
import { bridgeEnds, cellsNear } from './bridge-ends.ts'
import { SHARP_SIZE, SPLIT, Terrain, type HeightMeta } from '../src/core/terrain.ts'

/** Ground this close to a tunnel mouth is sharp */
const RADIUS = 60
/** Width of the ring where sharp ground fades into the normal grid */
const FADE = 20
/** Further away, sharp ground is used where the normal grid puts the road itself off by more than this. That is mostly beside retaining walls. */
const BLURRED = 0.6
/** The detailed ground is loaded for roads up to this far from a mouth. By then a road out of a tunnel is level with the street beside it. */
const REACH = 150
/**
 * Where a road would get steeper by more than this, the detailed ground shows something else, like a pit below a bridge the map does not have.
 * Its middle is also lower by more than this many metres. A street right on top of a wall is not.
 */
const ROUGHER = 0.25
const PIT = 1
/** The flat part reaches this far past the edge of the road, so the slope doesn't cut into the glow along it */
const MARGIN = 5.6
/** Further out there is no edge of a bank to hide it, and a wide one would be a ditch below the street next to it */
const NARROW = 2.5
/** It gets narrower between these distances from the mouth */
const WIDE_TO = 10
const NARROW_FROM = 20
/** The cut ends bit by bit over this distance, or the slope beside the road would jump */
const RUN_OUT = 16
/** Length of road in front of a mouth that gets checked for a false climb */
const APPROACH = 40
/** Steepest climb towards a mouth that is still believed */
const STEEPEST = 0.04
/** The cut goes this far into the tunnel, so the nose of the car never touches the slope above */
const INTO = 6
/** Between the kerbs, and this far past them, the ground never stays above the road. Points of the grid are 2 m apart, and the ground between them is mixed. */
const CLEAR = 2.9
/** Ground above an underpass is at least this far above its road. Lower spots are pits, where the scan fell through to the road. */
const ROOF = 3.2
/** The sides of a pit go up to about here */
const RIM = 4.8
/** Only underpasses up to this length, and only if no more than this share of their roof is missing */
const UNDERPASS = 90
const MISSING = 0.65
/** The roof of an underpass starts this far behind its mouth. Closer the scan only has the slope up to it. */
const ROOF_FROM = 4
/** A pit can reach this far past the kerbs of the underpass */
const PIT_SIDE = 3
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

/** Nodes of the roads that lead into tunnels. The ground there is cut down to them. */
export function approachNodes(g: Graph, mouths: Mouth[]): Set<number> {
  return new Set(mouths.flatMap((m) => [m.node, ...[...approach(g, g.terrain, m).keys()].flatMap((e) => [e.a, e.b])]))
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

/** Grid cells [column, row] on and beside the roads around the mouths, where detailed ground can matter. */
export function cellsOnRoads(g: Graph, mouths: Mouth[]): [number, number][] {
  const m = g.terrain.meta, out = new Map<number, [number, number]>()
  for (const p of mouths) for (const e of g.near(p.x, p.z, REACH)) {
    if (e.tunnel || e.bridge) continue
    for (let s = 0; s <= e.len; s += m.dx / 2) {
      const q = g.pointAt(e, s)
      if (Math.hypot(q.x - p.x, q.z - p.z) > REACH) continue
      const i = Math.floor((q.x - m.x0) / m.dx), j = Math.floor((q.z - m.z0) / m.dz)
      for (let b = Math.max(0, j - 2); b <= Math.min(m.h - 2, j + 2); b++) for (let a = Math.max(0, i - 2); a <= Math.min(m.w - 2, i + 2); a++) out.set(b * m.w + a, [a, b])
    }
  }
  return [...out.values()]
}

/** Cells on roads where the normal grid blurs the ground, with one more cell all around. Only where `sharp` knows the detailed ground. */
function blurredCells(g: Graph, sharp: (gi: number, gj: number) => number | null): Map<number, [number, number]> {
  const { terrain } = g, m = terrain.meta, blurred = new Set<number>(), wrong = new Set<number>()
  const fineAt = (x: number, z: number) => {
    const u = ((x - m.x0) / m.dx) * SPLIT, v = ((z - m.z0) / m.dz) * SPLIT, i = Math.floor(u), j = Math.floor(v)
    const [a, b, c, d] = [sharp(i, j), sharp(i + 1, j), sharp(i, j + 1), sharp(i + 1, j + 1)]
    return a == null || b == null || c == null || d == null ? terrain.at(x, z) : (a * (1 - u + i) + b * (u - i)) * (1 - v + j) + (c * (1 - u + i) + d * (u - i)) * (v - j)
  }
  for (const e of g.edges) {
    if (e.tunnel || e.bridge) continue
    for (let s = 0; s <= e.len; s += 3) {
      const p = g.pointAt(e, s), i = Math.floor((p.x - m.x0) / m.dx), j = Math.floor((p.z - m.z0) / m.dz)
      if (sharp(i * SPLIT, j * SPLIT) === null) continue
      // Across and along the lanes
      const steep = (at: (x: number, z: number) => number, x: number, z: number) => Math.abs(at(p.x + x, p.z + z) - at(p.x - x, p.z - z)) / 2 / Math.hypot(x, z)
      const rougher = fineAt(p.x, p.z) < terrain.at(p.x, p.z) - PIT && [[-p.tz * 1.5, p.tx * 1.5], [p.tx * 3, p.tz * 3]].some(([x, z]) => {
        const now = steep(fineAt, x!, z!)
        return now > ROUGHER && now > steep((a, b) => terrain.at(a, b), x!, z!) + ROUGHER
      })
      if (rougher) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) wrong.add((j + b) * m.w + i + a)
      for (let o = -g.room(e, s, -1); o <= g.room(e, s, 1); o += 1) {
        const x = p.x - p.tz * o, z = p.z + p.tx * o
        if (Math.abs(fineAt(x, z) - terrain.at(x, z)) < BLURRED) continue
        const a = Math.floor((x - m.x0) / m.dx), b = Math.floor((z - m.z0) / m.dz)
        if (a > 0 && b > 0 && a < m.w - 2 && b < m.h - 2) blurred.add(b * m.w + a)
      }
    }
  }
  const out = new Map<number, [number, number]>()
  for (const k of blurred) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) out.set(k + b * m.w + a, [(k % m.w) + a, Math.floor(k / m.w) + b])
  for (const k of wrong) out.delete(k)
  return out
}

/** Points of sharp cells that are not about level. The others cannot be next to a wall. */
function steepPoints(t: Terrain): number[] {
  const { w, h, sharp = 0, banks = 0, fine = 10 } = t.meta, out = new Set<number>()
  for (let c = 0; c < sharp + banks; c++) {
    const o = w * h + c * SHARP_SIZE, i = t.data[o]!, j = t.data[o + 1]!, cell = t.data.subarray(o + 2, o + SHARP_SIZE)
    if (Math.max(...cell) - Math.min(...cell) < 0.5 * fine) continue
    for (let b = 0; b <= SPLIT; b++) for (let a = 0; a <= SPLIT; a++) out.add((j * SPLIT + b) * w * SPLIT + i * SPLIT + a)
  }
  return [...out]
}

/** Steps per metre. Heights in Prague go up to about 400 m, and the file has room for 32767 steps. */
const FINE = 50

/**
 * Adds sharp cells around the tunnel mouths, on roads next to retaining walls, and where streets are raised to meet a bridge. `sharp` gives the detailed height
 * for a corner of the fine grid (column and row, `SPLIT` per normal cell), or
 * null where the source has a hole. `decks` has measured heights of bridge ends by node.
 * `settled` gives the graph on the ground so far, with kerbs that fit. First for making the lanes flat, then for the walls beside them.
 */
export function sharpenMouths(g: Graph, grid: Int16Array, mouths: Mouth[], sharp: (gi: number, gj: number) => number | null, decks?: Map<number, number>, settled: (t: Terrain, flat: boolean) => Graph = () => g): Terrain {
  const { terrain: coarse } = g, meta = coarse.meta
  const cells = cellsAround(mouths, meta), columns = meta.w * SPLIT
  const close = new Set(cells.map(([i, j]) => j * meta.w + i)), blurred = blurredCells(g, sharp)
  for (const [k, c] of blurred) if (!close.has(k)) cells.push(c)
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
    // The outer border of these cells stays on the normal grid, or there would be a step.
    const inner = [-1, 0].every((b) => [-1, 0].every((a) => blurred.has(Math.floor((gj + b) / SPLIT) * meta.w + Math.floor((gi + a) / SPLIT))))
    const t = inner ? 1 : Math.min(1, Math.max(0, (RADIUS - near) / FADE))
    heights.set(k, smooth + (fine - smooth) * t)
  }
  const pack = (banks: [number, number][] = [], old = heights) => {
    const data = new Int16Array(grid.length + (cells.length + banks.length) * SHARP_SIZE)
    data.set(grid)
    const put = (n: number, [i, j]: [number, number], from: Map<number, number>) =>
      data.set([i, j, ...corners(i, j).map((k) => Math.round(from.get(k)! * FINE))], grid.length + n * SHARP_SIZE)
    cells.forEach((c, n) => put(n, c, heights))
    banks.forEach((c, n) => put(cells.length + n, c, old))
    return new Terrain({ ...meta, sharp: cells.length, fine: FINE, ...(banks.length && { banks: banks.length }) }, data)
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
    // The map starts a tunnel a few metres before its portal. Up to there the road is as wide as the tunnel.
    const tunnels = g.byNode[m.node]!.map((id) => g.edges[id]!).filter((e) => e.tunnel), at = Math.min(...m.roads.map((e) => levels.get(e)!(e.a === m.node ? 0 : e.len)))
    const lines: [Edge, (along: number) => number][] = [...levels, ...tunnels.map((e): [Edge, () => number] => [e, () => at])]
    const others = g.near(m.x, m.z, APPROACH + 20).filter((e) => !e.tunnel && !e.bridge && !levels.has(e))
    for (const [k, old] of heights) {
      const { x, z } = place(k)
      if (Math.hypot(x - m.x, z - m.z) > APPROACH + 15) continue
      if (into.every(([ox, oz]) => (x - m.x) * ox + (z - m.z) * oz < -INTO)) continue
      // The closest road decides, so a low one does not spill into its neighbour.
      let level = Infinity, closest = Infinity, past = Infinity
      const away = Math.hypot(x - m.x, z - m.z)
      const margin = MARGIN + (NARROW - MARGIN) * Math.min(1, Math.max(0, (away - WIDE_TO) / (NARROW_FROM - WIDE_TO)))
      for (const [e, line] of lines) {
        const p = g.project(e, x, z)
        // Not beside the tunnel in front of its mouth, where its end is round.
        if (e.tunnel && (p.along < 0.01 || p.along > e.len - 0.01)) continue
        // A little wider than the car can get, so the slope starts behind the wall.
        if (p.d >= closest || p.d > g.room(e, p.along, p.side) + CAR_HALF + margin) continue
        const l = line(p.along)
        if (l === Infinity) continue
        closest = p.d
        level = l
        past = p.d - g.room(e, p.along, p.side) - CAR_HALF
        // Only beside the road. The road itself keeps its level up to the end.
        const beside = Math.min(1, Math.max(0, past)), late = Math.min(1, Math.max(0, (away - APPROACH + RUN_OUT) / RUN_OUT))
        if (old > l) level += (old - l) * beside * late
      }
      if (level >= old) continue
      // Do not dig into another road that runs above. The middle of our own road
      // still goes through, because some mouths are mapped right under that road.
      const above = closest > 2.2 && past > CLEAR && others.some((o) => {
        const p = g.project(o, x, z)
        return p.d < o.half + 0.3 && levelOf(o, p.along, p.x, p.z) > level + 2
      })
      if (!above) heights.set(k, level)
    }
  }
  const pits = fillPits(g, heights, uncut, place, pack(), columns)
  if (pits.length) console.log(`filled pits above ${pits.length} underpasses: ${pits.map((e) => e.name ?? e.id).join(', ')}`)
  // Keep the old ground wherever a cut went deep, and a little around it.
  const deep = new Set<number>()
  for (const [i, j] of cells) if (corners(i, j).some((k) => uncut.get(k)! - heights.get(k)! > DEEP))
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) deep.add((j + b) * meta.w + i + a)
  const kept = cells.filter(([i, j]) => deep.has(j * meta.w + i))

  // At last the lanes, when the ground around them is known.
  const soFar = pack(kept, uncut), moved = levelRoads(settled(soFar, false), soFar, meta), sharpNow = new Set(cells.map(([i, j]) => j * meta.w + i))
  const change = cellsToLevel(moved, (x, z) => soFar.at(x, z), meta)
  for (const [k, [i, j]] of change) {
    if (sharpNow.has(k)) continue
    sharpNow.add(k)
    cells.push([i, j])
    for (const c of corners(i, j)) if (!heights.has(c)) { const { x, z } = place(c); heights.set(c, coarse.at(x, z)) }
  }
  // A point next to a cell of the normal grid has to stay, or there would be a step.
  const inside = (k: number) => [-1, 0].every((b) => [-1, 0].every((a) => sharpNow.has(Math.floor((Math.floor(k / columns) + b) / SPLIT) * meta.w + Math.floor(((k % columns) + a) / SPLIT))))
  for (const [k, h] of moved) {
    if (!inside(k)) continue
    const before = heights.get(k)!, top = uncut.get(k)
    heights.set(k, h)
    if (top !== undefined) uncut.set(k, Math.abs(top - before) < 0.05 ? h : Math.max(top, h))
  }
  console.log(`${change.size} cells changed to make lanes flat`)

  const flat = pack(kept, uncut), beside = settled(flat, true), free = steepPoints(flat).filter(inside)
  const walls = smoothWalls(beside, meta, free, (x, z) => flat.at(x, z))
  // The ground hanging over a road into a tunnel has the same teeth.
  const hanging = free.filter((k) => Math.abs((uncut.get(k) ?? heights.get(k)!) - heights.get(k)!) > 0.05)
  const over = smoothWalls(beside, meta, hanging, (x, z) => flat.bank(x, z) ?? flat.at(x, z), false)
  const hangs = new Set(hanging)
  for (const [k, h] of walls) { heights.set(k, h); if (uncut.has(k) && !hangs.has(k)) uncut.set(k, h) }
  for (const k of hanging) uncut.set(k, Math.max(over.get(k) ?? uncut.get(k)!, heights.get(k)!))
  console.log(`${walls.size} points on walls smoothed`)
  return pack(kept, uncut)
}

/**
 * The scan leaves out bridges. Where one crosses an underpass it shows the road
 * below, as a pit in the middle of the square on top. Closes those with the
 * ground around them. `heights` and `uncut` are changed.
 */
function fillPits(g: Graph, heights: Map<number, number>, uncut: Map<number, number>, place: (k: number) => { x: number; z: number }, ground: Terrain, columns: number): Edge[] {
  const filled: Edge[] = []
  const mouth = (n: number) => g.byNode[n]!.some((id) => !g.edges[id]!.tunnel && !g.edges[id]!.bridge)
  for (const e of g.edges) {
    if (!e.tunnel || e.len > UNDERPASS || !mouth(e.a) || !mouth(e.b)) continue
    const a = ground.at(g.nodeX[e.a]!, g.nodeZ[e.a]!), b = ground.at(g.nodeX[e.b]!, g.nodeZ[e.b]!)
    /** Metres above the road of the underpass, for every spot on its roof */
    const level = new Map<number, number>(), pit = new Set<number>(), cut = new Set<number>()
    // Above the cuts at both ends only the ground from before is roof.
    const roof = (k: number) => (cut.has(k) ? uncut : heights).get(k)!
    for (const k of heights.keys()) {
      const { x, z } = place(k), p = g.project(e, x, z)
      const into = Math.min(p.along, e.len - p.along)
      if (into < ROOF_FROM || p.d > g.room(e, p.along, p.side) + CAR_HALF + PIT_SIDE) continue
      const road = a + (b - a) * (p.along / e.len)
      level.set(k, road)
      if (into < INTO + 2) cut.add(k)
      if (roof(k) < road + ROOF) pit.add(k)
    }
    if (!pit.size || pit.size > level.size * MISSING) continue
    const beside = (k: number) => [k - 1, k + 1, k - columns, k + columns]
    // Its sides belong to it too.
    for (let i = 0; i < 3; i++) for (const k of [...pit]) for (const q of beside(k)) if (level.has(q) && roof(q) < level.get(q)! + RIM) pit.add(q)
    // Like a cloth stretched over it. Low ground past the sides, like a river bank, does not pull it down.
    const rim = new Set([...pit].flatMap((k) => beside(k).filter((q) => !pit.has(q) && heights.has(q) && roof(q) > (level.get(q) ?? level.get(k)!) + ROOF)))
    if (!rim.size) continue
    const mean = [...rim].reduce((sum, q) => sum + roof(q), 0) / rim.size, now = new Map([...pit].map((k) => [k, mean]))
    for (let i = 0; i < 400; i++) for (const k of pit) {
      const around = beside(k).flatMap((q) => now.get(q) ?? (rim.has(q) ? roof(q) : []))
      if (around.length) now.set(k, around.reduce((sum, h) => sum + h, 0) / around.length)
    }
    for (const [k, h] of now) for (const list of cut.has(k) ? [uncut] : [heights, uncut]) list.set(k, Math.max(list.get(k)!, h))
    filled.push(e)
  }
  return filled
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
