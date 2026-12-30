import type { Graph } from './graph.ts'

export interface Spot {
  edge: number
  along: number
}

export interface Route {
  length: number
  /** x,z pairs */
  path: number[]
  edges: number[]
}

class Heap {
  private readonly k: number[] = []
  private readonly v: number[] = []
  get size() { return this.k.length }
  push(key: number, val: number) {
    let i = this.k.length
    this.k.push(key); this.v.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.k[p]! <= key) break
      this.k[i] = this.k[p]!; this.v[i] = this.v[p]!
      i = p
    }
    this.k[i] = key; this.v[i] = val
  }
  pop(): [number, number] {
    const key = this.k[0]!, val = this.v[0]!
    const lk = this.k.pop()!, lv = this.v.pop()!
    const n = this.k.length
    if (n) {
      let i = 0
      for (;;) {
        let c = i * 2 + 1
        if (c >= n) break
        if (c + 1 < n && this.k[c + 1]! < this.k[c]!) c++
        if (this.k[c]! >= lk) break
        this.k[i] = this.k[c]!; this.v[i] = this.v[c]!
        i = c
      }
      this.k[i] = lk; this.v[i] = lv
    }
    return [key, val]
  }
}

/** Turning back by more than about 145 degrees is a U-turn, not a turn. */
const U_TURN = Math.cos((145 * Math.PI) / 180)

/**
 * Shortest legal route by distance to the closest of several spots. Respects
 * one-ways and never folds back on itself, except at dead ends. Signed turn
 * bans are not known yet.
 *
 * Works on directed road pieces (id * 2, plus 1 when driven from b to a), as
 * whether a turn is possible depends on where you come from.
 */
export function shortestRoute(g: Graph, from: Spot, targets: Spot[]): Route | null {
  const dist = new Float64Array(g.edges.length * 2).fill(Infinity)
  const prev = new Int32Array(g.edges.length * 2).fill(-1)
  const heap = new Heap()
  const byEdge = new Map<number, number[]>()
  for (const t of targets) byEdge.set(t.edge, [...(byEdge.get(t.edge) ?? []), t.along])

  let best = Infinity
  let end: { state: number; along: number; via: number } | null = null
  /** Enter a piece at `base` metres travelled, `skip` metres into it. */
  const enter = (state: number, base: number, skip: number, via: number) => {
    const e = g.edges[state >> 1]!
    const back = state & 1
    for (const along of byEdge.get(e.id) ?? []) {
      const into = (back ? e.len - along : along) - skip
      if (into >= 0 && base + into < best) {
        best = base + into
        end = { state, along, via }
      }
    }
    const d = base + e.len - skip
    if (d < dist[state]!) { dist[state] = d; prev[state] = via; heap.push(d, state) }
  }

  const start = g.edges[from.edge]!
  enter(start.id * 2, 0, from.along, -1)
  if (!start.oneway) enter(start.id * 2 + 1, 0, start.len - from.along, -1)

  while (heap.size) {
    const [d, s] = heap.pop()
    if (d >= best) break
    if (d > dist[s]!) continue
    const e = g.edges[s >> 1]!
    const node = s & 1 ? e.a : e.b
    const out = heading(g, s, true)
    for (const id of g.byNode[node]!) {
      const n = g.edges[id]!
      for (const dir of [0, 1]) {
        if ((dir ? n.b : n.a) !== node || (dir && n.oneway)) continue
        const next = id * 2 + dir
        const into = heading(g, next, false)
        if (g.byNode[node]!.length > 1 && out.x * into.x + out.z * into.z < U_TURN) continue
        enter(next, d, 0, s)
      }
    }
  }
  if (!end) return null

  const { state, along, via } = end as { state: number; along: number; via: number }
  const states = [state]
  for (let s = via; s >= 0; s = prev[s]!) states.push(s)
  states.reverse()
  const path: number[] = []
  states.forEach((s, i) => {
    const e = g.edges[s >> 1]!, back = !!(s & 1)
    const s0 = i === 0 ? from.along : back ? e.len : 0
    const s1 = i === states.length - 1 ? along : back ? 0 : e.len
    path.push(...slice(g, e.id, s0, s1))
  })
  return { length: best, path, edges: states.map((s) => s >> 1) }
}

/** Travel direction where a piece is entered or left, measured over a few metres. */
function heading(g: Graph, state: number, leaving: boolean): { x: number; z: number } {
  const e = g.edges[state >> 1]!, back = !!(state & 1)
  const reach = Math.min(e.len, 10)
  const atB = leaving !== back
  const end = g.pointAt(e, atB ? e.len : 0), inner = g.pointAt(e, atB ? e.len - reach : reach)
  const sign = leaving ? 1 : -1
  const x = (end.x - inner.x) * sign, z = (end.z - inner.z) * sign
  const l = Math.hypot(x, z) || 1
  return { x: x / l, z: z / l }
}

function slice(g: Graph, id: number, s0: number, s1: number): number[] {
  const e = g.edges[id]!
  const lo = Math.min(s0, s1), hi = Math.max(s0, s1)
  const pts: [number, number][] = []
  const p = g.pointAt(e, lo), q = g.pointAt(e, hi)
  pts.push([p.x, p.z])
  for (let i = 0; i < e.cum.length; i++) if (e.cum[i]! > lo && e.cum[i]! < hi) pts.push([e.pts[i * 2]!, e.pts[i * 2 + 1]!])
  pts.push([q.x, q.z])
  return (s0 <= s1 ? pts : pts.reverse()).flat()
}
