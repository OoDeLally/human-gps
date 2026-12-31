import type { Edge, Graph } from './graph.ts'

/** Distance between two heights on a deck, in metres */
const STEP = 4
/** How hard the two directions of a bridge pull each other level. They get there within about 6 m of an end. */
const PULL = 0.007
/** More than this is another level, not the other half of the street */
export const SAME_LEVEL = 3
/** A deck lies on the ground at its ends and never goes below it. More than this is an error in the height data. */
const BURIED = 1
const ROUNDS = 400
/** Speeds up the rounds, between 1 and 2 */
const PUSH = 1.8

/** Something that should be 0: the sum of each height times its share, minus a fixed height */
interface Tie { ids: number[]; shares: number[]; fixed: number; k: number }

/**
 * Heights along every bridge. Each piece alone would run straight between its
 * ends. The two directions of one street are different lines on the map, with
 * different ends, so they would lie at different heights side by side. Here
 * they become one deck. Ends on normal ground keep their height. `measured` has
 * real heights in dm for some bridges, and those stay as they are.
 */
export function levelDecks(g: Graph, measured: Record<string, number[]> = {}): { decks: Map<Edge, Float64Array>; nodes: Map<number, number> } {
  const bridges = g.edges.filter((e) => e.bridge)
  const heights: number[] = [], loose: boolean[] = [], ofNode = new Map<number, number>(), spots = new Map<Edge, number[]>()
  const add = (h: number, free: boolean) => { heights.push(h); loose.push(free); return heights.length - 1 }
  const node = (n: number) => {
    if (!ofNode.has(n)) ofNode.set(n, add(g.nodeH[n]!, g.byNode[n]!.every((id) => g.edges[id]!.bridge && !measured[id])))
    return ofNode.get(n)!
  }
  for (const e of bridges) {
    const n = Math.max(1, Math.ceil(e.len / STEP)), a = g.nodeH[e.a]!, b = g.nodeH[e.b]!
    const real = measured[e.id]
    const height = (t: number) => {
      if (!real) return a + (b - a) * t
      const at = t * (real.length - 1), i = Math.min(real.length - 2, Math.floor(at))
      return (real[i]! + (real[i + 1]! - real[i]!) * (at - i)) / 10
    }
    spots.set(e, Array.from({ length: n + 1 }, (_, i) => (i === 0 ? node(e.a) : i === n ? node(e.b) : add(height(i / n), !real))))
  }

  const floors = heights.map(() => -Infinity)
  for (const e of bridges) spots.get(e)!.forEach((v, i, own) => {
    const s = (i / (own.length - 1)) * e.len, p = g.pointAt(e, s)
    const top = Math.max(...[-0.7, 0, 0.7].map((k) => { const o = k * g.room(e, s, k < 0 ? -1 : 1); return g.terrain.at(p.x - p.tz * o, p.z + p.tx * o) }))
    if (measured[e.id] && i && i < own.length - 1 && top > heights[v]! && top - heights[v]! < BURIED) heights[v] = top
    if (loose[v] && top - heights[v]! < BURIED) floors[v] = Math.max(floors[v]!, top)
  })

  const ties: Tie[] = []
  for (const e of bridges) {
    const own = spots.get(e)!, n = own.length - 1, step = Math.max(0.1, e.len / n)
    for (let i = 0; i <= n; i++) {
      if (i) ties.push({ ids: [own[i - 1]!, own[i]!], shares: [1, -1], fixed: 0, k: 1 / step })
      const m = e.twins.length ? g.middle(e, i * step) : null
      if (!m) continue
      const h = g.heightOn(m.other, m.at.along, m.at.x, m.at.z), k = PULL * step
      if (Math.abs(h - heights[own[i]!]!) > SAME_LEVEL) continue
      const other = spots.get(m.other)
      if (!other) { ties.push({ ids: [own[i]!], shares: [1], fixed: h, k }); continue }
      const at = (m.at.along / m.other.len) * (other.length - 1), j = Math.min(other.length - 2, Math.floor(at)), t = at - j
      ties.push({ ids: [own[i]!, other[j]!, other[j + 1]!], shares: [1, t - 1, -t], fixed: 0, k })
    }
  }

  const of: [Tie, number][][] = heights.map(() => [])
  for (const tie of ties) tie.ids.forEach((id, i) => of[id]!.push([tie, tie.shares[i]!]))
  for (let round = 0; round < ROUNDS; round++) {
    let moved = 0
    for (let v = 0; v < heights.length; v++) {
      if (!loose[v]) continue
      let pull = 0, weight = 0
      for (const [tie, share] of of[v]!) {
        let off = -tie.fixed
        for (let i = 0; i < tie.ids.length; i++) off += heights[tie.ids[i]!]! * tie.shares[i]!
        pull += tie.k * share * off
        weight += tie.k * share * share
      }
      if (!weight) continue
      const to = Math.max(floors[v]!, heights[v]! - (pull / weight) * PUSH)
      moved = Math.max(moved, Math.abs(to - heights[v]!))
      heights[v] = to
    }
    if (moved < 0.001) break
  }
  return {
    decks: new Map([...spots].map(([e, ids]) => [e, Float64Array.from(ids, (id) => heights[id]!)])),
    nodes: new Map([...ofNode].map(([n, id]) => [n, heights[id]!])),
  }
}
