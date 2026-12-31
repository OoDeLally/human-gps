import type { Edge, Graph } from '../src/core/graph.ts'
import { CAR_HALF } from '../src/core/outline.ts'
import type { HeightMeta, Terrain } from '../src/core/terrain.ts'

/** The false dip in front of a bridge ends within this many metres */
const APPROACH = 24
/** A street falls at most this much towards a bridge, or as much as it does further out, up to the second number */
const STEEPEST = 0.015
const HILL = 0.12
/** The slope further out is measured over this many metres */
const AHEAD = 12
/** The raised ground is flat this far past the edge of the road, so the slope starts behind the glow along it */
const MARGIN = 5.6
/** A street climbs at most this much more to meet a measured deck */
const STEP_UP = 2.5
/** From there it falls this fast, for at most so many metres */
const BANK = 1
const BANK_WIDTH = 8
/** It reaches this far below the bridge, or the grid would pull the end of the street down */
const UNDER = 2.5
/** Streets this much further down keep their ground, except this close to the middle of the raised one */
const LOWER = 0.5
const OWN = 2
/** How straight a road has to go on to be the same street, as a cosine */
const STRAIGHT = 0.7

type Level = (along: number) => number

/**
 * The height data leaves bridges out, and smears the bank below them over the
 * end of the street. So the street seems to dip in front of the bridge. This
 * gives the level that the street really has there, taken from further out.
 * `decks` has the measured height of some bridge ends, and the street climbs to that.
 * The result says how high the ground should be at a spot, or null to keep it.
 */
export function bridgeEnds(g: Graph, t: Terrain, decks: Map<number, number> = new Map()): { spots: { x: number; z: number }[]; raise: (x: number, z: number) => number | null } {
  const levels = new Map<Edge, Level[]>(), spots: { x: number; z: number }[] = []
  /** Bridge ends by node, with the direction onto the bridge */
  const onto = new Map<number, [number, number][]>()
  const street = (e: Edge) => !e.bridge && !e.tunnel
  /** Direction of a piece away from one of its ends */
  const leaving = (e: Edge, n: number) => { const p = g.pointAt(e, e.a === n ? 0 : e.len), k = e.a === n ? 1 : -1; return [p.tx * k, p.tz * k] as [number, number] }
  const ground = (e: Edge, n: number, s: number) => { const p = g.pointAt(e, e.a === n ? s : e.len - s); return t.at(p.x, p.z) }

  /** Levels of everything beyond a node, for someone who arrives there going (dx, dz). Returns the level at the node. */
  const beyond = (n: number, dx: number, dz: number, done: number, seen: Set<Edge>, out: Map<Edge, Level>): number | null => {
    const next = g.byNode[n]!.map((id) => g.edges[id]!).filter((e) => street(e) && !seen.has(e))
    for (const e of next) seen.add(e)
    const all = next.map((e) => {
      const [x, z] = leaving(e, n), far = e.a === n ? e.b : e.a, reach = Math.min(e.len, APPROACH - done), steps = Math.max(1, Math.ceil(reach))
      const end = pastEnd(e, n, far, reach, done, seen, out)
      const level = new Float64Array(steps + 1)
      let limit = end.level
      for (let i = steps; i >= 0; i--) {
        level[i] = limit = Math.max(ground(e, n, (i / steps) * reach), limit)
        limit -= (reach / steps) * end.fall
      }
      return { e, level, reach, steps, cos: x * dx + z * dz }
    })
    if (!all.length) return null
    const ahead = all.reduce((a, b) => (b.cos > a.cos ? b : a))
    let top = ahead.cos > STRAIGHT ? ahead.level[0]! : Math.max(...all.map((a) => a.level[0]!))
    const deck = done ? undefined : decks.get(n)
    if (deck !== undefined && deck > top && deck < top + STEP_UP) top = deck
    for (const { e, level, reach, steps } of all) {
      // Side streets start at the level of the main one, and reach their own on the way.
      const off = top - level[0]!, over = Math.max(1, APPROACH - done)
      out.set(e, (along) => {
        const s = e.a === n ? along : e.len - along
        if (s > reach + 0.01) return -Infinity
        const at = Math.min(steps, (s / reach) * steps), i = Math.min(steps - 1, Math.floor(at)), k = Math.min(1, s / over)
        return level[i]! + (level[i + 1]! - level[i]!) * (at - i) + off * (1 - k * k * (3 - 2 * k))
      })
    }
    return top
  }
  const pastEnd = (e: Edge, n: number, far: number, reach: number, done: number, seen: Set<Edge>, out: Map<Edge, Level>) => {
    if (reach === e.len && done + e.len < APPROACH) {
      const [x, z] = leaving(e, far), level = beyond(far, -x, -z, done + e.len, seen, out)
      if (level !== null) return { level, fall: STEEPEST }
    }
    const here = ground(e, n, reach), on = Math.min(e.len, reach + AHEAD)
    const fall = on - reach > 4 ? (ground(e, n, on) - here) / (on - reach) : 0
    return { level: here, fall: Math.min(HILL, Math.max(STEEPEST, fall)) }
  }

  g.byNode.forEach((ids, n) => {
    const all = ids.map((id) => g.edges[id]!), bridges = all.filter((e) => e.bridge)
    if (!bridges.length || !all.some(street)) return
    const ways = bridges.map((e) => leaving(e, n))
    onto.set(n, ways)
    spots.push({ x: g.nodeX[n]!, z: g.nodeZ[n]! })
    const out = new Map<Edge, Level>()
    beyond(n, -ways[0]![0], -ways[0]![1], 0, new Set(), out)
    for (const [e, level] of out) levels.set(e, [...(levels.get(e) ?? []), level])
  })

  const raise = (x: number, z: number): number | null => {
    let best = Infinity, under = Infinity, level: number | null = null
    /** Streets with nothing to raise: how close, how high, and whether the spot is on their lanes */
    const others: { rank: number; h: number; on: boolean }[] = []
    for (const e of g.near(x, z, 25)) {
      if (e.tunnel) continue
      const p = g.project(e, x, z), past = p.d - g.room(e, p.along, p.side) - CAR_HALF
      // On several streets at once, the closest centre line counts.
      const rank = past > 0 ? 100 + past : p.d, own = levels.get(e)
      if (e.bridge) {
        // Ground under another bridge stays down. Right at the end of our own it has to come up.
        if (past < 0 && p.along > UNDER && p.along < e.len - UNDER) under = Math.min(under, rank)
        continue
      }
      if (!own) {
        others.push({ rank, h: t.at(p.x, p.z), on: p.d < e.half + CAR_HALF })
        continue
      }
      if (rank >= best || past > MARGIN + BANK_WIDTH) continue
      const n = p.along < 0.01 ? e.a : p.along > e.len - 0.01 ? e.b : -1
      if (onto.get(n)?.some(([ox, oz]) => (x - g.nodeX[n]!) * ox + (z - g.nodeZ[n]!) * oz > UNDER)) continue
      const at = (o: Edge, along: number) => Math.max(...(levels.get(o) ?? []).map((l) => l(along)))
      let top = at(e, p.along)
      best = rank
      level = null
      if (top === -Infinity) continue
      // Between the two directions of a street it goes evenly from one level to the other.
      const m = e.twins.length ? g.middle(e, p.along) : null
      if (m && Math.sign(m.offset) === p.side) {
        const q = g.project(m.other, x, z), other = Math.max(at(m.other, q.along), street(m.other) ? t.at(q.x, q.z) : -Infinity)
        if (other > -Infinity && Math.abs(other - top) < 3) top += (other - top) * Math.min(1, p.d / (p.d + q.d))
      }
      level = top - Math.max(0, past - MARGIN) * BANK
    }
    // A street further down, for example one that goes below the bridge, must not be buried.
    if (level !== null && others.some((o) => o.h < level! - LOWER && (o.rank < best || (o.on && best > OWN)))) return null
    return under < best ? null : level
  }
  return { spots, raise }
}

/** Grid cells [column, row] that raised ground can touch */
export function cellsNear(spots: { x: number; z: number }[], m: HeightMeta): [number, number][] {
  const out = new Map<number, [number, number]>(), r = APPROACH + 20
  for (const p of spots)
    for (let j = Math.max(0, Math.floor((p.z - r - m.z0) / m.dz)); j <= Math.min(m.h - 2, Math.floor((p.z + r - m.z0) / m.dz)); j++)
      for (let i = Math.max(0, Math.floor((p.x - r - m.x0) / m.dx)); i <= Math.min(m.w - 2, Math.floor((p.x + r - m.x0) / m.dx)); i++) out.set(j * m.w + i, [i, j])
  return [...out.values()]
}
