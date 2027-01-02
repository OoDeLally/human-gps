/** Junction corners: the widest smooth curve between two road sides that stays inside the kerb and off parking. */
import { g, free0, kerb1, type Has } from './data.ts'
import type { Stripe } from './stripe.ts'
export type P = [number, number]
export type Index = Map<number, [Stripe, number[]]>
export const indexOf = (strips: Stripe[]): Index => { const m: Index = new Map(); for (const t of strips) t.eid.forEach((e, k) => { const r = m.get(e); if (r) r[1].push(k); else m.set(e, [t, [k]]) }); return m }
const FAR = 30, BITS = 20
/** A curve starts right at the kerb, so its ends may be this far past it, in metres. In between it stays this far inside, because the game draws it a bit wider. */
const SLACK = 0.3, INSIDE = 0.1
const slack = (t: number) => SLACK - (SLACK + INSIDE) * Math.min(1, Math.min(t, 1 - t) * 5)
/** Streets narrower than the smallest road already lie past their kerbs. A curve can start there, up to this far out. */
const PAST = 1.5
/** Without a survey there is no kerb to follow. Corners there start this far from where the two sides meet, in metres. */
const PLAIN = 4
/** A simple corner starts this far from where the two sides meet: the first one that stays on the road, or else the last one. In metres. */
const SIMPLE = [7, 6, 5, 4, 3, 5]
/** Around the round kerbs of a junction, in metres along a road. If most of the edge is missing here, there is none to follow. */
const BEYOND = [5, 25]
/** A tip is rounded with the first radius that stays on the road, or else the last one. It starts at most this far from the tip, and wider angles than this (in radians) are left alone. In metres. */
const TIP = [3, 2.5, 2, 1.5, 1], LONGEST = 5, BLUNT = 2.6
/** The corner overlaps the road by this much, so no sliver stays open between them */
const OVERLAP = 0.3
/** Both sides of a road on its way out of a junction. The inner ones lie a bit further in. */
interface Arm { id: number; a: number; t: Stripe; lo: P[]; hi: P[]; loIn: P[]; hiIn: P[]; /** Whether the survey shows no edge along this side */ loWide: boolean; hiWide: boolean }
const inward = (l: P[], k: number): P => { const a = l[Math.min(l.length - 1, k + 1)]!, b = l[Math.max(0, k - 1)]!, d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d] }
/** A cubic curve: start, two handles, end */
export type Curve = [P, P, P, P]
export const drawn = ([a, c, d, b]: Curve): P[] => Array.from({ length: BITS + 1 }, (_, i) => { const t = i / BITS, u = 1 - t, k = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3] as const; return [a[0] * k[0] + c[0] * k[1] + d[0] * k[2] + b[0] * k[3], a[1] * k[0] + c[1] * k[1] + d[1] * k[2] + b[1] * k[3]] as P })
/** With the metres along both roads where it starts and ends */
interface Found { curve: Curve; i: number; j: number }
/** The curve, and the sides of both roads from the junction to its ends */
export interface Corner { curve: Curve; from: P[]; to: P[] }
/** All around a corner, from the middle of the junction */
export const around = (n: number, c: Corner): P[] => [[g.nodeX[n]!, g.nodeZ[n]!], ...c.from, ...drawn(c.curve), ...[...c.to].reverse()]
const mix = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
const bezier = (a: P, c: P, b: P): P[] => Array.from({ length: BITS + 1 }, (_, i) => { const t = i / BITS, u = 1 - t; return [a[0] * u * u + 2 * c[0] * t * u + b[0] * t * t, a[1] * u * u + 2 * c[1] * t * u + b[1] * t * t] as P })
export function armsOf(ix: Index, n: number): Arm[] {
  const arms: Arm[] = []
  for (const id of g.byNode[n]!) { const r = ix.get(id); if (!r) continue
    const [t, ks] = r, e = g.edges[id]!, far = (k: number) => (e.a === n ? t.al[k]! : e.len - t.al[k]!), s = [...ks].sort((a, b) => far(a) - far(b)), way = s.at(-1)! >= s[0]! ? 1 : -1, lo: P[] = [], hi: P[] = [], loIn: P[] = [], hiIn: P[] = [], wl: boolean[] = [], wr: boolean[] = []
    const spot = (k: number, o: number): P => [t.x[k]! + t.nx[k]! * o, t.z[k]! + t.nz[k]! * o]
    for (let d = 0, k = s[0]!; d <= FAR && k >= 0 && k < t.x.length; d++, k += way) {
      if (d >= BEYOND[0]! && d <= BEYOND[1]!) { wl.push(t.wideL[k]!); wr.push(t.wideR[k]!) }
      const a = t.r[k]!, b = t.l[k]!;(way > 0 ? hi : lo).push(spot(k, a)); (way > 0 ? lo : hi).push(spot(k, -b))
      ;(way > 0 ? hiIn : loIn).push(spot(k, Math.max(0, a - OVERLAP))); (way > 0 ? loIn : hiIn).push(spot(k, -Math.max(0, b - OVERLAP)))
    }
    if (lo.length < 5) continue
    const mostly = (v: boolean[]) => v.filter(Boolean).length > v.length / 2, [loWide, hiWide] = way > 0 ? [mostly(wl), mostly(wr)] : [mostly(wr), mostly(wl)]
    const q = Math.min(8, lo.length - 1), mx = (lo[q]![0] + hi[q]![0]) / 2 - g.nodeX[n]!, mz = (lo[q]![1] + hi[q]![1]) / 2 - g.nodeZ[n]!
    arms.push({ id, a: Math.atan2(mz, mx), t, lo, hi, loIn, hiIn, loWide, hiWide }) }
  return arms.sort((p, q) => p.a - q.a)
}
/** The junction at the other end of a street, past the spots where its line is only cut in two */
function beyond(n: number, id: number): number | null {
  let e = g.edges[id]!, at = n, len = 0
  for (;;) {
    at = e.a === at ? e.b : e.a; len += e.len
    const ids = g.byNode[at]!
    if (len > 2 * FAR || at === n || ids.length < 2) return null
    if (ids.length > 2) return at
    e = g.edges[ids[0] === e.id ? ids[1]! : ids[0]!]!
  }
}
/** All roads at those junctions */
export const beyondIds = (n: number): number[] => g.byNode[n]!.flatMap((id) => { const m = beyond(n, id); return m === null || m < n ? [] : g.byNode[m]! })
/** Corners at the two ends of a short street can cross, which leaves a sharp tip between them. Gives the curves that round those tips, with the widest radius that stays on the road. */
export function tips(ix: Index, n: number): Corner[] {
  const out: Corner[] = [], own = corners(ix, n).curves, free: Has = { has: (x, z) => free0.has(x, z) || kerb1.has(x, z) }
  for (const m of new Set(g.byNode[n]!.map((id) => beyond(n, id)))) {
    if (m === null || m < n) continue
    for (const c of own) for (const o of corners(ix, m).curves) {
      const a = drawn(c.curve), b = drawn(o.curve), at = crossing(a, b)
      if (!at) continue
      const [i, j] = at, x = meet(a[i]!, a[i + 1]!, b[j]!, b[j + 1]!), ringA = around(n, c), ringB = around(m, o)
      /** The part of a curve that stays an edge: away from the crossing, and off the other corner */
      const rest = (l: P[], k: number, ring: P[]): P[] => { const on = [x, ...l.slice(k + 1)], back = [x, ...l.slice(0, k + 1).reverse()], out = (w: P[]) => w.length > 1 && !within(ring, walk(w, 0.5)); return out(on) && !out(back) ? on : out(back) && !out(on) ? back : [] }
      const u = rest(a, i, ringB), v = rest(b, j, ringA)
      if (!u.length || !v.length) continue
      const p = walk(u, 1), q = walk(v, 1), open = Math.acos(Math.max(-1, Math.min(1, ((p[0] - x[0]) * (q[0] - x[0]) + (p[1] - x[1]) * (q[1] - x[1])) / (Math.hypot(p[0] - x[0], p[1] - x[1]) * Math.hypot(q[0] - x[0], q[1] - x[1]) || 1))))
      if (open > BLUNT) continue
      for (const r of TIP) {
        const t = Math.min(LONGEST, r / Math.tan(open / 2)), s = walk(u, t), e = walk(v, t), curve: Curve = [s, mix(s, x, 2 / 3), mix(e, x, 2 / 3), e], mid = at3(curve, 0.5)
        if (r !== TIP.at(-1) && !free.has(...mid)) continue
        // A bit into the road around, so no sliver stays open
        const k = OVERLAP / (Math.hypot(mid[0] - x[0], mid[1] - x[1]) || 1), sx = (x[0] - mid[0]) * k, sz = (x[1] - mid[1]) * k, deep = (f: P[]): P[] => [0, t / 2, t].map((w) => { const h = walk(f, w); return [h[0] + sx, h[1] + sz] })
        out.push({ curve, from: deep(u), to: deep(v) })
        break
      }
    }
  }
  return out
}
const meet = (a: P, b: P, c: P, d: P): P => { const ux = b[0] - a[0], uz = b[1] - a[1], vx = d[0] - c[0], vz = d[1] - c[1], t = ((c[0] - a[0]) * vz - (c[1] - a[1]) * vx) / (ux * vz - uz * vx || 1); return [a[0] + ux * t, a[1] + uz * t] }
/** The spot this far along a line, or its end */
const walk = (l: P[], far: number): P => { for (let i = 1; i < l.length; i++) { const a = l[i - 1]!, b = l[i]!, d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d >= far) return mix(a, b, far / (d || 1)); far -= d } return l.at(-1)! }
const within = (r: P[], [x, z]: P) => { let odd = false; r.forEach(([ax, az], i) => { const [bx, bz] = r[(i + 1) % r.length]!; if (az > z !== bz > z && x < ax + ((z - az) / (bz - az)) * (bx - ax)) odd = !odd }); return odd }
/** The widest curve that touches both road sides at a tangent and stays on the free surface. Null where the road just goes straight on. */
export function plainCorner(u: Arm, v: Arm, free: Has, cx: number, cz: number): Found | null | 'none' {
  let da = v.a - u.a; if (da <= 0) da += 2 * Math.PI
  if (da > 2.75) return null
  let best: Found | null = null, most = 0
  for (let i = 1; i < u.hi.length; i++) for (let j = 1; j < v.lo.length; j++) { const a = u.hi[i]!, b = v.lo[j]!, d = inward(u.hi, i), e = inward(v.lo, j), den = d[0] * e[1] - d[1] * e[0]; if (Math.abs(den) < 0.02) continue
    const s = ((b[0] - a[0]) * e[1] - (b[1] - a[1]) * e[0]) / den, r = ((b[0] - a[0]) * d[1] - (b[1] - a[1]) * d[0]) / den
    // Both sides have to run into the corner, about equally far, or the curve gets a kink
    if (s < 0.5 || r < 0.5 || s > 40 || r > 40 || s > 3 * r || r > 3 * s || s * r <= most) continue
    const c: P = [a[0] + d[0] * s, a[1] + d[1] * s], l = bezier(a, c, b)
    const ok = l.every((p) => { const m = Math.hypot(cx - p[0], cz - p[1]) || 1, k = SLACK / m; return free.has(p[0] + (cx - p[0]) * k, p[1] + (cz - p[1]) * k) })
    if (ok) { best = { curve: [a, mix(a, c, 2 / 3), mix(b, c, 2 / 3), b], i, j }; most = s * r } }
  return best ?? 'none'
}
// How far each handle reaches towards the point where the two road sides cross (2/3 and 2/3 is the old curve)
const W = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], ROUND = 3
const A = (t: number, p: number) => (1 - t) ** 3 + 3 * (1 - t) ** 2 * t * (1 - p)
const PAIRS = W.flatMap((p) => W.map((q) => { let f = 0; for (let k = 0; k < 200; k++) { const t = k / 200, u = t + 1 / 200; f += A(t, p) * A(1 - u, q) - A(u, p) * A(1 - t, q) } return { p, q, f } })).sort((a, b) => b.f - a.f)
/** Smallest radius along a line, in metres */
export const radius = (l: P[]) => { let m = Infinity; for (let i = 1; i + 1 < l.length; i++) { const a = l[i - 1]!, b = l[i]!, c = l[i + 1]!, x = Math.hypot(b[0] - a[0], b[1] - a[1]), y = Math.hypot(c[0] - b[0], c[1] - b[1]), z = Math.hypot(c[0] - a[0], c[1] - a[1]), k = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])); if (k > 1e-9) m = Math.min(m, (x * y * z) / (2 * k)) } return m }
const at3 = ([a, c, d, b]: Curve, t: number): P => { const w = 1 - t, k0 = w ** 3, k1 = 3 * w * w * t, k2 = 3 * w * t * t, k3 = t ** 3; return [a[0] * k0 + c[0] * k1 + d[0] * k2 + b[0] * k3, a[1] * k0 + c[1] * k1 + d[1] * k2 + b[1] * k3] }
/** How strict the kerb is: nothing past it, only where the road side itself already is past it, or the usual slack all along */
type Rule = 'inside' | 'sides' | 'loose'
/** The middle first: that is where most curves leave the road */
const ORDER = Array.from({ length: BITS + 1 }, (_, k) => k).sort((a, b) => Math.abs(a - BITS / 2) - Math.abs(b - BITS / 2))
/** The points of a curve, or null where it leaves the free surface. `past` is how far its ends already lie outside, and that fades out towards the middle. */
function fits(c: Curve, free: Has, turn: number, rule: Rule, past: [number, number]): P[] | null {
  const [a, c1, c2, b] = c, l = new Array<P>(BITS + 1)
  for (const k of ORDER) {
    const t = k / BITS, w = 1 - t, p = at3(c, t)
    // Towards the road, at a right angle to the curve
    const tx = w * w * (c1[0] - a[0]) + 2 * w * t * (c2[0] - c1[0]) + t * t * (b[0] - c2[0]), tz = w * w * (c1[1] - a[1]) + 2 * w * t * (c2[1] - c1[1]) + t * t * (b[1] - c2[1])
    const h = (turn * (rule === 'loose' ? SLACK + Math.max(0, past[0] * (1 - 2 * t), past[1] * (2 * t - 1)) : slack(t) + Math.max(0, past[0] * (1 - 3 * t), past[1] * (3 * t - 2)))) / (Math.hypot(tx, tz) || 1)
    if (!free.has(p[0] - tz * h, p[1] + tx * h)) return null
    l[k] = p
  }
  return l
}
/** How far every point of a road side lies past the kerb beyond the usual slack. Infinity where that is too far. */
const pastKerb = (l: P[], free: Has, turn: number) => l.map((p, i) => { const d = inward(l, i); for (let o = 0; o <= PAST; o += 0.3) { const h = (o + SLACK) * turn; if (free.has(p[0] - d[1] * h, p[1] + d[0] * h)) return o } return Infinity })
/** Whether a spot is on the road of one of these arms */
const onRoad = (arms: Arm[], x: number, z: number) => arms.some(({ lo, hi }) => { for (let i = 0; i + 1 < lo.length; i++) {
  // Too far from this metre of the road
  const a = lo[i]!, b = hi[i]!, dx = (a[0] + b[0]) / 2 - x, dz = (a[1] + b[1]) / 2 - z, reach = Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 + 2
  if (dx * dx + dz * dz > reach * reach) continue
  const q = [a, lo[i + 1]!, hi[i + 1]!, b]; let odd = false
  for (let k = 0; k < 4; k++) { const [ax, az] = q[k]!, [bx, bz] = q[(k + 1) % 4]!; if (az > z !== bz > z && x < ax + ((z - az) / (bz - az)) * (bx - ax)) odd = !odd }
  if (odd) return true } return false })
/** Where two road sides cross each other first, in metres along both. Null where they don't. */
function crossing(u: P[], v: P[]): [number, number] | null {
  const q = (p: P, r: P, s: P) => (r[0] - p[0]) * (s[1] - p[1]) - (r[1] - p[1]) * (s[0] - p[0])
  for (let i = 0; i + 1 < u.length; i++) for (let j = 0; j + 1 < v.length; j++) { const a = u[i]!, b = u[i + 1]!, c = v[j]!, d = v[j + 1]!; if (q(a, b, c) * q(a, b, d) < 0 && q(c, d, a) * q(c, d, b) < 0) return [i, j] }
  return null
}

/** The curve that adds the most road, with its own pull at each end. */
export function corner(u: Arm, v: Arm, free: Has, cx: number, cz: number): Found | null | 'none' {
  let da = v.a - u.a; if (da <= 0) da += 2 * Math.PI
  if (da > 2.75) return null
  // The road lies on this side of the curve, and the same way round for a side that is walked towards the junction.
  const e0 = inward(u.hi, 4), turn = Math.sign(e0[0] * (u.lo[4]![1] - u.hi[4]![1]) - e0[1] * (u.lo[4]![0] - u.hi[4]![0])) || 1
  // Road area on either side of the curve, seen from the junction, so every pair of ends is compared fairly
  const X = (a: P, b: P) => ((a[0] - cx) * (b[1] - cz) - (a[1] - cz) * (b[0] - cx)) / 2
  const sum = (l: P[], sign: number) => { const o = l.map(() => 0); for (let i = l.length - 2; i >= 0; i--) o[i] = o[i + 1]! + sign * X(l[i + 1]!, l[i]!); return o }, up = sum(u.hi, 1), vp = sum(v.lo, -1)
  const pu = pastKerb(u.hi, free, turn), pv = pastKerb(v.lo, free, -turn), out = (p: number) => Math.min(p, PAST)
  // What is road already can't be past the kerb.
  const wide: Has = { has: (x, z) => free.has(x, z) || onRoad([u, v], x, z) }
  const search = (rule: Rule): Found | null => {
    let best: Found | null = null, most = -Infinity, at = [0, 0]
    const look = (i: number, j: number) => { const past: [number, number] = [out(pu[i]!), out(pv[j]!)]; if (rule === 'inside' ? past[0] + past[1] > 0 : rule === 'sides' && pu[i]! + pv[j]! === Infinity) return
      const a = u.hi[i]!, b = v.lo[j]!, d = inward(u.hi, i), e = inward(v.lo, j), den = d[0] * e[1] - d[1] * e[0]; if (Math.abs(den) < 0.02) return
      const s = ((b[0] - a[0]) * e[1] - (b[1] - a[1]) * e[0]) / den, r = ((b[0] - a[0]) * d[1] - (b[1] - a[1]) * d[0]) / den
      if (s < 0.5 || r < 0.5 || s > 40 || r > 40 || s > 5 * r || r > 5 * s) return
      const size = (s * r * Math.abs(den)) / 2, c0: P = [a[0] + d[0] * s, a[1] + d[1] * s], base = up[i]! + vp[j]! + X(a, c0) + X(c0, b)
      for (const { p, q, f } of PAIRS) { if (base + size * f <= most) break
        const c: Curve = [a, [a[0] + d[0] * s * p, a[1] + d[1] * s * p], [b[0] + e[0] * r * q, b[1] + e[1] * r * q], b], [, c1, c2] = c
        // Radius right at both ends, which the points alone can miss
        const h1 = s * p, h2 = r * q, o1 = Math.abs(d[0] * (c2[1] - a[1]) - d[1] * (c2[0] - a[0])), o2 = Math.abs(e[0] * (c1[1] - b[1]) - e[1] * (c1[0] - b[0]))
        if (1.5 * h1 * h1 < ROUND * o1 || 1.5 * h2 * h2 < ROUND * o2) continue
        const l = fits(c, rule === 'inside' ? free : wide, turn, rule, past)
        if (l && radius(l) >= ROUND) { best = { curve: c, i, j }; most = base + size * f; at = [i, j]; break } } }
    // Every third pair first, then the ones around the best
    for (let i = 1; i < u.hi.length; i += 3) for (let j = 1; j < v.lo.length; j += 3) look(i, j)
    if (!best) for (let i = 1; i < u.hi.length; i++) for (let j = 1; j < v.lo.length; j++) look(i, j)
    const [p, q] = at as [number, number]
    for (let i = Math.max(1, p - 2); i <= Math.min(u.hi.length - 1, p + 2); i++) for (let j = Math.max(1, q - 2); j <= Math.min(v.lo.length - 1, q + 2); j++) look(i, j)
    return best
  }
  /** For two sides that never meet, like in a slight bend between roads of different widths: an S between them */
  const bent = (): Found | null => {
    let best: Found | null = null, most = -Infinity
    for (let i = 1; i < u.hi.length; i += 2) for (let j = 1; j < v.lo.length; j += 2) {
      const a = u.hi[i]!, b = v.lo[j]!, past: [number, number] = [out(pu[i]!), out(pv[j]!)], d = inward(u.hi, i), e = inward(v.lo, j), x = b[0] - a[0], z = b[1] - a[1], L = Math.hypot(x, z)
      // Both ends have to run towards each other.
      if (L < 2 || d[0] * x + d[1] * z < 0.3 * L || e[0] * x + e[1] * z > -0.3 * L) continue
      for (const p of [0.25, 0.4, 0.55]) for (const q of [0.25, 0.4, 0.55]) {
        const c: Curve = [a, [a[0] + d[0] * L * p, a[1] + d[1] * L * p], [b[0] + e[0] * L * q, b[1] + e[1] * L * q], b], l = drawn(c)
        let size = up[i]! + vp[j]!; for (let k = 0; k < BITS; k++) size += X(l[k]!, l[k + 1]!)
        if (size > most && radius(l) >= ROUND && fits(c, wide, turn, 'loose', past)) { best = { curve: c, i, j }; most = size }
      }
    }
    return best
  }
  // Without an edge to follow, a simple curve between the two sides
  if (u.hiWide || v.loWide) {
    const at = crossing(u.hi, v.lo)
    if (at) for (const [k, D] of SIMPLE.entries()) {
      const i = Math.min(u.hi.length - 1, at[0] + D), j = Math.min(v.lo.length - 1, at[1] + D), a = u.hi[i]!, b = v.lo[j]!, d = inward(u.hi, i), e = inward(v.lo, j), den = d[0] * e[1] - d[1] * e[0]
      if (Math.abs(den) < 0.05) continue
      const s = ((b[0] - a[0]) * e[1] - (b[1] - a[1]) * e[0]) / den, r = ((b[0] - a[0]) * d[1] - (b[1] - a[1]) * d[0]) / den
      if (s < 0.5 || r < 0.5 || s > 2 * D || r > 2 * D) continue
      const c: P = [a[0] + d[0] * s, a[1] + d[1] * s], curve: Curve = [a, mix(a, c, 2 / 3), mix(b, c, 2 / 3), b]
      if (k === SIMPLE.length - 1 || fits(curve, wide, turn, 'loose', [out(pu[i]!), out(pv[j]!)])) return { curve, i, j }
    }
  }
  const found = search('inside') ?? search('sides') ?? search('loose') ?? bent() ?? plainCorner(u, v, wide, cx, cz)
  if (found !== 'none') return found
  const at = crossing(u.hi, v.lo), blank = (p: number[], k: number) => p.slice(k + 1).filter((o) => o === Infinity).length > (p.length - k - 1) / 2
  if (!at || !(blank(pu, at[0]) || blank(pv, at[1]))) return 'none'
  const i = Math.min(u.hi.length - 1, at[0] + 1 + PLAIN), j = Math.min(v.lo.length - 1, at[1] + 1 + PLAIN)
  return plainCorner({ ...u, hi: u.hi.slice(0, i + 1) }, { ...v, lo: v.lo.slice(0, j + 1) }, { has: () => true }, cx, cz)
}
const done = new Map<number, Corners>()
/** All corners of a junction. `ix` needs all roads there. */
export const corners = (ix: Index, n: number): Corners => { let c = done.get(n); if (!c) done.set(n, c = makeCorners(ix, n)); return c }
interface Corners { curves: Corner[]; want: number; got: number }
function makeCorners(ix: Index, n: number): Corners {
  const arms = armsOf(ix, n), x = g.nodeX[n]!, z = g.nodeZ[n]!, free: Has = free0.has(x, z) ? free0 : { has: (a, b) => free0.has(a, b) || kerb1.has(a, b) }, curves: Corner[] = []; let want = 0, got = 0
  /** Every third metre is enough, and always the last one */
  const upTo = (l: P[], k: number) => l.filter((_, i) => i === k || (i < k && i % 3 === 0))
  arms.forEach((u, i) => { const v = arms[(i + 1) % arms.length]!; if (u === v) return
    const c = corner(u, v, free, x, z)
    // The outside of a bend between two streets, where nothing else fills the wedge
    if (c === null) { if (u.t !== v.t) { const a = u.hi[0]!, b = v.lo[0]!; curves.push({ curve: [a, mix(a, b, 1 / 3), mix(a, b, 2 / 3), b], from: [], to: [] }) } return }
    want++; if (c !== 'none') { got++; curves.push({ curve: c.curve, from: upTo(u.hiIn, c.i), to: upTo(v.loIn, c.j) }) } })
  return { curves, want, got }
}
