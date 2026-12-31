import { smoothCurve } from './smooth.ts'
import type { Terrain } from './terrain.ts'

/** A bank hangs over the road from this height on. Lower down it would only be in the way. */
export const HANGS_AT = 3.2
/** The edge of a bank is raised to at most this height, so it stays level on a cliff */
const EDGE = 6
/** The road below a bank is looked for within this distance */
const SEARCH = 6

export interface Bank {
  /** Height of the surface above the road, in metres above sea level */
  top: number
  /** Limit for `top` when it gets smoothed */
  most: number
  /** Metres above the closest low ground. The bank ends where this drops below `HANGS_AT`. */
  rise: number
  /** Free height below the surface. Zero where the bank simply is the ground. */
  gap: number
}

/** The ground that hangs over a road at a tunnel mouth, or null where there is none. */
export function bankAt(t: Terrain, x: number, z: number): Bank | null {
  const raw = t.bank(x, z)
  if (raw === null) return null
  const gap = raw - t.at(x, z)
  let low = raw - gap, high = raw
  for (let k = 0; k < 16; k++) {
    const a = (k / 8) * Math.PI, r = k % 2 ? SEARCH : SEARCH / 2
    low = Math.min(low, t.at(x + Math.cos(a) * r, z + Math.sin(a) * r))
    if (k % 2 === 0) high = Math.max(high, t.bank(x + Math.cos(a) * 2, z + Math.sin(a) * 2) ?? raw)
  }
  // The scan turns walls into short ramps. Undo that, but only over the road.
  const most = Math.max(raw, low + EDGE)
  return { most, top: raw + (Math.min(high, most) - raw) * Math.min(1, Math.max(0, gap / 2)), rise: raw - low, gap }
}

/** Points per terrain cell along each side, about a metre apart */
const FINE = 8
/** The scan is noisy, so each point is averaged with others this far away */
const BLUR = 4.5
/** Bumps in the edge shorter than this are noise, seen from above and in its height */
const WAVE = 28
const WAVE_UP = 55
/** An edge this far off the curve is a dent in the data */
const DENT = 1
const DENT_UP = 0.4
/** Patches and holes smaller than this go, in square metres */
const SPECK = 60
/** The surface takes over the height of the edge within this distance */
const BAND = 6

/** A point of the smoothed surface */
export interface Surface {
  top: number
  /** Above `HANGS_AT` where the bank is, below it past the edge. Close to the edge it grows by one per metre. */
  rise: number
  gap: number
}

/** One connected bank on a grid. Points outside have no `rise`. */
interface Field {
  x0: number
  z0: number
  w: number
  h: number
  top: Float32Array
  rise: Float32Array
  gap: Float32Array
}

/** The banks with a smooth edge. Each one is worked out as a whole, the first time it is needed. */
export class Banks {
  private readonly t: Terrain
  /** Terrain cell to its bank */
  private readonly fields = new Map<number, Field>()

  constructor(t: Terrain) {
    this.t = t
  }

  at(x: number, z: number): Surface | null {
    const { x0, z0, dx, dz, w } = this.t.meta
    const i = Math.floor((x - x0) / dx), j = Math.floor((z - z0) / dz)
    if (!this.t.hasBank(i, j)) return null
    const f = this.fields.get(j * w + i) ?? this.build(i, j)
    const u = (x - f.x0) / (dx / FINE), v = (z - f.z0) / (dz / FINE), a = Math.floor(u), b = Math.floor(v)
    const out = { top: 0, rise: 0, gap: 0 }
    let sum = 0
    for (const [p, q, weight] of [
      [a, b, (1 - u + a) * (1 - v + b)], [a + 1, b, (u - a) * (1 - v + b)],
      [a, b + 1, (1 - u + a) * (v - b)], [a + 1, b + 1, (u - a) * (v - b)],
    ] as const) {
      const k = q * f.w + p
      if (p < 0 || q < 0 || p >= f.w || q >= f.h || Number.isNaN(f.rise[k]!)) continue
      const m = weight + 1e-9
      sum += m; out.top += f.top[k]! * m; out.rise += f.rise[k]! * m; out.gap += f.gap[k]! * m
    }
    return sum ? { top: out.top / sum, rise: out.rise / sum, gap: out.gap / sum } : null
  }

  private build(i: number, j: number): Field {
    const { t } = this, { meta } = t, cells: [number, number][] = [[i, j]], seen = new Set([j * meta.w + i])
    for (const [a, b] of cells) for (let q = b - 1; q <= b + 1; q++) for (let p = a - 1; p <= a + 1; p++) {
      if (seen.has(q * meta.w + p) || !t.hasBank(p, q)) continue
      seen.add(q * meta.w + p)
      cells.push([p, q])
    }
    let i0 = i, i1 = i, j0 = j, j1 = j
    for (const [a, b] of cells) { i0 = Math.min(i0, a); i1 = Math.max(i1, a); j0 = Math.min(j0, b); j1 = Math.max(j1, b) }
    const sx = meta.dx / FINE, sz = meta.dz / FINE, w = (i1 - i0 + 1) * FINE + 1, h = (j1 - j0 + 1) * FINE + 1
    const f: Field = {
      x0: meta.x0 + i0 * meta.dx, z0: meta.z0 + j0 * meta.dz, w, h,
      top: new Float32Array(w * h), rise: new Float32Array(w * h).fill(NaN), gap: new Float32Array(w * h),
    }
    for (const k of seen) this.fields.set(k, f)

    const rough: (Bank | null)[] = Array(w * h).fill(null)
    for (const [a, b] of cells) for (let q = 0; q <= FINE; q++) for (let p = 0; p <= FINE; p++) {
      const k = ((b - j0) * FINE + q) * w + (a - i0) * FINE + p
      rough[k] ??= bankAt(t, f.x0 + (k % w) * sx, f.z0 + Math.floor(k / w) * sz)
    }
    const soft = Math.round(BLUR / sx), blur: [number, number, number][] = []
    for (let b = -soft; b <= soft; b++) for (let a = -soft; a <= soft; a++) blur.push([a, b, Math.exp(-2 * (a * a + b * b) / (soft * soft))])
    rough.forEach((p, k) => {
      if (!p) return
      let weight = 0, top = 0, rise = 0
      const x = k % w, z = Math.floor(k / w)
      for (const [a, b, m] of blur) {
        const q = x + a < 0 || x + a >= w ? null : rough[(z + b) * w + x + a]
        if (!q) continue
        weight += m; top += Math.min(q.top, p.most) * m; rise += Math.min(q.rise, HANGS_AT * 2) * m
      }
      f.top[k] = top / weight; f.rise[k] = rise / weight; f.gap[k] = p.gap
    })
    this.despeckle(f, sx * sz)
    const held = this.straighten(f, sx, sz)
    rough.forEach((p, k) => {
      if (!p) return
      // Where the bank is plain ground, it has to stay exactly on it.
      const loose = Math.max(held[k]!, Math.min(1, Math.max(0, p.gap / 2)))
      f.top[k] = p.top + (f.top[k]! - p.top) * loose
      const below = t.at(f.x0 + (k % w) * sx, f.z0 + Math.floor(k / w) * sz)
      f.gap[k] = Math.max(p.gap, (f.top[k]! - below) * held[k]!)
    })
    return f
  }

  /** Removes small patches and closes small holes. */
  private despeckle(f: Field, area: number): void {
    const seen = new Uint8Array(f.rise.length)
    for (let k = 0; k < seen.length; k++) {
      if (seen[k] || Number.isNaN(f.rise[k]!)) continue
      const up = f.rise[k]! >= HANGS_AT, patch = [k]
      seen[k] = 1
      for (const p of patch) for (const q of [p % f.w ? p - 1 : -1, (p + 1) % f.w ? p + 1 : -1, p - f.w, p + f.w]) {
        if (q < 0 || q >= seen.length || seen[q] || Number.isNaN(f.rise[q]!) || f.rise[q]! >= HANGS_AT !== up) continue
        seen[q] = 1
        patch.push(q)
      }
      if (patch.length * area < SPECK) for (const p of patch) f.rise[p] = HANGS_AT + (up ? -0.1 : 0.1)
    }
  }

  /** Fits a smooth curve to every edge, and moves the surface to that curve. Returns how firmly each point is held by it. */
  private straighten(f: Field, sx: number, sz: number): Float32Array {
    const { w } = f, best = new Float32Array(f.rise.length).fill(Infinity)
    const side = new Float32Array(best.length), height = new Float32Array(best.length), held = new Float32Array(best.length)
    const read = (a: Float32Array, x: number, z: number) => {
      const p = Math.round(x / sx), q = Math.round(z / sz), k = q * w + p
      return p < 0 || q < 0 || p >= w || q >= f.h || Number.isNaN(f.rise[k]!) ? null : a[k]!
    }
    for (const { line, closed } of edges(f, sx, sz)) {
      const curve = smoothCurve(line, WAVE, DENT, closed), n = curve.length
      if (n < 3) continue
      const next = (i: number, by: number) => curve[closed ? (i + by + n) % n : Math.min(n - 1, Math.max(0, i + by))]!
      const normals = curve.map((_, i) => {
        const a = next(i, -1), b = next(i, 1), d = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) || 1
        return [-(b[1]! - a[1]!) / d, (b[0]! - a[0]!) / d] as const
      })
      // Which side the bank is on
      let vote = 0
      curve.forEach(([x, z], i) => {
        const [a, b] = normals[i]!
        vote += (read(f.rise, x! + a * 3, z! + b * 3) ?? HANGS_AT) - (read(f.rise, x! - a * 3, z! - b * 3) ?? HANGS_AT)
      })
      const s = vote < 0 ? -1 : 1
      // The height just behind the edge, because the scan already slopes down at the edge itself
      let known = NaN
      const tops = curve.map(([x, z], i) => [read(f.top, x! + normals[i]![0] * s * 2.5, z! + normals[i]![1] * s * 2.5) ?? read(f.top, x!, z!) ?? NaN])
      for (const pass of [tops, [...tops].reverse()]) for (const v of pass) { if (Number.isNaN(v[0]!)) v[0] = known; known = v[0]! }
      const level = smoothCurve(tops, WAVE_UP, DENT_UP, closed)
      // Only where there is a road below. Elsewhere the edge lies on the ground.
      const free = curve.map(([x, z], i) => Math.max(...[0, 2, 4].map((d) => read(f.gap, x! + normals[i]![0] * s * d, z! + normals[i]![1] * s * d) ?? 0)))
      const hold = free.map((_, i) => {
        let sum = 0
        for (let d = -4; d <= 4; d++) sum += Math.min(1, free[closed ? (i + d + n * 4) % n : Math.min(n - 1, Math.max(0, i + d))]! / 2)
        return sum / 9
      })
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const j = (i + 1) % n, [ax, az] = curve[i]!, [bx, bz] = curve[j]!
        const ex = bx! - ax!, ez = bz! - az!, len = ex * ex + ez * ez || 1e-9
        const p1 = Math.min(w - 1, Math.floor((Math.max(ax!, bx!) + BAND) / sx)), q1 = Math.min(f.h - 1, Math.floor((Math.max(az!, bz!) + BAND) / sz))
        for (let q = Math.max(0, Math.ceil((Math.min(az!, bz!) - BAND) / sz)); q <= q1; q++) for (let p = Math.max(0, Math.ceil((Math.min(ax!, bx!) - BAND) / sx)); p <= p1; p++) {
          const x = p * sx - ax!, z = q * sz - az!, raw = (x * ex + z * ez) / len, u = Math.min(1, Math.max(0, raw))
          // Past an open end there is no edge.
          if (!closed && ((i === 0 && raw < 0) || (i === n - 2 && raw > 1))) continue
          const ox = x - ex * u, oz = z - ez * u, d = Math.hypot(ox, oz), k = q * w + p
          if (d >= best[k]!) continue
          best[k] = d
          const a = normals[i]!, b = normals[j]!
          side[k] = (ox * (a[0] + (b[0] - a[0]) * u) + oz * (a[1] + (b[1] - a[1]) * u)) * s < 0 ? -1 : 1
          height[k] = level[i]![0]! + (level[j]![0]! - level[i]![0]!) * u
          held[k] = hold[i]! + (hold[j]! - hold[i]!) * u
        }
      }
    }
    for (let k = 0; k < best.length; k++) {
      if (best[k]! > BAND || Number.isNaN(f.rise[k]!)) { held[k] = 0; continue }
      const d = best[k]! * side[k]!, u = Math.min(1, Math.max(0, d / BAND))
      f.rise[k] = HANGS_AT + d
      f.top[k] = height[k]! + (f.top[k]! - height[k]!) * u * u * (3 - 2 * u)
      held[k]! *= 1 - u
    }
    return held
  }
}

/** Where a bank ends, as lines with a point every metre. */
function edges(f: Field, sx: number, sz: number): { line: number[][]; closed: boolean }[] {
  const { w, h, rise } = f, points = new Map<number, number[]>(), links = new Map<number, number[]>()
  // Each crossing lies between two grid points, and belongs to the two triangles that share them.
  const cross = (a: number, b: number) => {
    const lo = Math.min(a, b), hi = Math.max(a, b), id = lo * 4 + (hi - lo === 1 ? 0 : hi - lo === w ? 1 : 2)
    if (!points.has(id)) {
      const u = (HANGS_AT - rise[lo]!) / (rise[hi]! - rise[lo]!)
      const x = (lo % w) + ((hi % w) - (lo % w)) * u, z = Math.floor(lo / w) + (Math.floor(hi / w) - Math.floor(lo / w)) * u
      points.set(id, [x * sx, z * sz])
      links.set(id, [])
    }
    return id
  }
  const triangle = (...t: [number, number, number]) => {
    if (t.some((k) => Number.isNaN(rise[k]!))) return
    const ids = t.flatMap((a, i) => { const b = t[(i + 1) % 3]!; return rise[a]! >= HANGS_AT !== rise[b]! >= HANGS_AT ? [cross(a, b)] : [] })
    if (ids.length === 2) { links.get(ids[0]!)!.push(ids[1]!); links.get(ids[1]!)!.push(ids[0]!) }
  }
  for (let q = 0; q < h - 1; q++) for (let p = 0; p < w - 1; p++) {
    const a = q * w + p
    triangle(a, a + w, a + 1)
    triangle(a + 1, a + w, a + w + 1)
  }
  const used = new Set<number>(), out: { line: number[][]; closed: boolean }[] = []
  const follow = (from: number) => {
    const chain: number[] = []
    for (let id: number | undefined = from; id !== undefined; id = links.get(id)!.find((n) => !used.has(n))) { used.add(id); chain.push(id) }
    return chain
  }
  // Open lines first, from one of their ends. What is left goes round.
  const starts = [...links].sort((a, b) => a[1].length - b[1].length)
  for (const [id, l] of starts) if (!used.has(id)) {
    const closed = l.length === 2, chain = follow(id).map((k) => points.get(k)!)
    if (closed) chain.push(chain[0]!)
    const line = resample(chain)
    if (closed) line.pop()
    out.push({ line, closed })
  }
  return out
}

function resample(line: number[][]): number[][] {
  const far = [0]
  for (let i = 1; i < line.length; i++) far.push(far[i - 1]! + Math.hypot(line[i]![0]! - line[i - 1]![0]!, line[i]![1]! - line[i - 1]![1]!))
  const total = far[far.length - 1]!, n = Math.max(1, Math.round(total)), out: number[][] = []
  for (let k = 0, i = 0; k <= n; k++) {
    const s = (k / n) * total
    while (i < line.length - 2 && far[i + 1]! < s) i++
    const a = line[i]!, b = line[i + 1] ?? a, u = Math.min(1, (s - far[i]!) / ((far[i + 1] ?? 0) - far[i]! || 1))
    out.push([a[0]! + (b[0]! - a[0]!) * u, a[1]! + (b[1]! - a[1]!) * u])
  }
  return out
}
