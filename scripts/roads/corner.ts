/** Junction corners: the widest smooth curve between two road sides that stays inside the kerb and off parking. */
import { g, free0, kerb1, type Has } from './data.ts'
import type { Stripe } from './stripe.ts'
export type P = [number, number]
export type Index = Map<number, [Stripe, number[]]>
export const indexOf = (strips: Stripe[]): Index => { const m: Index = new Map(); for (const t of strips) t.eid.forEach((e, k) => { const r = m.get(e); if (r) r[1].push(k); else m.set(e, [t, [k]]) }); return m }
const FAR = 30, BITS = 20
/** A curve starts right at the kerb, so its ends may be this far past it, in metres. In between it stays this far inside, because the game draws it a bit wider. */
const SLACK = 0.3, INSIDE = 0.1
/** How far past the kerb a curve can be at t. Where nothing fits otherwise, it is the same all along. */
const slack = (t: number, loose: boolean) => (loose ? SLACK : SLACK - (SLACK + INSIDE) * Math.min(1, Math.min(t, 1 - t) * 5))
/** The corner overlaps the road by this much, so no sliver stays open between them */
const OVERLAP = 0.3
/** Both sides of a road on its way out of a junction. The inner ones lie a bit further in. */
interface Arm { a: number; t: Stripe; lo: P[]; hi: P[]; loIn: P[]; hiIn: P[] }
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
    const [t, ks] = r, e = g.edges[id]!, far = (k: number) => (e.a === n ? t.al[k]! : e.len - t.al[k]!), s = [...ks].sort((a, b) => far(a) - far(b)), way = s.at(-1)! >= s[0]! ? 1 : -1, lo: P[] = [], hi: P[] = [], loIn: P[] = [], hiIn: P[] = []
    const spot = (k: number, o: number): P => [t.x[k]! + t.nx[k]! * o, t.z[k]! + t.nz[k]! * o]
    for (let d = 0, k = s[0]!; d <= FAR && k >= 0 && k < t.x.length; d++, k += way) {
      const a = t.r[k]!, b = t.l[k]!;(way > 0 ? hi : lo).push(spot(k, a)); (way > 0 ? lo : hi).push(spot(k, -b))
      ;(way > 0 ? hiIn : loIn).push(spot(k, Math.max(0, a - OVERLAP))); (way > 0 ? loIn : hiIn).push(spot(k, -Math.max(0, b - OVERLAP)))
    }
    if (lo.length < 5) continue
    const q = Math.min(8, lo.length - 1), mx = (lo[q]![0] + hi[q]![0]) / 2 - g.nodeX[n]!, mz = (lo[q]![1] + hi[q]![1]) / 2 - g.nodeZ[n]!
    arms.push({ a: Math.atan2(mz, mx), t, lo, hi, loIn, hiIn }) }
  return arms.sort((p, q) => p.a - q.a)
}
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
/** The curve that adds the most road, with its own pull at each end. */
export function corner(u: Arm, v: Arm, free: Has, cx: number, cz: number, loose = false): Found | null | 'none' {
  let da = v.a - u.a; if (da <= 0) da += 2 * Math.PI
  if (da > 2.75) return null
  let best: Found | null = null, most = -Infinity
  // Road area on either side of the curve, seen from the junction, so every pair of ends is compared fairly
  const X = (a: P, b: P) => ((a[0] - cx) * (b[1] - cz) - (a[1] - cz) * (b[0] - cx)) / 2
  const sum = (l: P[], sign: number) => { const o = l.map(() => 0); for (let i = l.length - 2; i >= 0; i--) o[i] = o[i + 1]! + sign * X(l[i + 1]!, l[i]!); return o }, up = sum(u.hi, 1), vp = sum(v.lo, -1)
  let at = [0, 0]
  const look = (i: number, j: number) => { const a = u.hi[i]!, b = v.lo[j]!, d = inward(u.hi, i), e = inward(v.lo, j), den = d[0] * e[1] - d[1] * e[0]; if (Math.abs(den) < 0.02) return
    const s = ((b[0] - a[0]) * e[1] - (b[1] - a[1]) * e[0]) / den, r = ((b[0] - a[0]) * d[1] - (b[1] - a[1]) * d[0]) / den
    if (s < 0.5 || r < 0.5 || s > 40 || r > 40 || s > 5 * r || r > 5 * s) return
    const size = (s * r * Math.abs(den)) / 2, c0: P = [a[0] + d[0] * s, a[1] + d[1] * s], base = up[i]! + vp[j]! + X(a, c0) + X(c0, b)
    for (const { p, q, f } of PAIRS) { if (base + size * f <= most) break
      const c1: P = [a[0] + d[0] * s * p, a[1] + d[1] * s * p], c2: P = [b[0] + e[0] * r * q, b[1] + e[1] * r * q], l: P[] = []
      // Radius right at both ends, which the points alone can miss
      const h1 = s * p, h2 = r * q, o1 = Math.abs(d[0] * (c2[1] - a[1]) - d[1] * (c2[0] - a[0])), o2 = Math.abs(e[0] * (c1[1] - b[1]) - e[1] * (c1[0] - b[0]))
      if (1.5 * h1 * h1 < ROUND * o1 || 1.5 * h2 * h2 < ROUND * o2) continue
      let ok = true
      for (let k = 0; k <= BITS && ok; k++) { const t = k / BITS, w = 1 - t, x = a[0] * w ** 3 + 3 * c1[0] * w * w * t + 3 * c2[0] * w * t * t + b[0] * t ** 3, z = a[1] * w ** 3 + 3 * c1[1] * w * w * t + 3 * c2[1] * w * t * t + b[1] * t ** 3, h = slack(t, loose) / (Math.hypot(cx - x, cz - z) || 1); ok = free.has(x + (cx - x) * h, z + (cz - z) * h); l.push([x, z]) }
      if (ok && radius(l) >= ROUND) { best = { curve: [a, c1, c2, b], i, j }; most = base + size * f; at = [i, j]; break } } }
  // Every third pair first, then the ones around the best
  for (let i = 1; i < u.hi.length; i += 3) for (let j = 1; j < v.lo.length; j += 3) look(i, j)
  if (!best) for (let i = 1; i < u.hi.length; i++) for (let j = 1; j < v.lo.length; j++) look(i, j)
  const [p, q] = at as [number, number]
  for (let i = Math.max(1, p - 2); i <= Math.min(u.hi.length - 1, p + 2); i++) for (let j = Math.max(1, q - 2); j <= Math.min(v.lo.length - 1, q + 2); j++) look(i, j)
  return best ?? (loose ? plainCorner(u, v, free, cx, cz) : corner(u, v, free, cx, cz, true))
}
export function corners(ix: Index, n: number): { curves: Corner[]; want: number; got: number } {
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
