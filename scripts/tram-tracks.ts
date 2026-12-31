import type { Edge, Graph } from '../src/core/graph.ts'
import { Ground, type Shape } from './measure-kerbs.ts'

/**
 * The survey draws tram tracks as a surface of their own, next to the road.
 * Cars may use them where the rails lie in the lanes of a street, and where a
 * street crosses them. Everywhere else they belong to the trams.
 */

/** A street that meets the tracks at more than this angle crosses them (cosine) */
const ALONG = 0.9
/** Room beside the lanes of a street that crosses, so a car can turn there */
const TURN = 4.5
/** A street is on the tracks for this long at most when it crosses them. Counts where no track is mapped. */
const ACROSS = 14
/** Tracks belong to a street with its middle this close at most */
const NEAR = 14
/** The mapped line of a track is this far off at most */
const TRACK = 4
/** Tracks end within this many metres along a street that crosses them */
const WIDEST = 24
const CELL = 16

/** A piece of a mapped track. `only` when just trams and buses may use it. */
export interface Track { ax: number; az: number; bx: number; bz: number; only: boolean }

const key = (i: number, j: number) => (i + 50000) * 100001 + j + 50000

function toSegment(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az, u = Math.min(1, Math.max(0, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)))
  return Math.hypot(ax + vx * u - x, az + vz * u - z)
}

/** Pieces of line by place, each at most a few metres long */
class Lines<T extends { ax: number; az: number; bx: number; bz: number }> {
  private readonly cells = new Map<number, T[]>()

  add(t: T): void {
    const k = key(Math.floor((t.ax + t.bx) / 2 / CELL), Math.floor((t.az + t.bz) / 2 / CELL)), list = this.cells.get(k)
    if (list) list.push(t)
    else this.cells.set(k, [t])
  }

  /** Everything within a cell's size */
  * around(x: number, z: number): Generator<{ line: T; d: number }> {
    const i = Math.floor(x / CELL), j = Math.floor(z / CELL)
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++)
      for (const line of this.cells.get(key(a, b)) ?? []) yield { line, d: toSegment(x, z, line.ax, line.az, line.bx, line.bz) }
  }
}

/** Where every metre line in z runs inside a surface, as pairs of x */
function rows(rings: Float64Array[]): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const r of rings) for (let i = 0; i + 3 < r.length; i += 2) {
    const ax = r[i]!, az = r[i + 1]!, bx = r[i + 2]!, bz = r[i + 3]!
    for (let j = Math.ceil(Math.min(az, bz)); j < Math.max(az, bz); j++) {
      const x = ax + ((j - az) / (bz - az)) * (bx - ax), list = out.get(j)
      if (list) list.push(x)
      else out.set(j, [x])
    }
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}

/**
 * Gives every surface with tracks its open part, and lines where that ends.
 * `rails` says for each street if it has the rails in its lanes.
 */
export function openTracks(g: Graph, shapes: Shape[], rails: boolean[], tracks: Track[]): Shape[] {
  const upper = shapes.filter((s) => s.level > 0), lower = shapes.filter((s) => s.level <= 0)
  const [above, below] = [upper, lower].map((l) => new Ground(l.filter((s) => s.kind === 'road'))) as [Ground, Ground]
  return [...openLevel(g, lower, rails, tracks, below, above), ...openLevel(g, upper, rails, tracks, above, null)]
}

/** The same for the ground, or for everything above it. `over` has the roads above, if there are any. */
function openLevel(g: Graph, shapes: Shape[], rails: boolean[], tracks: Track[], own: Ground, over: Ground | null): Shape[] {
  const lines = new Lines<Track>()
  for (const t of tracks) {
    const n = Math.max(1, Math.ceil(Math.hypot(t.bx - t.ax, t.bz - t.az) / 8)), at = (k: number) => [t.ax + ((t.bx - t.ax) * k) / n, t.az + ((t.bz - t.az) * k) / n] as const
    for (let k = 0; k < n; k++) { const [ax, az] = at(k), [bx, bz] = at(k + 1); lines.add({ ax, az, bx, bz, only: t.only }) }
  }
  const track = (x: number, z: number): Track | null => {
    let best: Track | null = null, d = TRACK
    for (const o of lines.around(x, z)) if (o.d < d) { d = o.d; best = o.line }
    return best
  }
  const along = (t: Track, tx: number, tz: number) => Math.abs((t.bx - t.ax) * tx + (t.bz - t.az) * tz) / (Math.hypot(t.bx - t.ax, t.bz - t.az) || 1) > ALONG
  const street = (e: Edge) => {
    if (!e.bridge) return !e.tunnel
    const p = g.pointAt(e, e.len / 2)
    return own.has(p.x, p.z) && !over?.has(p.x, p.z)
  }

  // Where streets cross tracks
  const crossings = new Lines<{ ax: number; az: number; bx: number; bz: number; room: number }>()
  const surfaces = new Map<number, [number, number][]>()
  for (const s of shapes) if (s.kind === 'tram') for (const [j, xs] of rows(s.rings)) {
    const list = surfaces.get(j) ?? []
    for (let q = 0; q + 1 < xs.length; q += 2) list.push([xs[q]!, xs[q + 1]!])
    surfaces.set(j, list)
  }
  const onTracks = (x: number, z: number) => surfaces.get(Math.round(z))?.some(([a, b]) => x > a && x < b) ?? false
  /** Whether the street is on a bridge here, although the map does not say so. Then there is no road beside the tracks, only above. */
  const passesOver = (e: Edge, s: number): boolean => {
    const p = g.pointAt(e, s)
    if (!over?.has(p.x, p.z)) return false
    return ![-1, 1].some((by) => {
      for (let d = 1; d <= WIDEST; d++) {
        const q = g.pointAt(e, s + d * by)
        if (!onTracks(q.x, q.z)) return !over.has(q.x, q.z) && own.has(q.x + q.tx * by, q.z + q.tz * by)
      }
      return false
    })
  }
  for (const e of g.edges) if (street(e)) for (let s = 0; s <= e.len; s += 2) {
    const p = g.pointAt(e, s), t = track(p.x, p.z)
    if (!onTracks(p.x, p.z) || passesOver(e, s)) continue
    if (t ? along(t, p.tx, p.tz) : onTracks(p.x + p.tx * ACROSS / 2, p.z + p.tz * ACROSS / 2) || onTracks(p.x - p.tx * ACROSS / 2, p.z - p.tz * ACROSS / 2)) continue
    crossings.add({ ax: p.x - p.tx * 3, az: p.z - p.tz * 3, bx: p.x + p.tx * 3, bz: p.z + p.tz * 3, room: Math.max(...e.sides) + TURN })
  }

  /** Above zero where cars may go, and about the distance to where that ends */
  const measure = (x: number, z: number): number => {
    let open = -1
    for (const { line, d } of crossings.around(x, z)) open = Math.max(open, line.room - d)
    if (open > 0) return open
    const t = track(x, z)
    if (t?.only) return open
    let nearest: Edge | null = null, d = NEAR
    for (const e of g.near(x, z, NEAR)) {
      if (!street(e)) continue
      const p = g.project(e, x, z)
      if (p.d < d && (!t || along(t, p.tx, p.tz))) { d = p.d; nearest = e }
    }
    return nearest && rails[nearest.id] ? 1 : open
  }
  const known = new Map<number, number>()
  const value = (i: number, j: number): number => {
    let v = known.get(key(i, j))
    if (v === undefined) known.set(key(i, j), v = measure(i, j) || 0.001)
    return v
  }
  const open = (x: number, z: number): boolean => {
    const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j
    return (value(i, j) * (1 - u) + value(i + 1, j) * u) * (1 - v) + (value(i, j + 1) * (1 - u) + value(i + 1, j + 1) * u) * v > 0
  }

  const out: Shape[] = []
  for (const s of shapes) {
    if (s.kind !== 'tram') { out.push(s); continue }
    out.push({ ...s, open })
    for (const [j, xs] of rows(s.rings)) for (let q = 0; q + 1 < xs.length; q += 2) for (let i = Math.floor(xs[q]!); i <= Math.floor(xs[q + 1]!); i++) {
      // The line between open and closed corners of one square metre
      const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const, cut: number[] = []
      for (let k = 0; k < 4; k++) {
        const [ax, az] = c[k]!, [bx, bz] = c[(k + 1) % 4]!, a = value(ax, az), b = value(bx, bz)
        if (a > 0 !== b > 0) cut.push(ax + ((bx - ax) * a) / (a - b), az + ((bz - az) * a) / (a - b))
      }
      const mid = (cut[0]! + cut[2]!) / 2
      if (cut.length >= 4 && mid >= xs[q]! && mid <= xs[q + 1]!) out.push({ kind: 'limit', level: s.level, rings: [Float64Array.from(cut.slice(0, 4))] })
    }
  }
  return out
}
