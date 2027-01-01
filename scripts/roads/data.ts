/** What the new roads are made from: road lines, the survey's kerbs and OSM parking. */
import { readFileSync, readdirSync } from 'node:fs'
import { Graph, type Edge } from '../../src/core/graph.ts'
import { Terrain } from '../../src/core/terrain.ts'
import { unpackHeights } from '../../src/core/packed-heights.ts'
import { cityProjection } from '../../src/core/geo.ts'
import { prague } from '../../src/cities/prague.ts'
import { Ground, type Shape } from '../measure-kerbs.ts'
const R = new URL('../../', import.meta.url).pathname
export const proj = cityProjection(prague.bbox)
export const city = JSON.parse(readFileSync(R + 'public/cities/prague/city.json', 'utf8'))
const hb = readFileSync(R + 'public/cities/prague/heights.bin')
const un = await (unpackHeights as any)(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.byteLength), city.heights)
export const terrain = new Terrain(city.heights, un)
export const g = new Graph(city, terrain)
export const shapes: Shape[] = []
for (const f of readdirSync(R + 'data/raw/prague')) if (/^survey-\d+\.json$/.test(f))
  for (const s of JSON.parse(readFileSync(R + 'data/raw/prague/' + f, 'utf8'))) shapes.push({ kind: s.kind, level: s.level, rings: s.rings.map((r: number[]) => {
    const o = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) o.set(proj.fromLonLat(r[i]!, r[i + 1]!), i); return o }) })
/** Distance to where the surface stops for more than .3 m, NaN if not on it */
export function cast(gr: { has(x: number, z: number): boolean }, x: number, z: number, dx: number, dz: number, far = 20): number {
  let last = -1
  for (let d = 0; d <= far; d += 0.1) { if (gr.has(x + dx * d, z + dz * d)) last = d; else if (d - last > 0.35) return last < 0 ? NaN : last }
  return far
}
export interface Link { e: Edge; fwd: boolean }
/** Streets: pieces joined end to end where they go straight on */
export function streets(): Link[][] {
  const next = new Map<string, Link>() // edge id + end node side -> following piece
  const dir = (e: Edge, n: number) => { const p = g.pointAt(e, e.a === n ? Math.min(6, e.len) : Math.max(0, e.len - 6)), x = p.x - g.nodeX[n]!, z = p.z - g.nodeZ[n]!, l = Math.hypot(x, z) || 1; return [x / l, z / l] }
  g.byNode.forEach((ids, n) => {
    const c: [number, number, number][] = []
    for (const i of ids) for (const j of ids) if (i < j) {
      const a = g.edges[i]!, b = g.edges[j]!; if (a.a === a.b || b.a === b.b) continue
      if (a.oneway && b.oneway && (a.b === n) === (b.b === n)) continue
      const u = dir(a, n), v = dir(b, n), s = -(u[0]! * v[0]! + u[1]! * v[1]!)
      if (s > 0.8) c.push([s + (a.name === b.name ? 0.3 : 0) + (a.oneway === b.oneway ? 0.1 : 0) + (a.cls === b.cls ? 0.05 : 0), i, j])
    }
    const used = new Set<number>()
    for (const [, i, j] of c.sort((p, q) => q[0] - p[0])) { if (used.has(i) || used.has(j)) continue; used.add(i); used.add(j)
      const a = g.edges[i]!, b = g.edges[j]!
      next.set(i + (a.b === n ? 'b' : 'a'), { e: b, fwd: b.a === n }); next.set(j + (b.b === n ? 'b' : 'a'), { e: a, fwd: a.a === n }) }
  })
  const seen = new Set<number>(), out: Link[][] = []
  for (const e of g.edges) { if (seen.has(e.id)) continue
    let cur: Link = { e, fwd: true }; const back = new Set([e.id])
    for (;;) { const p = next.get(cur.e.id + (cur.fwd ? 'a' : 'b')); if (!p || back.has(p.e.id)) break; back.add(p.e.id); cur = { e: p.e, fwd: !p.fwd } }
    const line: Link[] = []
    for (let c: Link | undefined = cur; c && !seen.has(c.e.id);) { seen.add(c.e.id); line.push(c); c = next.get(c.e.id + (c.fwd ? 'b' : 'a')) }
    out.push(line) }
  return out
}
// ---- what a car can use: road, with small islands filled, minus parking
const areaOf = (r: ArrayLike<number>) => { let a = 0; for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length; a += r[i]! * r[j + 1]! - r[j]! * r[i + 1]! } return Math.abs(a) / 2 }
const SMALL = 250
const filled = (lv: (l: number) => boolean) => new Ground(shapes.filter((s) => lv(s.level) && (s.kind === 'road' || (s.kind === 'island' && areaOf(s.rings[0]!) < SMALL))).map((s) => ({ ...s, kind: 'road', rings: s.rings.filter((r, i) => !i || areaOf(r) > SMALL) })) as any)
const f0 = filled((l) => l === 0), f1 = filled((l) => l > 0)
export const pkaShapes = JSON.parse(readFileSync(R + 'data/raw/prague/parking.json', 'utf8')).elements.filter((e: any) => ['street_side', 'lane', 'on_kerb', 'half_on_kerb'].includes(e.tags.parking) && !(Number(e.tags.layer) < 0)).map((e: any) => new Float64Array(e.geometry.flatMap((p: any) => proj.fromLonLat(p.lon, p.lat))))
export const pka = new Ground(pkaShapes.map((r: any) => ({ kind: 'parking', level: 0, rings: [r] })) as any)
export interface Has { has(x: number, z: number): boolean }
export const kerb0: Has = f0, kerb1: Has = f1
export const free0: Has = { has: (x, z) => f0.has(x, z) && !pka.has(x, z) }
/** Islands that stay in the road */
export const islands = shapes.filter((s) => s.level === 0).flatMap((s) => (s.kind === 'island' ? [s.rings[0]!] : s.kind === 'road' ? s.rings.slice(1) : [])).filter((r) => areaOf(r) < SMALL && areaOf(r) > 3)
