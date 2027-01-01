import type { Edge, Graph } from '../src/core/graph.ts'
import { Ground, type Shape } from './measure-kerbs.ts'

/** The road in front of a mouth is looked up this far before it, and the tunnel this far behind it, in metres */
const OUTSIDE = 6
const INSIDE = 3
/** The outline of an underpass is no further from its line than this */
const WIDE = 16
const STEP = 2

/**
 * The survey draws the road through a short underpass as one surface on the
 * ground, also where it runs below other streets. Those would take it for
 * theirs and get bulges where it sticks out. So this closes that part, as long
 * as every street above has a surface of its own.
 */
export function closeUnderpasses(g: Graph, shapes: Shape[]): Shape[] {
  const roads = shapes.map((shape, i) => ({ shape, i, box: shape.kind === 'road' || shape.kind === 'parking' ? boxOf(shape.rings[0]!) : null }))
  const at = (x: number, z: number) => roads.filter(({ box: b }) => b && x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3])
  const grounds = new Map<Shape, Ground>()
  const has = (s: Shape, x: number, z: number) => {
    let ground = grounds.get(s)
    if (!ground) grounds.set(s, ground = new Ground([s]))
    return ground.has(x, z)
  }
  const spots = (e: Edge) => Array.from({ length: Math.ceil(e.len / STEP) + 1 }, (_, i) => g.pointAt(e, Math.min(e.len, i * STEP)))

  /** Tunnels that each surface goes into */
  const into = new Map<number, Set<Edge>>()
  g.byNode.forEach((ids, n) => {
    const all = ids.map((id) => g.edges[id]!), from = (e: Edge, d: number) => g.pointAt(e, e.a === n ? Math.min(d, e.len / 2) : e.len - Math.min(d, e.len / 2))
    for (const t of all) for (const o of all) {
      if (!t.tunnel || o.tunnel || o.bridge) continue
      const p = from(t, INSIDE), q = from(o, OUTSIDE)
      for (const { shape, i } of at(p.x, p.z)) {
        if (shape.level !== 0 || !has(shape, p.x, p.z) || !has(shape, q.x, q.z)) continue
        const found = into.get(i) ?? new Set<Edge>(), left = [t]
        into.set(i, found)
        for (let e = left.pop(); e; e = left.pop()) {
          if (found.has(e) || !spots(e).some((s) => has(shape, s.x, s.z))) continue
          found.add(e)
          for (const m of [e.a, e.b]) for (const id of g.byNode[m]!) if (g.edges[id]!.tunnel) left.push(g.edges[id]!)
        }
      }
    }
  })

  const out = [...shapes]
  for (const [i, tunnels] of into) {
    const shape = shapes[i]!
    const closed = (x: number, z: number) => [...tunnels].some((t) => {
      const p = g.project(t, x, z)
      return p.d < WIDE && p.along > 0.01 && p.along < t.len - 0.01
    })
    const above = new Set([...tunnels].flatMap((t) => spots(t).flatMap((p) => g.near(p.x, p.z, WIDE))).filter((e) => !e.tunnel))
    const covered = [...above].every((e) => spots(e).every(({ x, z }) =>
      !closed(x, z) || !has(shape, x, z) || at(x, z).some((o) => o.i !== i && !into.has(o.i) && has(o.shape, x, z))))
    if (covered) out[i] = { ...shape, open: (x, z) => !closed(x, z) }
  }
  console.log(`${out.filter((s, i) => s !== shapes[i]).length} of ${into.size} surfaces that go into a tunnel end at its mouth`)
  return out
}

function boxOf(ring: Float64Array): [number, number, number, number] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < ring.length; i += 2) {
    x0 = Math.min(x0, ring[i]!); x1 = Math.max(x1, ring[i]!)
    z0 = Math.min(z0, ring[i + 1]!); z1 = Math.max(z1, ring[i + 1]!)
  }
  return [x0, z0, x1, z1]
}
