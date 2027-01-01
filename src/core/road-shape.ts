import type { Edge, Graph } from './graph.ts'

/**
 * The shape of every road, made by `scripts/roads/build.ts`: both of its sides
 * every few metres, a curve for every corner of a junction, and the islands.
 */
export const SHAPE_STEP = 2
export const SHAPE_VERSION = 1
/** Points along the curve of a corner */
const BITS = 16
export const shapeSamples = (len: number) => Math.max(2, Math.ceil(len / SHAPE_STEP) + 1)

export interface RawShape {
  /** Left x, z and right x, z per sample of every edge, in cm from the line of the road */
  sides: Int16Array
  /** The node, number of points along the road before and after the curve, then x, z in cm from the node: start, two handles and end of the curve, and those points */
  corners: Int32Array
  /** Number of points, then x, z of each in cm */
  islands: Int32Array
}

export function packShape(s: RawShape): Uint8Array {
  const head = Int32Array.of(SHAPE_VERSION, s.sides.length, s.corners.length, s.islands.length)
  return new Uint8Array(Buffer.concat([head, s.corners, s.islands, s.sides].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength))))
}

/** Sides of a road, as x, z pairs from its start to its end */
export interface Ribbon { left: Float64Array; right: Float64Array; n: number }
/** A piece of junction, as x, z pairs all around it. Only the part from `from` to `to` is an edge. */
export interface Fan { ring: Float64Array; from: number; to: number }

export class RoadShape {
  private readonly g: Graph
  private readonly raw: RawShape
  private readonly start: Uint32Array
  private readonly ribbons = new Map<number, Ribbon>()
  private readonly fans = new Map<number, Fan[]>()
  private readonly islands = new Map<string, Float64Array[]>()

  constructor(g: Graph, bytes: Uint8Array) {
    // Typed arrays have to start at a multiple of 4.
    const buf = bytes.slice().buffer, [version, sides, corners, islands] = new Int32Array(buf, 0, 4) as unknown as [number, number, number, number]
    this.g = g
    this.start = new Uint32Array(g.edges.length)
    let at = 0
    for (const e of g.edges) { this.start[e.id] = at; at += shapeSamples(e.len) * 4 }
    if (version !== SHAPE_VERSION || sides !== at) throw new Error('The road shapes do not belong to this road map. Run "npm run city".')
    this.raw = { corners: new Int32Array(buf, 16, corners), islands: new Int32Array(buf, 16 + corners * 4, islands), sides: new Int16Array(buf, 16 + (corners + islands) * 4, sides) }
    const c = this.raw.corners
    for (let i = 0; i < c.length; i += 11 + (c[i + 1]! + c[i + 2]!) * 2) {
      const n = c[i]!, x = g.nodeX[n]!, z = g.nodeZ[n]!, a = c[i + 1]!, b = c[i + 2]!, p = Array.from({ length: 8 }, (_, k) => c[i + 3 + k]! / 100)
      const ring = [x, z], more = (k: number) => ring.push(x + c[i + 11 + k * 2]! / 100, z + c[i + 12 + k * 2]! / 100)
      for (let k = 0; k < a; k++) more(k)
      for (let k = 0; k <= BITS; k++) {
        const t = k / BITS, u = 1 - t, w = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3]
        ring.push(x + w.reduce((s, v, j) => s + v * p[j * 2]!, 0), z + w.reduce((s, v, j) => s + v * p[j * 2 + 1]!, 0))
      }
      for (let k = b - 1; k >= 0; k--) more(a + k)
      const fan: Fan = { ring: Float64Array.from(ring), from: (1 + a) * 2, to: (1 + a + BITS) * 2 }
      const list = this.fans.get(n)
      if (list) list.push(fan)
      else this.fans.set(n, [fan])
    }
    const s = this.raw.islands
    for (let i = 0; i < s.length; i += 1 + s[i]! * 2) {
      const ring = Float64Array.from(s.subarray(i + 1, i + 1 + s[i]! * 2), (v) => v / 100), k = this.cell(ring[0]!, ring[1]!), list = this.islands.get(k)
      if (list) list.push(ring)
      else this.islands.set(k, [ring])
    }
  }

  private cell(x: number, z: number): string {
    return `${Math.floor(x / 100)},${Math.floor(z / 100)}`
  }

  ribbon(e: Edge): Ribbon {
    let r = this.ribbons.get(e.id)
    if (r) return r
    const n = shapeSamples(e.len), from = this.start[e.id]!, s = this.raw.sides
    r = { n, left: new Float64Array(n * 2), right: new Float64Array(n * 2) }
    for (let i = 0; i < n; i++) {
      const p = this.g.pointAt(e, (i / (n - 1)) * e.len), k = from + i * 4
      r.left[i * 2] = p.x + s[k]! / 100; r.left[i * 2 + 1] = p.z + s[k + 1]! / 100
      r.right[i * 2] = p.x + s[k + 2]! / 100; r.right[i * 2 + 1] = p.z + s[k + 3]! / 100
    }
    this.ribbons.set(e.id, r)
    return r
  }

  fansAt(node: number): Fan[] {
    return this.fans.get(node) ?? []
  }

  /** Islands around a spot. They are small, so their first point is close too. */
  islandsNear(x: number, z: number, r: number): Float64Array[] {
    const out: Float64Array[] = [], reach = r + 60
    for (let i = Math.floor((x - reach) / 100); i <= Math.floor((x + reach) / 100); i++) for (let j = Math.floor((z - reach) / 100); j <= Math.floor((z + reach) / 100); j++)
      out.push(...this.islands.get(`${i},${j}`) ?? [])
    return out.filter((ring) => { for (let i = 0; i < ring.length; i += 2) if (Math.abs(ring[i]! - x) < r && Math.abs(ring[i + 1]! - z) < r) return true; return false })
  }

  /** How far a spot is from the closer side of a road. Negative outside of it. Only looks at the part around `along`. */
  depth(e: Edge, along: number, x: number, z: number): number {
    const { left, right, n } = this.ribbon(e), at = Math.round((along / (e.len || 1)) * (n - 1))
    let d = Infinity, inside = false
    for (let i = Math.max(0, at - 5); i < Math.min(n - 1, at + 5); i++) {
      d = Math.min(d, toSegment(left, i * 2, x, z), toSegment(right, i * 2, x, z))
      inside ||= inQuad(left, right, i * 2, x, z)
    }
    return inside ? d : -d
  }
}

export function toSegment(l: Float64Array, i: number, x: number, z: number): number {
  const ax = l[i]!, az = l[i + 1]!, ux = l[i + 2]! - ax, uz = l[i + 3]! - az
  const t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
  return Math.hypot(ax + ux * t - x, az + uz * t - z)
}

const turn = (ax: number, az: number, bx: number, bz: number, x: number, z: number) => (bx - ax) * (z - az) - (bz - az) * (x - ax)
/** The quad can be folded on the inside of a tight bend, so it counts as two triangles. */
export function inQuad(l: Float64Array, r: Float64Array, i: number, x: number, z: number): boolean {
  return inTriangle(l[i]!, l[i + 1]!, l[i + 2]!, l[i + 3]!, r[i]!, r[i + 1]!, x, z) || inTriangle(r[i]!, r[i + 1]!, l[i + 2]!, l[i + 3]!, r[i + 2]!, r[i + 3]!, x, z)
}
function inTriangle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, x: number, z: number): boolean {
  const u = turn(ax, az, bx, bz, x, z), v = turn(bx, bz, cx, cz, x, z), w = turn(cx, cz, ax, az, x, z)
  return (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) || (u <= 1e-9 && v <= 1e-9 && w <= 1e-9)
}
export function inRing(r: Float64Array, x: number, z: number): boolean {
  let odd = false
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1]! > z !== r[j + 1]! > z && x < r[i]! + ((z - r[i + 1]!) / (r[j + 1]! - r[i + 1]!)) * (r[j]! - r[i]!)) odd = !odd
  return odd
}
