import type { PortalEdges } from './portal-edges.ts'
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
/** An edge this close to the true edge of an underpass is moved there */
const SNAP = 5
/** A mouth has a wall on a side if the ground there is at least this share of the beam's height above the road */
const WALL = 0.5
/** Without a wall the beam ends right at its corner. This many points past it are held on the ground. */
const FOOT = 8
/** Past the end of a wall its height goes over to the plain one within this many metres */
const EASE = 6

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
  private readonly portals: PortalEdges | null
  /** Terrain cell to its bank */
  private readonly fields = new Map<number, Field>()

  constructor(t: Terrain, portals: PortalEdges | null = null) {
    this.t = t
    this.portals = portals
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
      const smooth = smoothCurve(line, WAVE, DENT, closed)
      if (smooth.length < 3) continue
      const across = (c: number[][]) => c.map((_, i) => {
        const at = (by: number) => c[closed ? (i + by + c.length) % c.length : Math.min(c.length - 1, Math.max(0, i + by))]!
        const a = at(-1), b = at(1), d = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) || 1
        return [-(b[1]! - a[1]!) / d, (b[0]! - a[0]!) / d] as const
      })
      // Which side the bank is on
      let vote = 0
      const before = across(smooth)
      smooth.forEach(([x, z], i) => {
        const [a, b] = before[i]!
        vote += (read(f.rise, x! + a * 3, z! + b * 3) ?? HANGS_AT) - (read(f.rise, x! - a * 3, z! - b * 3) ?? HANGS_AT)
      })
      const s = vote < 0 ? -1 : 1
      const { curve, parts } = this.portals ? snapped(this.portals, smooth, before.map(([a, b]) => [a * s, b * s]), f, closed, (x, z) => this.t.bank(x, z) !== null) : { curve: smooth, parts: [] }
      const n = curve.length, normals = across(curve)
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
      if (this.portals) {
        const ground = curve.map(([x, z]) => this.t.at(x! + f.x0, z! + f.z0))
        // Between the corner and the next point of the wall the corner is often closer, but that is not the portal any more.
        const past = curve.map(([x, z], i) => !!parts[i]?.portal && !this.portals!.onPortal(parts[i]!.mouth, x! + f.x0, z! + f.z0))
        straightTops(this.portals, level, tops, ground, parts, past, free, hold, closed)
      }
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
          // At a sharp corner only the direction in the middle tells the two sides apart.
          const [a, b] = u === 0 ? normals[i]! : u === 1 ? normals[j]! : [-ez, ex]
          side[k] = (ox * a + oz * b) * s < 0 ? -1 : 1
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

/** Moves a curve to the true edges of underpasses, where it is close to them. */
function snapped(portals: PortalEdges, curve: number[][], into: number[][], { x0, z0 }: Field, closed: boolean, known: (x: number, z: number) => boolean): { curve: number[][]; parts: Part[] } {
  const to = curve.map(([x, z], i) => portals.snap(x! + x0, z! + z0, into[i]![0]!, into[i]![1]!, SNAP)), out: number[][] = [], of: Part[] = []
  // Only whole portals, or the edge would jump in the middle of the road.
  for (let i = 0; i < to.length;) {
    const q = to[i]
    let j = i + 1
    while (j < to.length && q && to[j]?.mouth === q.mouth && to[j]!.portal === q.portal) j++
    const last = to[j - 1]
    if (q && last && Math.hypot(last.x - q.x, last.z - q.z) < (q.portal ? portals.width(q.mouth) * 0.35 : 3)) to.fill(null, i, j)
    i = j
  }
  curve.forEach((p, i) => {
    const q = to[i], next = to[closed ? (i + 1) % to.length : i + 1]
    out.push(q ? [q.x - x0, q.z - z0] : p)
    of.push(q ?? null)
    if (!q || !next || q.mouth !== next.mouth || q.portal === next.portal) return
    // From the wall to the portal it goes around a real corner.
    const [x, z] = portals.corner(q.mouth, (q.x + next.x) / 2, (q.z + next.z) / 2)
    if (Math.hypot(x - q.x, z - q.z) < SNAP * 2) { out.push([x - x0, z - z0]); of.push(q.portal ? q : next) }
  })
  for (const way of [1, -1]) easeEnds(portals, out, of, way, x0, z0, known)
  const all = closed ? [...out, out[0]!] : out, even = resample(all)
  if (closed) even.pop()
  const parts = even.map(([x, z]) => {
    let best = Infinity, at = 0
    out.forEach((p, i) => { const d = Math.hypot(p[0]! - x!, p[1]! - z!); if (d < best) { best = d; at = i } })
    return of[at]!
  })
  return { curve: even, parts }
}

/** How far along the old edge the new one may join it again, in points */
const REJOIN = 30

/**
 * Where a wall gets low, the edge of the bank turns away from it at a right
 * angle. If a street runs above, the edge goes over to the kerb of that street
 * bit by bit instead. Changes `line` and `of`. `way` is 1 for walls that end
 * forwards along the line, -1 for the others.
 */
function easeEnds(portals: PortalEdges, line: number[][], of: Part[], way: number, x0: number, z0: number, known: (x: number, z: number) => boolean): void {
  // Both lists are worked on in the direction of the wall, and turned back at the end.
  if (way < 0) { line.reverse(); of.reverse() }
  for (let i = 1; i < line.length - 1; i++) {
    const part = of[i]!
    if (!part || part.portal || of[i + 1]) continue
    // Only walls that come from their portal
    let from = i
    while (from > 0 && of[from]?.mouth === part.mouth && !of[from]!.portal) from--
    if (!of[from]?.portal || of[from]!.mouth !== part.mouth) continue
    let last = i
    while (last > from + 1 && !portals.onWall(part.mouth, line[last]![0]! + x0, line[last]![1]! + z0)) last--
    if (last < from + 4) continue
    const [x, z] = line[last]!, [ax, az] = line[last - 2]!, l = Math.hypot(x! - ax!, z! - az!) || 1
    let join = last + 1
    const inside = (k: number) => { const u = portals.above(part.mouth, line[k]![0]! + x0, line[k]![1]! + z0); return !!u && u.k < -1.5 }
    while (join < line.length && join < last + REJOIN && !inside(join)) join++
    if (join >= line.length || join >= last + REJOIN) continue
    const ease = portals.easeOut(part.mouth, x! + x0, z! + z0, (x! - ax!) / l, (z! - az!) / l, known)
    if (!ease) continue
    const local = (p: [number, number][]) => p.map(([a, b]) => [a - x0, b - z0])
    line.splice(last + 1, join - last - 1, ...local(ease.out), ...local(ease.back))
    of.splice(last + 1, join - last - 1, ...ease.out.map(() => part), ...ease.back.map(() => null))
    i = last + ease.out.length + ease.back.length
  }
  if (way < 0) { line.reverse(); of.reverse() }
}

/** What a point of an edge belongs to: the portal of a mouth, the wall beside its road, or nothing known */
type Part = { mouth: number; portal: boolean } | null

/**
 * The beam above a portal is level. The wall that leads to it can go up or down,
 * or bend a little, but it has no dents. Without a wall the beam just ends. Changes `level` and `hold`. `tops` is the height
 * data, `ground` the height right below the edge,
 * `past` tells which points of a portal are around its corner already, `free` is the space below.
 */
function straightTops(portals: PortalEdges, level: number[][], tops: number[][], ground: number[], parts: Part[], past: boolean[], free: number[], hold: number[], closed: boolean): void {
  const n = parts.length, same = (a: Part, b: Part) => a?.mouth === b?.mouth && a?.portal === b?.portal
  // Around a closed line, start where one part ends.
  const from = closed ? Math.max(0, parts.findIndex((p, i) => !same(p, parts[(i + n - 1) % n]!))) : 0, plain = level.map((l) => l[0]!)
  const runs: { part: Part; at: number[] }[] = []
  for (let j = 0; j < n; j++) {
    const i = (from + j) % n, last = runs.at(-1)
    if (last && same(last.part, parts[i]!)) last.at.push(i)
    else runs.push({ part: parts[i]!, at: [i] })
  }
  // There is always a road below a portal, even where the height data has none.
  for (const { part, at } of runs) if (part?.portal) for (const i of at) { level[i] = [portals.top(part.mouth)]; hold[i] = 1 }
  runs.forEach(({ part, at }, r) => {
    if (part?.portal) return
    const beside = (by: number) => runs[closed ? (r + by + runs.length) % runs.length : r + by]
    const before = beside(-1), after = beside(1)
    if (!part) {
      // A post between two portals
      if (before?.part?.portal && after?.part?.portal && at.length < 8) {
        const a = portals.top(before.part.mouth), b = portals.top(after.part.mouth)
        at.forEach((i, k) => { level[i] = [a + ((b - a) * (k + 1)) / (at.length + 1)]; hold[i] = 1 })
      }
      return
    }
    const ahead = after?.part?.portal && after.part.mouth === part.mouth, behind = before?.part?.portal && before.part.mouth === part.mouth
    if (!ahead && !behind) return
    const way = ahead ? [...at].reverse() : at, top = portals.top(part.mouth)
    const road = portals.level(part.mouth), low = (height: (i: number) => number) => {
      const first = way.slice(0, 4).map(height).sort((a, b) => a - b)
      return first[first.length >> 1]! < road + (top - road) * WALL
    }
    // Both on the edge and behind it, because either one alone can be a slope next to the wall
    if (low((i) => tops[i]![0]!) && low((i) => ground[i]!)) {
      const corner = (ahead ? after : before)!.at, around: number[] = []
      for (const i of ahead ? corner : [...corner].reverse()) { if (!past[i]) break; around.push(i) }
      for (const i of [...around, ...way.slice(0, FOOT)]) { level[i] = [ground[i]!]; hold[i] = 1 }
      return
    }
    const rise = bend(way.map((i) => tops[i]![0]! - top))
    const high = way.findLastIndex((i) => free[i]! > 1)
    way.forEach((i, k) => { level[i] = [top + rise(k + 1)]; if (k <= high) hold[i] = 1 })
    // Behind its far end the edge goes on as it was.
    const end = way.at(-1)!, step = ahead ? -1 : 1, off = level[end]![0]! - plain[end]!
    for (let k = 1; k < EASE; k++) {
      const i = closed ? (end + step * k + n * EASE) % n : end + step * k
      if (i < 0 || i >= n || parts[i]) break
      level[i] = [plain[i]! + off * (1 - k / EASE)]
    }
  })
}

/** The flat curve b * s + c * s * s that fits values at s = 1, 2, 3 and so on best. Values far off count less. */
function bend(values: number[]): (s: number) => number {
  const weight = values.map(() => 1), size = values.length
  let b = 0, c = 0
  for (let round = 0; round < 8; round++) {
    let p = 0, q = 0, r = 0, u = 0, v = 0
    values.forEach((y, i) => {
      const s = (i + 1) / size, w = weight[i]!
      p += w * s * s; q += w * s ** 3; r += w * s ** 4; u += w * y * s; v += w * y * s * s
    })
    // Short walls are straight.
    r += size < 12 ? 1e9 : 0.02 * size
    const det = p * r - q * q || 1e-9
    b = (u * r - v * q) / det
    c = (v * p - u * q) / det
    values.forEach((y, i) => { const s = (i + 1) / size; weight[i] = Math.min(1, DENT_UP / (Math.abs(y - b * s - c * s * s) + 1e-9)) })
  }
  return (s) => b * (s / size) + c * (s / size) ** 2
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
