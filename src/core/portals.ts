import type { Edge, Graph } from './graph.ts'

/** A tunnel mouth. The direction points out of the tunnel. */
export interface Portal {
  x: number
  z: number
  nx: number
  nz: number
}

export interface Tunnel {
  portals: Portal[]
  /** Every connected tunnel piece */
  edges: Edge[]
}

/** The whole tunnel this piece belongs to, with all its mouths. */
export function tunnelOf(g: Graph, from: Edge): Tunnel {
  const seen = new Set([from.id]), queue = [from], out: Portal[] = []
  for (let i = 0; i < queue.length; i++) {
    const e = queue[i]!
    for (const n of [e.a, e.b]) {
      const others = g.byNode[n]!.filter((id) => id !== e.id).map((id) => g.edges[id]!)
      if (others.some((o) => !o.tunnel)) {
        const p = g.pointAt(e, n === e.a ? 0 : e.len), s = n === e.a ? -1 : 1
        out.push({ x: p.x, z: p.z, nx: p.tx * s, nz: p.tz * s })
      }
      for (const o of others) if (o.tunnel && !seen.has(o.id)) { seen.add(o.id); queue.push(o) }
    }
  }
  return { portals: out, edges: queue }
}

/** 0 inside the hill, 1 out in the open. The open area widens away from the mouth. */
export function openness(portals: Portal[], x: number, z: number): number {
  let best = 0
  for (const p of portals) {
    const dx = x - p.x, dz = z - p.z
    const out = dx * p.nx + dz * p.nz, side = Math.abs(dx * p.nz - dz * p.nx)
    if (out > 0 && side < 45 + out * 1.5) best = Math.max(best, Math.min(1, out / 10))
  }
  return best
}
