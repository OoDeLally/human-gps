/** A road as a smooth stripe: a centre line, and a width to each side that follows the kerb minus parking. */
import { g, kerb0, kerb1, free0, cast, pks, tagged, type Link } from './data.ts'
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
export interface Stripe { x: number[]; z: number[]; nx: number[]; nz: number[]; l: number[]; r: number[]; rawL: number[]; rawR: number[]; near: boolean[]; known: boolean[]; bayL: boolean[]; bayR: boolean[]; kL: number[]; kR: number[]; eid: number[]; al: number[]; openL: number[]; openR: number[] }
const LANE = 3.0
/** Narrowest road in metres: normally, and where the kerbs themselves are closer than that */
const MIN_ROAD = 4, MIN_TIGHT = 3.5
/** Tunnels and bridges are built with the widths from before, and streets go over to those within this distance, in metres */
const TAPER = 25
/** Where mapped parking ends, the road opens up to the kerb within this distance, in metres. It closes the same way before the next parking. */
const EASE = 10
/** Tags don't count where less than this is left between the cars, in metres. The survey's road ends at the cars there. */
const BETWEEN = 2.5
/** Shorter gaps between two parkings stay closed, or the edge would wave. The second one is for a gap at the end of a street. */
const GAP = 30, GAP_END = 15
/** How far the road is open to the kerb, from 0 beside parking to 1 */
function opening(parked: boolean[]): number[] {
  const n = parked.length, out = new Array<number>(n).fill(0)
  for (let i = 0; i < n;) {
    if (parked[i]) { i++; continue }
    let j = i
    while (j < n && !parked[j]) j++
    const ends = i === 0 || j === n
    if ((i === 0 && j === n) || j - i >= (ends ? GAP_END : GAP)) for (let k = i; k < j; k++) { const t = Math.min(1, (i ? k - i : EASE) / EASE, (j < n ? j - 1 - k : EASE) / EASE); out[k] = t * t * (3 - 2 * t) }
    i = j
  }
  return out
}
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
  const x: number[] = [], z: number[] = [], lanes: number[] = [], near: boolean[] = [], br: boolean[] = [], tun: boolean[] = [], eid: number[] = [], al: number[] = [], way: number[] = []
  for (const { e, fwd } of st) { const m = Math.max(1, Math.round(e.len)); for (let k = 0; k < m; k++) { const s = (k / m) * e.len, along = fwd ? s : e.len - s, p = g.pointAt(e, along)
    x.push(p.x); z.push(p.z); eid.push(e.id); al.push(along); way.push(fwd ? 1 : -1); lanes.push(e.lanes); br.push(e.bridge); tun.push(e.tunnel)
    near.push(Math.min(g.byNode[e.a]!.length > 2 ? along : 99, g.byNode[e.b]!.length > 2 ? e.len - along : 99) < 12) } }
  const last = st.at(-1)!, n0 = last.fwd ? last.e.b : last.e.a; x.push(g.nodeX[n0]!); z.push(g.nodeZ[n0]!); eid.push(last.e.id); al.push(last.fwd ? last.e.len : 0); way.push(last.fwd ? 1 : -1); for (const a of [lanes, near, br, tun] as any[]) a.push(a.at(-1))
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
  // Where no parking is drawn, the tags of the street say how much of the road the cars take.
  for (let a = 0, b = 0; a < n; a = b) {
    while (b < n && eid[b] === eid[a]) b++
    const at: number[] = []
    for (let i = a; i < b; i++) if (known[i] && !near[i] && !br[i] && !tun[i]) at.push(i)
    if (!at.length) continue
    const cars = tagged[eid[a]!]!, sides = ([[rawL, kL, -1], [rawR, kR, 1]] as const).map(([raw, k, s]) => {
      const room = cars[s * way[a]! < 0 ? 0 : 1], usual = at.map((i) => k[i]!).sort((p, q) => p - q)[at.length >> 1]!
      const drawn = at.filter((i) => k[i]! - raw[i]! > 0.5 || [0.7, 1.2, 1.8].some((d) => pks.has(sx[i]! + nx[i]! * s * (k[i]! + d), sz[i]! + nz[i]! * s * (k[i]! + d)))).length
      return { raw, k, usual, room: drawn > at.length / 4 ? 0 : room }
    })
    if (sides[0]!.usual + sides[1]!.usual - sides[0]!.room - sides[1]!.room < BETWEEN) continue
    // Nobody parks where the pavement sticks out, so the line of the cars goes straight on there.
    for (const { raw, k, usual, room } of sides) if (room) for (const i of at) raw[i] = Math.max(0, Math.min(raw[i]!, Math.max(k[i]!, usual) - room))
  }
  const open = known.map((k, i) => k && !near[i])
  const least = lanes.map((v) => Math.max(1.5, v * LANE / 2 - 1)), most = lanes.map(() => 16)
  // One line along the parking and one along the kerb, and the road goes from one to the other
  const both = (raw: number[], k: number[]) => {
    const parked = raw.map((v, i) => known[i]! && k[i]! - v > 0.5)
    if (!parked.some(Boolean)) return side(raw, open, least, most)
    const t = opening(parked), a = side(raw, open.map((o, i) => o && !t[i]), least, most), b = side(k, open, least, most)
    return { f: a.f.map((v, i) => v + (b.f[i]! - v) * t[i]!), bay: a.bay }
  }
  const L = both(rawL, kL), Rr = both(rawR, kR)
  // Largest value nearby, then averaged over the same distance: always at least the value itself, and never a kink
  const cover = (v: number[], D: number) => { const big = v.map((_, i) => Math.max(...v.slice(Math.max(0, i - D), i + D + 1))); return big.map((_, i) => { let sum = 0, w = 0; for (let j = Math.max(0, i - D); j <= Math.min(n - 1, i + D); j++) { const q = D + 1 - Math.abs(j - i); sum += big[j]! * q; w += q } return sum / w }) }
  // Never past the kerb
  /** The first and last metres of a street lie in the middle of a junction. The kerb beside them is the one of the other street. */
  const tail = near.map((v, i) => v && (i < 12 || i > n - 13))
  const inside = (f: number[], k: number[]) => { const c = cover(f.map((a, i) => (known[i] && !tail[i] ? Math.max(0, a - k[i]!) : 0)), 6); return f.map((a, i) => { const v = a - c[i]!; return tail[i] && known[i] ? Math.max(0, Math.min(v, k[i]!)) : v }) }
  L.f = inside(L.f, kL); Rr.f = inside(Rr.f, kR)
  // Minimum width: 4 m where there is room between the kerbs. Where the kerbs are closer, the kerbs, but at least 3.5 m.
  const lack = L.f.map((l, i) => { const k = known[i] ? kL[i]! + kR[i]! : 99, need = k >= MIN_ROAD ? MIN_ROAD : Math.max(MIN_TIGHT, k); return near[i] && k < need ? 0 : Math.max(0, need - l - Rr.f[i]!) })
  const add = cover(lack, 8), roomL = L.f.map((l, i) => (known[i] ? Math.min(3, Math.max(0, kL[i]! - l)) : 1)), roomR = Rr.f.map((r, i) => (known[i] ? Math.min(3, Math.max(0, kR[i]! - r)) : 1))
  // Towards the side with more room, without jumping from one side to the other
  const avg = (v: number[]) => v.map((_, i) => { let sum = 0, w = 0; for (let j = Math.max(0, i - 8); j <= Math.min(n - 1, i + 8); j++) { const q = 9 - Math.abs(j - i); sum += v[j]! * q; w += q } return sum / w })
  const aL = avg(roomL), aR = avg(roomR)
  for (let i = 0; i < n; i++) { const share = (aL[i]! + 0.2) / (aL[i]! + aR[i]! + 0.4); L.f[i] = L.f[i]! + add[i]! * share; Rr.f[i] = Rr.f[i]! + add[i]! * (1 - share) }
  // Another road line on the same open surface is the same road, so both reach the line of the other one
  const open2 = (raw: number[], f: number[], way: number) => {
    const to = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i += 2) {
      if (!known[i] || tun[i] || raw[i]! < f[i]! + 1) continue
      let best = 0
      for (const o of g.near(sx[i]!, sz[i]!, 18)) {
        if (o.tunnel || o.bridge !== br[i] || st.some((l) => l.e === o)) continue
        const q = g.project(o, sx[i]!, sz[i]!), d = ((q.x - sx[i]!) * nx[i]! + (q.z - sz[i]!) * nz[i]!) * way
        if (q.along > 0.01 && q.along < o.len - 0.01 && d > 0 && d > q.d * 0.95 && d < raw[i]! && (!best || d < best) && Math.abs(q.tx * nz[i]! - q.tz * nx[i]!) > 0.95) best = d
      }
      to[i] = best; if (i + 1 < n) to[i + 1] = best
    }
    // From the tip of an island it opens over a few metres.
    const out = new Array<number>(n).fill(0)
    for (let i = 0; i < n;) {
      if (!to[i]) { i++; continue }
      let j = i
      while (j < n && to[j]) j++
      if (j - i >= 6) for (let k = i; k < j; k++) { const t = Math.min(1, (i ? k - i : 6) / 6, (j < n ? j - 1 - k : 6) / 6); out[k] = Math.max(0, f[k]! + (to[k]! - f[k]!) * t * t * (3 - 2 * t)) }
      i = j
    }
    return out
  }
  const openL = open2(rawL, L.f, -1), openR = open2(rawR, Rr.f, 1)
  const hard = br.map((b, i) => b || tun[i]!)
  if (hard.some(Boolean)) {
    const old = (side: number) => whittaker(eid.map((e, i) => g.brink(g.edges[e]!, al[i]!, way[i]! * side)), one.map(() => 1), 200), oL = old(-1), oR = old(1)
    // In the middle of a junction the kerb beside a bridge is the one of the other street. Its corners make the room there.
    const calm = (v: number[]) => {
      const first = g.byNode[st[0]!.fwd ? st[0]!.e.a : st[0]!.e.b]!.length > 2, final = g.byNode[n0]!.length > 2, M = Math.min(28, n >> 1)
      if (first) for (let i = M - 1; i >= 0; i--) v[i] = Math.min(v[i]!, v[i + 1]!)
      if (final) for (let i = n - M; i < n; i++) v[i] = Math.min(v[i]!, v[i - 1]!)
    }
    if (n > 4) for (const v of [oL, oR]) calm(v)
    const far = hard.map((h) => (h ? 0 : Infinity))
    for (let i = 1; i < n; i++) far[i] = Math.min(far[i]!, far[i - 1]! + 1)
    for (let i = n - 2; i >= 0; i--) far[i] = Math.min(far[i]!, far[i + 1]! + 1)
    far.forEach((d, i) => { const t = Math.min(1, d / TAPER), k = t * t * (3 - 2 * t); L.f[i] = L.f[i]! * k + oL[i]! * (1 - k); Rr.f[i] = Rr.f[i]! * k + oR[i]! * (1 - k); sx[i] = sx[i]! * k + x[i]! * (1 - k); sz[i] = sz[i]! * k + z[i]! * (1 - k) })
  }
  return { x: sx, z: sz, nx, nz, l: L.f, r: Rr.f, rawL, rawR, near, known, bayL: L.bay, bayR: Rr.bay, kL, kR, eid, al, openL, openR }
}
