/** What the new roads are made from: road lines, the survey's kerbs and OSM parking. */
import { readFileSync, readdirSync } from 'node:fs'
import { Graph, type Edge } from '../../src/core/graph.ts'
import { Terrain } from '../../src/core/terrain.ts'
import { unpackHeights } from '../../src/core/packed-heights.ts'
import { cityProjection } from '../../src/core/geo.ts'
import { prague } from '../../src/cities/prague.ts'
import { Ground, middleBarriers, type Shape } from '../measure-kerbs.ts'
import type { Parked } from '../road-sides.ts'
import { openTracks } from '../tram-tracks.ts'
import { closeUnderpasses } from '../underpasses.ts'
const R = new URL('../../', import.meta.url).pathname
export const proj = cityProjection(prague.bbox)
export const city = JSON.parse(readFileSync(R + 'public/cities/prague/city.json', 'utf8'))
const hb = readFileSync(R + 'public/cities/prague/heights.bin')
const un = await (unpackHeights as any)(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.byteLength), city.heights)
export const terrain = new Terrain(city.heights, un)
/** With the widths that tunnels and bridges are built with */
export const g = new Graph(city, terrain)
export const shapes: Shape[] = []
for (const f of readdirSync(R + 'data/raw/prague')) if (/^(survey|trams|barriers)-\d+\.json$/.test(f))
  for (const s of JSON.parse(readFileSync(R + 'data/raw/prague/' + f, 'utf8'))) shapes.push({ kind: s.kind, level: s.level, rings: s.rings.map((r: number[]) => {
    const o = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) o.set(proj.fromLonLat(r[i]!, r[i + 1]!), i); return o }) })
/** Written by build-city.ts: which streets have rails in their lanes, all tram tracks, and the parking and width tags of every road */
const { rails, tracks, parked, widths } = JSON.parse(readFileSync(R + 'data/raw/prague/for-roads.json', 'utf8'))
/** The survey with the tracks that cars can use, and with underpasses that end at their mouths */
const fixed = openTracks(g, closeUnderpasses(g, shapes), rails, tracks)

/** Walls and barriers, as short lines on a grid */
class Walls {
  private readonly cells = new Map<number, number[]>()
  constructor(lines: Shape[]) {
    for (const { rings } of lines) for (const r of rings) for (let i = 0; i + 3 < r.length; i += 2) {
      const n = Math.max(1, Math.ceil(Math.hypot(r[i + 2]! - r[i]!, r[i + 3]! - r[i + 1]!) / 4)), at = (k: number) => [r[i]! + ((r[i + 2]! - r[i]!) * k) / n, r[i + 1]! + ((r[i + 3]! - r[i + 1]!) * k) / n] as const
      for (let k = 0; k < n; k++) { const a = at(k), b = at(k + 1), c = this.key((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), list = this.cells.get(c); if (list) list.push(...a, ...b); else this.cells.set(c, [...a, ...b]) }
    }
  }
  private key(x: number, z: number): number { return Math.floor(x / 8) * 100003 + Math.floor(z / 8) }
  /** Distance to the first one on the way, or `far` */
  first(x: number, z: number, dx: number, dz: number, far: number): number {
    let best = far
    const seen = new Set<number>()
    for (let d = 0; d <= far + 4; d += 4) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const c = this.key(x + dx * d + i * 8, z + dz * d + j * 8)
      if (seen.has(c)) continue
      seen.add(c)
      const l = this.cells.get(c) ?? []
      for (let q = 0; q < l.length; q += 4) {
        const ax = l[q]! - x, az = l[q + 1]! - z, vx = l[q + 2]! - l[q]!, vz = l[q + 3]! - l[q + 1]!, den = dx * vz - dz * vx
        if (Math.abs(den) < 1e-9) continue
        const t = (ax * vz - az * vx) / den, u = (ax * dz - az * dx) / den
        if (u >= 0 && u <= 1 && t > 0 && t < best) best = t
      }
    }
    return best
  }
}
/** Distance to where the surface stops for more than .3 m, NaN if not on it */
export function cast(gr: Has, x: number, z: number, dx: number, dz: number, far = 20): number {
  let last = -1
  const end = (d: number) => (gr.walls ? gr.walls.first(x, z, dx, dz, d) : d)
  for (let d = 0; d <= far; d += 0.1) { if (gr.has(x + dx * d, z + dz * d)) last = d; else if (d - last > 0.35) return last < 0 ? NaN : end(last) }
  return end(far)
}
export interface Link { e: Edge; fwd: boolean }
/** Streets: pieces joined end to end where they go straight on */
export function streets(): Link[][] {
  const next = new Map<string, Link>() // edge id + end node side -> following piece
  const dir = (e: Edge, n: number) => { const p = g.pointAt(e, e.a === n ? Math.min(6, e.len) : Math.max(0, e.len - 6)), x = p.x - g.nodeX[n]!, z = p.z - g.nodeZ[n]!, l = Math.hypot(x, z) || 1; return [x / l, z / l] }
  g.byNode.forEach((ids, n) => {
    const c: [number, number, number][] = []
    for (const i of ids) for (const j of ids) if (i < j) {
      const a = g.edges[i]!, b = g.edges[j]!; if (a.a === a.b || b.a === b.b || i === j) continue
      if (a.oneway && b.oneway && (a.b === n) === (b.b === n)) continue
      const u = dir(a, n), v = dir(b, n), s = -(u[0]! * v[0]! + u[1]! * v[1]!)
      // Where only one road goes on, it is the same street however sharp the bend
      if (s > 0.8 || ids.length === 2) c.push([s + (a.name === b.name ? 0.3 : 0) + (a.oneway === b.oneway ? 0.1 : 0) + (a.cls === b.cls ? 0.05 : 0), i, j])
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
export const areaOf = (r: ArrayLike<number>) => { let a = 0; for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length; a += r[i]! * r[j + 1]! - r[j]! * r[i + 1]! } return Math.abs(a) / 2 }
const SMALL = 250, THIN = 2
/** Area over half the outline */
export const widthOf = (r: ArrayLike<number>) => { let round = 0; for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length; round += Math.hypot(r[j]! - r[i]!, r[j + 1]! - r[i + 1]!) } return (2 * areaOf(r)) / (round || 1) }
/** An island longer than this keeps two roads apart, however small it is, in metres */
const LONG = 40
const nameOf = (r: ArrayLike<number>) => `${r[0]},${r[1]},${r.length}`
/** The long ones. The survey cuts them where a bridge starts, so pieces that touch are one island. */
const long = (() => {
  const rings = [...new Map(fixed.flatMap((s) => (s.kind === 'island' ? [s.rings[0]!] : s.kind === 'road' ? s.rings.slice(1) : [])).map((r) => [nameOf(r), r] as const)).values()].filter((r) => widthOf(r) >= THIN && areaOf(r) < SMALL)
  const group = rings.map((_, i) => i), top = (i: number): number => { while (group[i] !== i) i = group[i]!; return i }
  // Both pieces have the corners of the cut, so looking at the corners is enough.
  const cells = new Map<string, [number, number, number][]>()
  rings.forEach((r, k) => { for (let i = 0; i < r.length; i += 2) {
    const x = r[i]!, z = r[i + 1]!, a = Math.floor(x), b = Math.floor(z)
    for (let p = a - 1; p <= a + 1; p++) for (let q = b - 1; q <= b + 1; q++) for (const [o, ox, oz] of cells.get(`${p},${q}`) ?? []) if (o !== k && Math.hypot(ox - x, oz - z) < 0.35) group[top(k)] = top(o)
    const list = cells.get(`${a},${b}`); if (list) list.push([k, x, z]); else cells.set(`${a},${b}`, [[k, x, z]])
  } })
  const box = new Map<number, [number, number, number, number]>()
  rings.forEach((r, k) => { const t = top(k), b = box.get(t) ?? [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < r.length; i += 2) { b[0] = Math.min(b[0], r[i]!); b[1] = Math.min(b[1], r[i + 1]!); b[2] = Math.max(b[2], r[i]!); b[3] = Math.max(b[3], r[i + 1]!) } box.set(t, b) })
  return new Set(rings.filter((_, k) => { const b = box.get(top(k))!; return Math.hypot(b[2] - b[0], b[3] - b[1]) > LONG }).map(nameOf))
})()
/** Islands that don't shape the road around them: small ones, and thin ones that a car can drive over */
const inRoad = (r: ArrayLike<number>) => widthOf(r) < THIN || (areaOf(r) < SMALL && !long.has(nameOf(r)))
const filled = (lv: (l: number) => boolean) => new Ground(fixed.filter((s) => lv(s.level) && (s.kind === 'road' || s.kind === 'tram' || (s.kind === 'island' && inRoad(s.rings[0]!)))).map((s) => ({ ...s, kind: 'road', rings: s.rings.filter((r, i) => !i || !inRoad(r)) })) as any)
const f0 = filled((l) => l === 0), f1 = filled((l) => l > 0)
export const pkaShapes = JSON.parse(readFileSync(R + 'data/raw/prague/parking.json', 'utf8')).elements.filter((e: any) => ['street_side', 'lane', 'on_kerb', 'half_on_kerb'].includes(e.tags.parking) && !(Number(e.tags.layer) < 0)).map((e: any) => new Float64Array(e.geometry.flatMap((p: any) => proj.fromLonLat(p.lon, p.lat))))
export const pka = new Ground(pkaShapes.map((r: any) => ({ kind: 'parking', level: 0, rings: [r] })) as any)
/** How much of the road parked cars take, in metres. In bays and on the pavement (street_side, on_kerb) they take nothing. */
const takes = (p: Parked | null): number => (p ? ({ lane: 1, yes: 1, half_on_kerb: 0.5 }[p.kind] ?? 0) * (p.how === 'perpendicular' ? 4.8 : p.how === 'diagonal' ? 4.3 : 2) : 0)
/** The same for the left and right of every road, from its tags */
export const tagged: [number, number][] = (parked as [Parked | null, Parked | null][]).map(([l, r]) => [takes(l), takes(r)])
/** Half the width of a road without a survey: from its width tag, or else from its lanes */
export const halfOf = (e: Edge): number => (widths[e.id] ? widths[e.id] / 2 : e.half)
/** Parking in the survey. It lies outside of its roads. */
export const pks = new Ground(shapes.filter((s) => s.kind === 'parking').map((s) => ({ ...s, kind: 'road' })) as any)
export interface Has { has(x: number, z: number): boolean; walls?: Walls }
const walls = (lv: (l: number) => boolean) => new Walls([...fixed, ...middleBarriers(g)].filter((s) => s.kind === 'barrier' && lv(s.level)))
const w0 = walls((l) => l === 0), w1 = walls((l) => l > 0)
export const kerb0: Has = { has: (x, z) => f0.has(x, z), walls: w0 }, kerb1: Has = { has: (x, z) => f1.has(x, z), walls: w1 }
export const free0: Has = { walls: w0, has: (x, z) => f0.has(x, z) && !pka.has(x, z) }
/** Whether an island stays in the road as an obstacle. Larger and longer ones are edges of the road. */
export const isSmallIsland = (r: ArrayLike<number>, least = 3): boolean => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]!); x1 = Math.max(x1, r[i]!); z0 = Math.min(z0, r[i + 1]!); z1 = Math.max(z1, r[i + 1]!) }
  return areaOf(r) < SMALL && areaOf(r) > least && widthOf(r) >= THIN && Math.hypot(x1 - x0, z1 - z0) <= LONG && !long.has(nameOf(r))
}
/** Islands that stay in the road, and stop the car */
export const islands = shapes.filter((s) => s.level === 0).flatMap((s) => (s.kind === 'island' ? [s.rings[0]!] : s.kind === 'road' ? s.rings.slice(1) : [])).filter((r) => isSmallIsland(r))
