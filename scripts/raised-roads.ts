import type { Edge, Graph } from '../src/core/graph.ts'

/**
 * Finds roads that run above the ground. The ground model leaves out every
 * bridge, and the map does not mark all of them. A second model has the surface
 * with everything on it. A road that climbs off the ground there without a step
 * is raised. Bridges above the road also stick out, but with a step. So do most
 * trees, and those that close over a whole street are not as smooth as a road.
 */

/** Distance between two samples along a road, in metres */
export const EVERY = 4
/** The surface is measured at these spots across the road */
const ACROSS = [-1.8, -0.9, 0, 0.9, 1.8]
/** It is flat when it differs less than this between them, without the highest one, which can be a car */
const FLAT = 0.7
/** No road is steeper than this. Some more for the noise. */
const STEEP = 0.1
const NOISE = 0.25
/** Closer to the ground than this is on the ground. The coarse grid is that far off beside walls. */
const GROUND = 1
/** A raised road is this high somewhere, and this high at its ends */
const HIGH = 2
const LOW = 0.6
/** Gaps up to this long are filled, for example below another bridge */
const GAP = 60
/** Shorter pieces are not worth it */
const SHORTEST = 16

export interface Raised {
  /** Height of the road surface at even steps from a to b, where it is known */
  heights: (number | null)[]
  /** Whether it is off the ground there */
  up: boolean[]
}

export const samplesOn = (len: number) => Math.max(1, Math.round(len / EVERY)) + 1

/** `surface` and `ground` give heights at a spot, `surface` null where nothing is known. */
export function raisedRoads(g: Graph, roads: Edge[], surface: (x: number, z: number) => number | null, ground: (x: number, z: number) => number): Map<Edge, Raised> {
  // Every sample is a spot in one big net, and the ends of roads are shared.
  const own = new Map<Edge, number[]>(), ofNode = new Map<number, number>()
  const h: (number | null)[] = [], low: number[] = [], links: [number, number][][] = []
  const add = (x: number, z: number, tx: number, tz: number) => {
    const all = ACROSS.map((o) => surface(x - tz * o, z + tx * o)), known = all.filter((v) => v !== null).sort((a, b) => a - b)
    h.push(known.length === all.length && known.at(-2)! - known[0]! < FLAT ? known[known.length >> 1]! : null)
    low.push(ground(x, z))
    links.push([])
    return h.length - 1
  }
  for (const e of roads) {
    const n = samplesOn(e.len) - 1
    own.set(e, Array.from({ length: n + 1 }, (_, i) => {
      const p = g.pointAt(e, (i / n) * e.len), node = i === 0 ? e.a : i === n ? e.b : -1
      if (node < 0) return add(p.x, p.z, p.tx, p.tz)
      if (!ofNode.has(node)) ofNode.set(node, add(p.x, p.z, p.tx, p.tz))
      return ofNode.get(node)!
    }))
    const ids = own.get(e)!, step = e.len / n
    for (let i = 1; i <= n; i++) { links[ids[i - 1]!]!.push([ids[i]!, step]); links[ids[i]!]!.push([ids[i - 1]!, step]) }
  }

  // Start on the ground, and walk on as long as there is no step. Short gaps are jumped.
  const sure = new Uint8Array(h.length), queue: number[] = []
  h.forEach((v, i) => { if (v !== null && Math.abs(v - low[i]!) < GROUND) { sure[i] = 1; queue.push(i) } })
  const from = new Map<number, number>()
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!
    const seen = new Map([[i, 0]])
    for (const [k, d] of seen) for (const [to, step] of links[k]!) {
      if (seen.has(to) || d + step > GAP) continue
      seen.set(to, d + step)
      if (sure[to]) { seen.delete(to); seen.set(to, Infinity); continue }
      if (h[to] === null || Math.abs(h[to]! - h[i]!) > (d + step) * STEEP + NOISE) continue
      // Across a gap both sides have to fit, so the next one has to confirm it.
      if (k !== i && !links[to]!.some(([o, s]) => h[o] !== null && Math.abs(h[o]! - h[to]!) < s * STEEP + NOISE)) continue
      sure[to] = 1
      from.set(to, i)
      queue.push(to)
      seen.set(to, Infinity)
    }
  }

  const out = new Map<Edge, Raised>()
  for (const [e, ids] of own) {
    const heights = ids.map((i) => (sure[i] ? h[i]! : null)), n = heights.length
    for (let i = 0; i < n; i++) {
      if (heights[i] !== null) continue
      let to = i
      while (to < n && heights[to] === null) to++
      const a = heights[i - 1], b = heights[to]
      if (a != null && b != null) for (let k = i; k < to; k++) heights[k] = a + ((b - a) * (k - i + 1)) / (to - i + 1)
      i = to
    }
    out.set(e, { heights, up: heights.map((v, i) => v !== null && v - low[ids[i]!]! > LOW) })
  }
  // Only keep what gets high somewhere, connected across roads.
  const net = new Map<number, { e: Edge; i: number }[]>()
  for (const [e, ids] of own) ids.forEach((id, i) => { if (out.get(e)!.up[i]) (net.get(id) ?? net.set(id, []).get(id)!).push({ e, i }) })
  const done = new Set<number>()
  for (const first of net.keys()) {
    if (done.has(first)) continue
    const group = [first]
    let most = 0, length = 0
    done.add(first)
    for (const id of group) {
      const { e, i } = net.get(id)![0]!
      most = Math.max(most, out.get(e)!.heights[i]! - low[id]!)
      for (const [to, step] of links[id]!) if (net.has(to)) { length += step / 2; if (!done.has(to)) { done.add(to); group.push(to) } }
    }
    if (most < HIGH || length < SHORTEST) for (const id of group) for (const { e, i } of net.get(id)!) out.get(e)!.up[i] = false
  }
  return out
}

/** Ground between two raised parts is raised too when it is shorter than this, and so is the rest of a road */
const REST = 24

/** Parts of a road that are off the ground, as distances from its start. Each one covers whole stretches between samples. */
export function raisedParts(len: number, { heights, up }: Raised): [number, number][] {
  const n = up.length - 1, step = len / n, parts: [number, number][] = []
  for (let i = 0; i <= n; i++) {
    if (!up[i]) continue
    let to = i
    while (to < n && up[to + 1]) to++
    parts.push([Math.max(0, i - 1), Math.min(n, to + 1)])
    i = to
  }
  const known = (a: number, b: number) => heights.slice(a, b + 1).every((h) => h !== null)
  const out: [number, number][] = []
  for (const part of parts) {
    const last = out.at(-1)
    if (last && (part[0] - last[1]) * step < REST && known(last[1], part[0])) last[1] = part[1]
    else out.push([...part])
  }
  for (const part of out) {
    if (part[0] * step < REST && known(0, part[0])) part[0] = 0
    if ((n - part[1]) * step < REST && known(part[1], n)) part[1] = n
  }
  return out.filter(([a, b]) => known(a, b) && ((b - a) * step >= SHORTEST || a === 0 || b === n)).map(([a, b]) => [a * step, b === n ? len : b * step])
}

/** A deck is smooth to a few cm. The top of a row of trees is not. */
const SMOOTH = 0.16

/** Whether the surface between two distances is as smooth as a road. Trees that grow over a street are not. */
export function isSmooth(g: Graph, e: Edge, surface: (x: number, z: number) => number | null, from = 0, to = e.len): boolean {
  const line: (number | null)[] = []
  for (let s = from; s <= to; s += 2) {
    const p = g.pointAt(e, s), all = ACROSS.map((o) => surface(p.x - p.tz * o, p.z + p.tx * o))
    line.push(all.includes(null) ? null : (all as number[]).sort((a, b) => a - b)[all.length >> 1]!)
  }
  // How far each height is from the middle of those 4 m before and after it
  const bends = line.flatMap((h, i) => {
    const a = line[i - 2], b = line[i + 2]
    return h === null || a == null || b == null ? [] : [Math.abs(h - (a + b) / 2)]
  }).sort((a, b) => a - b)
  return !bends.length || bends[bends.length >> 1]! < SMOOTH
}

/** Whether the heights jump somewhere between two distances. Then part of them is not the road, but a tree or a road above. */
export function hasStep(len: number, { heights }: Raised, from = 0, to = len): boolean {
  const step = len / (heights.length - 1)
  return heights.some((h, i) => i > 0 && i * step > from + 0.01 && (i - 1) * step < to - 0.01 && h !== null && heights[i - 1] != null && Math.abs(h - heights[i - 1]!) > step * STEEP + NOISE)
}

/** Height at a distance along the road, or null where it is not known */
export function heightAt(len: number, { heights }: Raised, along: number): number | null {
  const at = Math.min(1, Math.max(0, along / len)) * (heights.length - 1), i = Math.min(heights.length - 2, Math.floor(at))
  const a = heights[i] ?? null, b = heights[i + 1] ?? null
  if (at - i < 1e-6) return a
  if (at - i > 1 - 1e-6) return b
  return a === null || b === null ? null : a + (b - a) * (at - i)
}

/** A street on the ground can be raised this much to meet a deck */
const REACHES = 1.6

/** Takes out parts that would end far above a street on the ground. Without them their neighbours can end there too. */
export function dropCliffs(g: Graph, found: Map<Edge, Raised>, parts: Map<number, [number, number][]>, ground: (x: number, z: number) => number): void {
  const onDeck = (e: Edge, n: number) => e.bridge || !!parts.get(e.id)?.some(([a, b]) => (e.a === n && a === 0) || (e.b === n && b === e.len))
  for (let changed = true; changed;) {
    changed = false
    for (const [id, list] of parts) {
      const e = g.edges[id]!, raised = found.get(e)!
      const kept = list.filter(([a, b]) => ![[e.a, a === 0, 0], [e.b, b === e.len, e.len]].some(([n, touches, at]) => {
        const node = n as number
        return touches && !g.byNode[node]!.every((o) => onDeck(g.edges[o]!, node))
          && Math.abs((heightAt(e.len, raised, at as number) ?? 0) - ground(g.nodeX[node]!, g.nodeZ[node]!)) > REACHES
      }))
      if (kept.length < list.length) { parts.set(id, kept); changed = true }
    }
  }
}
