/**
 * The survey is laid like tiles, so an island can also be a hole that several tiles leave open together.
 * No tile has such an island in its data, so the tiles around a junction are joined first.
 */
import pc from 'polygon-clipping'
import { g, isSmallIsland, shapes } from './data.ts'

/** Islands are looked for this far around a junction, in metres */
const AROUND = 45
/** Smaller holes are only gaps between two tiles, in square metres */
const LEAST = 8

interface Tile { rings: Float64Array[]; x0: number; x1: number; z0: number; z1: number }
const tiles: Tile[] = shapes.filter((s) => s.level === 0 && s.kind !== 'barrier' && s.kind !== 'limit').map(({ rings }) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  const r = rings[0]!
  for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]!); x1 = Math.max(x1, r[i]!); z0 = Math.min(z0, r[i + 1]!); z1 = Math.max(z1, r[i + 1]!) }
  return { rings: rings as Float64Array[], x0, x1, z0, z1 }
})
const cells = new Map<string, Tile[]>()
for (const t of tiles) for (let i = Math.floor(t.x0 / 100); i <= Math.floor(t.x1 / 100); i++) for (let j = Math.floor(t.z0 / 100); j <= Math.floor(t.z1 / 100); j++) { const k = `${i},${j}`, l = cells.get(k); if (l) l.push(t); else cells.set(k, [t]) }
/** Neighbours share their corners, but not always to the last digit. */
const cm = (v: number) => Math.round(v * 100) / 100
const pairs = (r: ArrayLike<number>) => Array.from({ length: r.length / 2 }, (_, i) => [cm(r[i * 2]!), cm(r[i * 2 + 1]!)] as [number, number])

/** Small islands between the tiles around these junctions */
export function gapsAround(nodes: number[]): number[][] {
  const out: number[][] = []
  for (const n of nodes) {
    const x = g.nodeX[n]!, z = g.nodeZ[n]!, near = new Set<Tile>()
    for (let i = Math.floor((x - AROUND) / 100); i <= Math.floor((x + AROUND) / 100); i++) for (let j = Math.floor((z - AROUND) / 100); j <= Math.floor((z + AROUND) / 100); j++)
      for (const t of cells.get(`${i},${j}`) ?? []) if (t.x1 > x - AROUND && t.x0 < x + AROUND && t.z1 > z - AROUND && t.z0 < z + AROUND) near.add(t)
    if (near.size < 2) continue
    const [first, ...rest] = [...near].map((t) => t.rings.map(pairs))
    for (const shape of pc.union(first!, ...rest)) for (const hole of shape.slice(1)) {
      const r = hole.slice(0, -1).flat(), mx = hole.reduce((s, p) => s + p[0], 0) / hole.length, mz = hole.reduce((s, p) => s + p[1], 0) / hole.length
      if (Math.hypot(mx - x, mz - z) < AROUND && isSmallIsland(r, LEAST)) out.push(r)
    }
  }
  return out
}
