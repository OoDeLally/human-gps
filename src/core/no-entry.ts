import type { Edge, Graph } from './graph.ts'

export interface NoEntry {
  edge: Edge
  /** Distance along the edge where the signs stand */
  along: number
}

/**
 * Exits of one-way streets that a driver could turn into by mistake.
 * Skips two-way streets that the map splits, where any lane is allowed, and
 * places nobody can turn from, like merges and splits of the same road.
 */
export function noEntries(g: Graph): NoEntry[] {
  const out: NoEntry[] = []
  for (const e of g.edges) {
    // Tiny pieces are the inside of a big junction. The sign belongs on its far side.
    if (!e.oneway || e.twins.length || e.tunnel || e.len < 14 || g.byNode[e.b]!.length < 2) continue
    const back = awayFrom(g, e, true)
    let tempting = false, cross = 0
    for (const id of g.byNode[e.b]!) {
      const o = g.edges[id]!
      if (o === e) continue
      cross = Math.max(cross, ...o.sides)
      for (const atB of [true, false]) {
        // Can you drive towards this node on the other street?
        if ((atB ? o.b : o.a) !== e.b || (!atB && o.oneway)) continue
        const from = awayFrom(g, o, atB)
        // Two one-way streets joining or splitting meet at a sharp angle. Nobody
        // turns back there, so only turns up to about 110 degrees need a sign.
        if (from.x * back.x + from.z * back.z < 0.34) tempting = true
      }
    }
    if (tempting) out.push({ edge: e, along: Math.max(e.len / 2, e.len - cross - 4) })
  }
  return out
}

/** Direction leading away from one end, over the first 15 m to ignore little kinks. */
function awayFrom(g: Graph, e: Edge, atB: boolean): { x: number; z: number } {
  const reach = Math.min(15, e.len)
  const a = g.pointAt(e, atB ? e.len : 0), b = g.pointAt(e, atB ? e.len - reach : reach)
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1
  return { x: (b.x - a.x) / l, z: (b.z - a.z) / l }
}
