/** A road as a smooth stripe: a centre line, and a width to each side that follows the kerb minus parking. */
import { g, kerb0, kerb1, free0, cast, type Link } from './data.ts'
/** Smallest sum of weighted squared misses plus lam * squared second differences (banded Cholesky) */
export function whittaker(y: number[], w: number[], lam: number): number[] {
  const n = y.length; if (n < 4) return y.map((v, i) => (w[i] ? v : y.find((_, k) => w[k]) ?? 0))
  const d0 = new Float64Array(n), d1 = new Float64Array(n), d2 = new Float64Array(n), b = new Float64Array(n)
  for (let i = 0; i < n; i++) { d0[i] = w[i]! + 1e-7; b[i] = w[i]! * (w[i] ? y[i]! : 0) }
  for (let i = 0; i + 2 < n; i++) { d0[i]! += lam; d0[i + 1]! += 4 * lam; d0[i + 2]! += lam; d1[i]! -= 2 * lam; d1[i + 1]! -= 2 * lam; d2[i]! += lam }
  const L0 = new Float64Array(n), L1 = new Float64Array(n), L2 = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    L0[i] = Math.sqrt(d0[i]! - (i > 0 ? L1[i - 1]! ** 2 : 0) - (i > 1 ? L2[i - 2]! ** 2 : 0))
    L1[i] = (d1[i]! - (i > 0 ? L2[i - 1]! * L1[i - 1]! : 0)) / L0[i]!; L2[i] = d2[i]! / L0[i]!
    b[i] = (b[i]! - (i > 0 ? L1[i - 1]! * b[i - 1]! : 0) - (i > 1 ? L2[i - 2]! * b[i - 2]! : 0)) / L0[i]!
  }
  for (let i = n - 1; i >= 0; i--) b[i] = (b[i]! - (i + 1 < n ? L1[i]! * b[i + 1]! : 0) - (i + 2 < n ? L2[i]! * b[i + 2]! : 0)) / L0[i]!
  return [...b]
}
export interface Stripe { x: number[]; z: number[]; nx: number[]; nz: number[]; l: number[]; r: number[]; rawL: number[]; rawR: number[]; near: boolean[]; known: boolean[]; bayL: boolean[]; bayR: boolean[]; kL: number[]; kR: number[]; eid: number[]; al: number[] }
const LANE = 3.0
/** Narrowest road in metres: normally, and where the kerbs themselves are closer than that */
const MIN_ROAD = 4, MIN_TIGHT = 3.5
function bays(raw: number[], open: boolean[], least: number[]): boolean[] {
  const n = raw.length, out = new Array<boolean>(n).fill(false)
  for (const dir of [1, -1]) for (let k = 0; k < n; k++) {
    const i = dir > 0 ? k : n - 1 - k, at = (d: number) => raw[i + dir * d], ok = (d: number) => open[i + dir * d]
    // Out by more than 1.2 m within 3 m, and what is left is wide enough for the lanes
    if (!ok(0) || !ok(3) || !(at(3)! - at(0)! > 1.2) || at(0)! < least[i]! || out[i]) continue
    const level = at(0)!
    for (let d = 1; ok(d) && i + dir * d >= 0 && i + dir * d < n; d++) { if (d > 3 && at(d)! < level + 0.5) break; out[i + dir * d] = true }
  }
  return out
}
function side(raw: number[], open: boolean[], least: number[], most: number[], lam = 4000): { f: number[]; bay: boolean[] } {
  const bay = bays(raw, open, least), y = raw.map((v, i) => Math.min(v, most[i]!)), base = y.map((_, i) => (open[i] && !bay[i] ? 1 : 0))
  if (!base.some(Boolean)) return { f: least.map((v) => v + 0.5), bay }
  let w: number[] = [...base], f = y
  for (let k = 0; k < 12; k++) { f = whittaker(y, w, lam); w = y.map((v, i) => { if (!base[i]) return 0.0005; const d = f[i]! - v; return d > 0 ? 12 / Math.max(0.15, d) : 1 / Math.max(0.15, -d) / (1 + (d / 1) ** 2) })
    for (let i = 0; i < y.length; i++) if (!base[i]) { y[i] = Math.max(least[i]!, Math.min(f[i]!, most[i]!)) } }
  return { f: f.map((v, i) => Math.max(least[i]! * 0.9, v)), bay }
}
export function stripe(st: Link[]): Stripe {
  const x: number[] = [], z: number[] = [], lanes: number[] = [], near: boolean[] = [], br: boolean[] = [], tun: boolean[] = [], eid: number[] = [], al: number[] = []
  for (const { e, fwd } of st) { const m = Math.max(1, Math.round(e.len)); for (let k = 0; k < m; k++) { const s = (k / m) * e.len, along = fwd ? s : e.len - s, p = g.pointAt(e, along)
    x.push(p.x); z.push(p.z); eid.push(e.id); al.push(along); lanes.push(e.lanes); br.push(e.bridge); tun.push(e.tunnel)
    near.push(Math.min(g.byNode[e.a]!.length > 2 ? along : 99, g.byNode[e.b]!.length > 2 ? e.len - along : 99) < 12) } }
  const last = st.at(-1)!, n0 = last.fwd ? last.e.b : last.e.a; x.push(g.nodeX[n0]!); z.push(g.nodeZ[n0]!); eid.push(last.e.id); al.push(last.fwd ? last.e.len : 0); for (const a of [lanes, near, br, tun] as any[]) a.push(a.at(-1))
  const n = x.length, one = new Array(n).fill(1); one[0] = one[n - 1] = 1e4
  const sx = whittaker(x, one, 300), sz = whittaker(z, one, 300), nx: number[] = [], nz: number[] = []
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), tx = sx[b]! - sx[a]!, tz = sz[b]! - sz[a]!, l = Math.hypot(tx, tz) || 1; nx.push(-tz / l); nz.push(tx / l) }
  const rawL: number[] = [], rawR: number[] = [], known: boolean[] = []
  const kL: number[] = [], kR: number[] = []
  for (let i = 0; i < n; i++) { const [p, q] = br[i] ? [kerb1, kerb0] : [kerb0, kerb1], X = sx[i]!, Z = sz[i]!, gr = p.has(X, Z) ? p : q, on = gr.has(X, Z); known.push(on)
    const a = on ? cast(gr, X, Z, -nx[i]!, -nz[i]!) : 0, b = on ? cast(gr, X, Z, nx[i]!, nz[i]!) : 0; kL.push(a); kR.push(b)
    // Parking only counts where it leaves room for a car
    const cut = on && gr === kerb0 && free0.has(X, Z), c = cut ? cast(free0, X, Z, -nx[i]!, -nz[i]!) : a, d = cut ? cast(free0, X, Z, nx[i]!, nz[i]!) : b, ok = c >= 1 && d >= 1 && c + d >= 2
    rawL.push(ok ? c : a); rawR.push(ok ? d : b) }
  const open = known.map((k, i) => k && !near[i])
  const least = lanes.map((v) => Math.max(1.5, v * LANE / 2 - 1)), most = lanes.map(() => 16)
  const L = side(rawL, open, least, most), Rr = side(rawR, open, least, most)
  // Largest value nearby, then averaged over the same distance: always at least the value itself, and never a kink
  const cover = (v: number[], D: number) => { const big = v.map((_, i) => Math.max(...v.slice(Math.max(0, i - D), i + D + 1))); return big.map((_, i) => { let sum = 0, w = 0; for (let j = Math.max(0, i - D); j <= Math.min(n - 1, i + D); j++) { const q = D + 1 - Math.abs(j - i); sum += big[j]! * q; w += q } return sum / w }) }
  // Never past the kerb
  const inside = (f: number[], k: number[]) => { const c = cover(f.map((a, i) => (known[i] && !near[i] ? Math.max(0, a - k[i]!) : 0)), 6); return f.map((a, i) => { const v = a - c[i]!; return near[i] && known[i] ? Math.max(0, Math.min(v, k[i]!)) : v }) }
  L.f = inside(L.f, kL); Rr.f = inside(Rr.f, kR)
  // Minimum width: 4 m where there is room between the kerbs. Where the kerbs are closer, the kerbs, but at least 3.5 m.
  const lack = L.f.map((l, i) => { const k = known[i] ? kL[i]! + kR[i]! : 99, need = k >= MIN_ROAD ? MIN_ROAD : Math.max(MIN_TIGHT, k); return near[i] && k < need ? 0 : Math.max(0, need - l - Rr.f[i]!) })
  const add = cover(lack, 8), roomL = L.f.map((l, i) => (known[i] ? Math.min(3, Math.max(0, kL[i]! - l)) : 1)), roomR = Rr.f.map((r, i) => (known[i] ? Math.min(3, Math.max(0, kR[i]! - r)) : 1))
  // Towards the side with more room, without jumping from one side to the other
  const avg = (v: number[]) => v.map((_, i) => { let sum = 0, w = 0; for (let j = Math.max(0, i - 8); j <= Math.min(n - 1, i + 8); j++) { const q = 9 - Math.abs(j - i); sum += v[j]! * q; w += q } return sum / w })
  const aL = avg(roomL), aR = avg(roomR)
  for (let i = 0; i < n; i++) { const share = (aL[i]! + 0.2) / (aL[i]! + aR[i]! + 0.4); L.f[i] = L.f[i]! + add[i]! * share; Rr.f[i] = Rr.f[i]! + add[i]! * (1 - share) }
  return { x: sx, z: sz, nx, nz, l: L.f, r: Rr.f, rawL, rawR, near, known, bayL: L.bay, bayR: Rr.bay, kL, kR, eid, al }
}
