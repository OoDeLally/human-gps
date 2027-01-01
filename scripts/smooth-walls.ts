import type { Edge, Graph, Projected } from '../src/core/graph.ts'
import { SPLIT, type HeightMeta } from '../src/core/terrain.ts'
import { ROOMY } from './measure-kerbs.ts'

/**
 * A wall that runs across the height grid at an angle climbs it like stairs, and
 * its edge looks like a saw. Walls beside a street run along that street. So
 * every spot on steep ground there gets the average of the ground at the same
 * distance from the street, a few metres up and down the road.
 */

/** Averaged over this far along the street, both ways. The teeth are about 5 m long. */
const ALONG = 8
/** Ground further from the kerb than this stays as it is, and goes over to that within the last metres */
const REACH = 9
const FADE = 3
/** Lanes stay flat, so nothing closer to a kerb changes */
const CLEAR = 0.3
/** Beside a wall, a street on top gives this much of its edge to the wall */
const GIVE = 0.4
/** The ground around a spot is steep from a difference of the first number on, and fully counts as a wall from the second, in metres */
const STEEP: [number, number] = [1, 1.8]
/** The ground between two points of the grid is mixed from both, so points this close to a kerb still move the lane */
const TOUCHES = 2.9
/** A wall starts this far past the kerb, and rises or falls at most this steeply there, as a slope */
const FOOT = 0.5
const RISE = 1.2
/** The same for a second street beside a spot, from one metre past its kerb on */
const OFF = 0.5
/** Only where the two kerbs are closer together than this, in metres. A wall in less than a cell of the grid
 * needs more space. The kerb on top can already be up to 0.7 m back, see `CLOSE`. */
const SQUEEZED = 2.6
/** With this much room to the kerb, a street on top of a wall can do with less */
const WIDE = 3.7
/** A lane may not lean more than before, apart from this much, as a slope. Otherwise the ground beside it goes back to what it was. */
const WORSE = 0.02
/** None at all where it leans this much already */
const LEANING = 0.08
/** Steps to take changes back in */
const ROUNDS = 14
/** From the middle of the car to its wheels */
const WHEELS = 0.9
/** A street this much lower owns the wall next to it */
const LOWER = 1

/** Gives the new height of points on steep ground. `points` are on the fine grid, by `row * columns + column`. With `give`, wide streets on top of a wall leave it some of their edge. */
export function smoothWalls(g: Graph, meta: HeightMeta, points: Iterable<number>, read: (x: number, z: number) => number, give = true): Map<number, number> {
  const columns = meta.w * SPLIT, dx = meta.dx / SPLIT, dz = meta.dz / SPLIT, out = new Map<number, number>(), given = new Set<number>()
  const street = (e: Edge) => !e.tunnel && !e.bridge
  const open = (n: number) => g.byNode[n]!.every((id) => street(g.edges[id]!))
  for (const k of points) {
    const x = meta.x0 + (k % columns) * dx, z = meta.z0 + Math.floor(k / columns) * dz
    let low = Infinity, high = -Infinity
    for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const h = read(x + a * dx, z + b * dz)
      low = Math.min(low, h); high = Math.max(high, h)
    }
    if (high - low < STEEP[0]) continue

    const near: { e: Edge; p: Projected; f: number }[] = []
    let taken = false
    for (const e of g.near(x, z, 20)) {
      const p = g.project(e, x, z), within = p.along > 0.1 && p.along < e.len - 0.1
      // The ground on top of a tunnel and below a bridge has its own shape.
      if (!street(e)) { if (within && p.d < g.brink(e, p.along, p.side) + 2) { taken = true; break } continue }
      near.push({ e, p, f: p.d - g.kerb(e, p, x, z) })
    }
    if (taken || !near.length) continue
    near.sort((a, b) => a.f - b.f)
    let own = near[0]!
    const inside = ({ e, p }: typeof own) => p.along > 0.1 && p.along < e.len - 0.1
    const level = ({ e, p }: typeof own) => g.heightOn(e, p.along, p.x, p.z)
    const below = near.find((o) => o !== own && o.f > CLEAR && o.f < 4 && inside(o) && level(o) < level(own) - LOWER)
    if (below && own.f > -GIVE) own = below
    if (own.f < CLEAR || own.f > REACH || !inside(own)) continue

    const { e, p, f } = own, off = p.d * p.side
    // The same way in both directions, or the end of a wall would move. Streets go on straight past their ends, but not into a tunnel.
    const reach = Math.min(ALONG, open(e.a) ? ALONG : p.along, open(e.b) ? ALONG : e.len - p.along)
    let sum = 0, weight = 0
    for (let s = -Math.floor(reach); s <= reach; s++) {
      const at = p.along + s, c = g.pointAt(e, at), past = at < 0 ? at : Math.max(0, at - e.len), w = reach + 1 - Math.abs(s)
      sum += read(c.x + c.tx * past - c.tz * off, c.z + c.tz * past + c.tx * off) * w; weight += w
    }
    const now = read(x, z), share = Math.min(1, (high - low - STEEP[0]) / (STEEP[1] - STEEP[0])) * Math.min(1, (REACH - f) / FADE)
    let h = now + (sum / weight - now) * share
    for (const o of near) {
      if (o.f > TOUCHES || !inside(o)) continue
      const c = g.pointAt(o.e, o.p.along), at = Math.max(0, o.p.d - o.f - 0.5) * o.p.side, lane = read(c.x - c.tz * at, c.z + c.tx * at)
      // A wide street on top gives way, its kerb moves back from the wall.
      if (give && o !== own && o.f + f < SQUEEZED && (o.p.d - o.f > WIDE || g.brink(o.e, o.p.along, -o.p.side) > ROOMY) && lane > level(own) + LOWER) { given.add(k); continue }
      // The wall rises evenly from the lane. Another street only keeps what it has.
      const most = o === own ? RISE * Math.max(0, o.f - FOOT) : Math.max(Math.abs(now - lane), OFF * Math.max(0, o.f - 1))
      h = Math.max(lane - most, Math.min(lane + most, h))
    }
    out.set(k, h)
  }
  keepLanes(g, out, meta, read, given)
  return out
}

/** Takes back every change that makes a lane lean. */
function keepLanes(g: Graph, moved: Map<number, number>, meta: HeightMeta, read: (x: number, z: number) => number, given: Set<number>): void {
  const columns = meta.w * SPLIT, dx = meta.dx / SPLIT, dz = meta.dz / SPLIT
  const change = new Map<number, number>()
  for (const [k, h] of moved) change.set(k, h - read(meta.x0 + (k % columns) * dx, meta.z0 + Math.floor(k / columns) * dz))
  /** The four points around a spot, with their share in its height */
  const around = (x: number, z: number) => {
    const u = (x - meta.x0) / dx, v = (z - meta.z0) / dz, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * columns + i
    return [[k, (1 - a) * (1 - b)], [k + 1, a * (1 - b)], [k + columns, (1 - a) * b], [k + columns + 1, a * b]] as const
  }
  /** Two wheels on the edge of a lane: height between them before, how much they may lean, and the points that decide it */
  interface Spot { was: number; most: number; points: [k: number, w: number][] }
  const spots: Spot[] = []
  for (const e of g.edges) {
    if (e.tunnel || e.bridge) continue
    for (let s = 0; s <= e.len; s++) for (const side of [-1, 1]) {
      const room = g.room(e, s, side), p = g.pointAt(e, s)
      // Further out the kerb moves back from the wall instead.
      for (let o = room; o > room - 3; o--) {
        if (o > WIDE - 1) continue
        const at = (d: number) => [p.x - p.tz * side * (o + d), p.z + p.tx * side * (o + d)] as const, outer = at(WHEELS), inner = at(-WHEELS)
        const points = [...around(...outer).map(([k, w]) => [k, w] as [number, number]), ...around(...inner).map(([k, w]) => [k, -w] as [number, number])].filter(([k]) => change.has(k))
        if (!points.length) continue
        // A wide street on top of a wall gives way, see `stopAtWalls`.
        if (points.some(([k]) => given.has(k)) && g.brink(e, s, -side) > ROOMY && points.reduce((sum, [k, w]) => sum + change.get(k)! * w, 0) < 0) continue
        const was = read(...outer) - read(...inner), span = 2 * WHEELS, usual = Math.max(Math.abs(was), Math.min(Math.abs(was) + WORSE * span, LEANING * span))
        spots.push({ was, most: usual, points })
      }
    }
  }
  // Little by little, so that as much as possible stays. Taking back one spot can make the next one lean.
  for (let round = 1; round <= ROUNDS && spots.length; round++) {
    const back = new Set<number>()
    for (const { was, most, points } of spots) {
      const lean = was + points.reduce((sum, [k, w]) => sum + change.get(k)! * w, 0)
      // Only the points that push it that way
      if (Math.abs(lean) > most + 0.001) for (const [k, w] of points) if (change.get(k)! * w * lean > 0) back.add(k)
    }
    if (!back.size) break
    for (const k of back) change.set(k, round > ROUNDS - 3 ? 0 : change.get(k)! * 0.7)
  }
  for (const [k, c] of change) moved.set(k, read(meta.x0 + (k % columns) * dx, meta.z0 + Math.floor(k / columns) * dz) + c)
}
