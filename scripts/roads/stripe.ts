/** A road as a smooth stripe: a centre line, and a width to each side that follows the kerb minus parking. */
import { g, terrain, kerb0, kerb1, free0, cast, halfOf, pks, tagged, type Has, type Link } from './data.ts'
import { SAME_LEVEL } from '../../src/core/decks.ts'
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
export interface Stripe { x: number[]; z: number[]; nx: number[]; nz: number[]; l: number[]; r: number[]; rawL: number[]; rawR: number[]; near: boolean[]; known: boolean[]; bayL: boolean[]; bayR: boolean[]; kL: number[]; kR: number[]; eid: number[]; al: number[]; openL: number[]; openR: number[]; /** Where the survey says nothing about the edge of this road: it is missing, or opens up right beside such a gap */ wideL: boolean[]; wideR: boolean[] }
const LANE = 3.0
/** Narrowest road in metres: normally, and where the kerbs themselves are closer than that */
const MIN_ROAD = 4, MIN_TIGHT = 3.5
/** Streets go over to the width of a bridge within this distance, in metres */
const TAPER = 25
/** Where the survey stops, the road goes over from one width to another within this distance, in metres */
const END = 10
/** The width has to stay the same over this distance before the survey stops, in metres */
const STEADY = 20
/** A surface that goes on this much further than the road is a car park or a square, in metres */
const WIDE = 3
/** That far from where the survey stops, the road still keeps its width in one of those, in metres */
const ALONG = 40
/** How far before a tunnel the survey can end on one side already, in metres */
const SLANT = 5
/** Shorter gaps in the survey are bridged by the line of the kerb before and after, in metres */
const BLANK = 20
/** Two pieces of the survey that are this close touch each other, in metres */
const STEP = 0.35
/** How far around a spot on a bridge counts, in metres */
const SEAM = 12
/** Beside a bridge, the survey has to be narrow for more than twice this to count, in metres */
const SHORT = 4
/** Where mapped parking ends, the road opens up to the kerb within this distance, in metres. It closes the same way before the next parking. */
const EASE = 10
/** Tags don't count where less than this is left between the cars, in metres. The survey's road ends at the cars there. */
const BETWEEN = 2.5
/** Shorter gaps between two parkings stay closed, or the edge would wave. The second one is for a gap at the end of a street. */
const GAP = 30, GAP_END = 15
/** The longest dent in the kerb that is taken for parking, in metres */
const BAY = 100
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
    let end = 1
    while (ok(end) && i + dir * end >= 0 && i + dir * end < n && !(end > 3 && at(end)! < level + 0.5)) end++
    // A road that stays wide has just become wider.
    // A bay closes as suddenly as it opens. A lane that slowly gets wider, or a side road, is no bay.
    const shut = !ok(end) || i + dir * end < 0 || i + dir * end >= n || at(Math.max(0, end - 3))! - at(end)! > 1.2
    if (end <= BAY && shut) for (let d = 1; d < end; d++) out[i + dir * d] = true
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
/** Height of the ground, or of the closest bridge. `h` if there is no bridge around. */
function heightOf(piece: Has, x: number, z: number, h: number): number {
  if (piece !== kerb1) return terrain.at(x, z)
  let best = 25
  for (const e of g.near(x, z, 25)) if (e.bridge) { const p = g.project(e, x, z); if (p.d < best) { best = p.d; h = g.heightOn(e, p.along, p.x, p.z) } }
  return h
}
/**
 * Distance to the edge of the road, across the seams of the survey. That keeps bridges and the ground apart, so a road that goes onto a bridge is cut in two.
 * Where one piece ends and the other one starts, the road goes on, unless there is a wall. If the other one was there before already, it is a road passing below or above.
 * The kerb of such a road can also start right at the edge of a bridge, so the other piece has to be at about the height `h` of the road.
 */
function toEdge(from: Has, to: Has, x: number, z: number, dx: number, dz: number, h: number, far = 20): number {
  let at = 0, [here, other] = [from, to]
  // A road can go onto a narrow bridge and off it again.
  for (let k = 0; k < 4; k++) {
    const X = x + dx * at, Z = z + dz * at, d = cast(here, X, Z, dx, dz, far - at), on = d + STEP, back = Math.max(0, d - 2 * STEP)
    if (at + on >= far || !other.has(X + dx * on, Z + dz * on) || other.has(X + dx * back, Z + dz * back)) return at + d
    if (here.walls!.first(X, Z, dx, dz, on) < on || other.walls!.first(X, Z, dx, dz, on) < on) return at + d
    if (Math.abs(heightOf(other, X + dx * (on + 1), Z + dz * (on + 1), h) - h) > SAME_LEVEL) return at + d
    at += on; [here, other] = [other, here]
  }
  return at
}
/** The largest or smallest value within SHORT metres */
const most = (v: number[], pick: (...a: number[]) => number) => v.map((_, i) => pick(...v.slice(Math.max(0, i - SHORT), i + SHORT + 1)))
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
  for (let i = 0; i < n; i++) { const [p, q] = br[i] ? [kerb1, kerb0] : [kerb0, kerb1], X = sx[i]!, Z = sz[i]!, gr = p.has(X, Z) ? p : q, on = gr.has(X, Z), h = g.heightOn(g.edges[eid[i]!]!, al[i]!, X, Z); known.push(on)
    const other = gr === kerb0 ? kerb1 : kerb0, a = on ? toEdge(gr, other, X, Z, -nx[i]!, -nz[i]!, h) : 0, b = on ? toEdge(gr, other, X, Z, nx[i]!, nz[i]!, h) : 0; kL.push(a); kR.push(b)
    // Parking only counts where it leaves room for a car
    const cut = on && gr === kerb0 && free0.has(X, Z), c = cut ? toEdge(free0, kerb1, X, Z, -nx[i]!, -nz[i]!, h) : a, d = cut ? toEdge(free0, kerb1, X, Z, nx[i]!, nz[i]!, h) : b, ok = c >= 1 && d >= 1 && c + d >= 2
    rawL.push(ok ? c : a); rawR.push(ok ? d : b) }
  // Nothing is measured in tunnels, where the survey only shows the street above, and in long gaps of the survey.
  const gap = new Array<boolean>(n).fill(false)
  for (let i = 0; i < n;) {
    let j = i
    while (j < n && (tun[j] || !known[j])) j++
    if (j - i >= BLANK || tun.slice(i, j).some(Boolean) || br.slice(i, j).some(Boolean)) gap.fill(true, i, j)
    i = Math.max(j, i + 1)
  }
  // The survey often ends at a slant there. The last measurements then leave through the mouth instead of reaching the kerb, so the kerb goes on from just before.
  for (let i = 0; i < n; i++) for (const way of [-1, 1]) {
    if (gap[i] || !gap[i - way]) continue
    const from = Array.from({ length: END }, (_, q) => i + way * (SLANT + q)).filter((q) => known[q] && !gap[q] && !near[q])
    if (from.length < END / 2) continue
    for (const v of [kL, kR, rawL, rawR]) { const usual = from.map((q) => v[q]!).sort((p, q) => p - q)[from.length >> 1]!; for (let q = 0; q < SLANT && !gap[i + way * q]; q++) v[i + way * q] = Math.max(v[i + way * q]!, usual) }
  }
  // The road line goes on in a gap, so the road does too. It keeps the width from before the gap, if that is really the one of this road.
  for (let i = 0; i < n;) {
    if (!gap[i]) { i++; continue }
    let j = i
    while (j < n && gap[j]) j++
    /** The width on both sides next to the gap, or null: in a junction, a square or a car park it changes all the time, and another road on the same surface has a part of it. */
    const beside = (from: number, way: number): [number, number] | null => {
      const at = Array.from({ length: STEADY }, (_, q) => from + way * q).filter((q) => q >= 0 && q < n && known[q] && !gap[q] && !near[q])
      if (at.length < STEADY / 2) return null
      const [l, r] = [rawL, rawR].map((v) => at.map((q) => v[q]!).sort((p, q) => p - q)) as [number[], number[]], a = Math.floor(at.length * 0.1), b = at.length - 1 - a, m = at.length >> 1
      if (l[b]! - l[a]! > 1 || r[b]! - r[a]! > 1 || l[m]! + r[m]! > 2.5 * 2 * halfOf(g.edges[eid[from]!]!)) return null
      const c = at[0]!, X = sx[c]!, Z = sz[c]!, h = g.heightOn(g.edges[eid[c]!]!, al[c]!, X, Z)
      for (const o of g.near(X, Z, 20)) {
        if (st.some((s) => s.e === o)) continue
        const q = g.project(o, X, Z), d = (q.x - X) * nx[c]! + (q.z - Z) * nz[c]!
        if (q.d > 0.5 && Math.abs(d) > q.d * 0.9 && d > -l[m]! && d < r[m]! && Math.abs(g.heightOn(o, q.along, q.x, q.z) - h) < SAME_LEVEL) return null
      }
      return [l[m]!, r[m]!]
    }
    const before = i ? beside(i - 1, -1) : null, after = j < n ? beside(j, 1) : null
    // It only goes on as long as the number of lanes stays the same.
    let a = i, b = j
    if (before) while (a < j && lanes[a] === lanes[i - 1]) a++
    if (after) while (b > i && lanes[b - 1] === lanes[j]) b--
    for (const [v, s] of [[rawL, 0], [rawR, 1]] as const) {
      const want = Array.from({ length: j - i }, (_, d) => {
        const q = i + d, first = before && q < a ? before[s] : null, last = after && q >= b ? after[s] : null
        return first !== null && last !== null ? first + ((last - first) * d) / (j - i) : first ?? last ?? halfOf(g.edges[eid[q]!]!)
      })
      // No steps where one of them takes over from the other
      want.forEach((_, d) => { const w = want.slice(Math.max(0, d - END), d + END + 1); v[i + d] = w.reduce((p, q) => p + q, 0) / w.length })
    }
    for (let q = i; q < j; q++) { kL[q] = rawL[q]!; kR[q] = rawR[q]!; known[q] = false }
    i = j
  }
  // Where the survey opens up into a car park or a junction right beside a gap, the road keeps its width too, up to the junction.
  const kept = [...gap], wideL = [...gap], wideR = [...gap]
  for (let i = 0; i < n; i++) for (const way of [-1, 1]) {
    if (gap[i] || !gap[i - way]) continue
    for (const [k, raw, wide] of [[kL, rawL, wideL], [kR, rawR, wideR]] as const) {
      const own = raw[i - way]!
      for (let q = i, d = 0; d < ALONG && q >= 0 && q < n && !gap[q] && raw[q]! > own + WIDE; q += way, d++) { k[q] = raw[q] = own; kept[q] = wide[q] = true }
    }
  }
  /** The open surface to both sides without the seams, also past the middle between two bridges */
  const wholeL = [...rawL], wholeR = [...rawR]
  if (br.some(Boolean)) for (const [k, whole] of [[kL, wholeL], [kR, wholeR]] as const) {
    for (let i = 0; i < n; i++) if (br[i] && known[i]) {
      const around: number[] = []
      for (let j = Math.max(0, i - SEAM); j <= Math.min(n - 1, i + SEAM); j++) if (br[j] && known[j]) around.push(k[j]!)
      around.sort((a, b) => a - b)
      whole[i] = Math.max(k[i]!, around[Math.floor((around.length - 1) * 0.75)]!)
    }
  }
  // The seam at the end of a bridge goes on for a few metres beside it. Without this, the road opening up again after it looks like the start of a parking bay.
  if (br.some(Boolean)) {
    const beside = br.map((b, i) => !b && known[i]! && br.slice(Math.max(0, i - SEAM), i + SEAM + 1).some(Boolean))
    for (const v of [kL, kR, rawL, rawR]) { const whole = most(most(v, Math.max), Math.min); beside.forEach((b, i) => { if (b) v[i] = Math.max(v[i]!, whole[i]!) }) }
  }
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
  const open = known.map((k, i) => (k && !near[i]) || kept[i]!)
  const least = lanes.map((v) => Math.max(1.5, v * LANE / 2 - 1)), widest = lanes.map(() => 16)
  // One line along the parking and one along the kerb, and the road goes from one to the other
  const both = (raw: number[], k: number[]) => {
    const parked = raw.map((v, i) => known[i]! && k[i]! - v > 0.5)
    if (!parked.some(Boolean)) return side(raw, open, least, widest)
    const t = opening(parked), a = side(raw, open.map((o, i) => o && !t[i]), least, widest), b = side(k, open, least, widest)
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
        if (o.tunnel || st.some((l) => l.e === o)) continue
        const q = g.project(o, sx[i]!, sz[i]!)
        // Two bridges side by side don't always end at the same spot, but a street below is not the same road.
        if (o.bridge !== br[i] && Math.abs(g.heightOn(o, q.along, q.x, q.z) - g.heightOn(g.edges[eid[i]!]!, al[i]!, sx[i]!, sz[i]!)) > 1) continue
        const d = ((q.x - sx[i]!) * nx[i]! + (q.z - sz[i]!) * nz[i]!) * way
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
  const openL = open2(br.some(Boolean) ? wholeL : rawL, L.f, -1), openR = open2(br.some(Boolean) ? wholeR : rawR, Rr.f, 1)
  const hard = br.map((b, i) => b && !gap[i])
  // A short bridge in the middle of a junction has no width of its own there, so the streets beside it go on over it.
  for (let i = 0; i < n;) {
    if (!hard[i]) { i++; continue }
    let j = i
    while (j < n && hard[j]) j++
    if (j - i < n && Array.from({ length: j - i }, (_, q) => i + q).every((q) => near[q])) hard.fill(false, i, j)
    i = j
  }
  if (hard.some(Boolean)) {
    /** Their widths, a bit smoothed. Beside them it goes on with the last one. */
    const own = (k: number[]) => {
      const out = new Array<number>(n).fill(NaN)
      for (let i = 0; i < n;) {
        if (!hard[i]) { i++; continue }
        let j = i
        while (j < n && hard[j]) j++
        const v = k.slice(i, j)
        // Nor does the end of a longer one, so its last width before the junction goes on
        const clear = v.map((_, q) => q).filter((q) => !near[i + q])
        if (clear.length) { const a = v[clear[0]!]!, b = v[clear[clear.length - 1]!]!; for (let q = 0; q < clear[0]!; q++) v[q] = a; for (let q = clear[clear.length - 1]! + 1; q < v.length; q++) v[q] = b }
        whittaker(v, v.map(() => 1), 200).forEach((w, q) => { out[i + q] = Math.max(1, w) })
        i = j
      }
      const next: number[] = new Array(n).fill(-1), prev: number[] = new Array(n).fill(-1)
      for (let i = 0; i < n; i++) prev[i] = hard[i] ? i : i ? prev[i - 1]! : -1
      for (let i = n - 1; i >= 0; i--) next[i] = hard[i] ? i : i + 1 < n ? next[i + 1]! : -1
      return out.map((v, i) => (hard[i] ? v : out[prev[i]! < 0 || (next[i]! >= 0 && next[i]! - i < i - prev[i]!) ? next[i]! : prev[i]!]!))
    }
    const oL = own(kL), oR = own(kR)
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
    // Streets beside them still end at the kerb. Where the survey is only narrow for a few metres, that is the seam at the end of the bridge.
    for (const [f, k] of [[L.f, kL], [Rr.f, kR]] as const) {
      const kerb = most(most(k, Math.max), Math.min)
      const over = cover(f.map((v, i) => (!hard[i] && known[i] && !near[i] && far[i]! < TAPER ? Math.max(0, Math.min(v - 1.5, v - kerb[i]!)) : 0)), 6)
      // Never narrower than the kerb itself: the next spot can be further out than this one
      over.forEach((c, i) => { if (!hard[i]) f[i] = Math.max(Math.min(f[i]!, kerb[i]!), f[i]! - c * Math.min(1, far[i]! / 6)) })
    }
  }
  // Gaps have the width from above. What is measured beside them stays as it is, so the change from one to the other is inside the gap.
  for (let i = 0; i < n;) {
    if (!gap[i]) { i++; continue }
    let j = i
    while (j < n && gap[j]) j++
    const ease = (t: number) => { const q = Math.max(0, Math.min(1, t)); return q * q * (3 - 2 * q) }
    for (const [f, want] of [[L.f, rawL], [Rr.f, rawR]] as const) {
      const first = i ? f[i - 1]! - want[i]! : 0, last = j < n ? f[j]! - want[j - 1]! : 0
      for (let q = i; q < j; q++) f[q] = Math.max(1, want[q]! + first * (1 - ease((q - i) / END)) + last * (1 - ease((j - q) / END)))
    }
    for (let q = i; q < j; q++) {
      const more = Math.max(0, MIN_ROAD - L.f[q]! - Rr.f[q]!) / 2, t = ease(Math.min(i ? q - i : TAPER, j < n ? j - q : TAPER) / TAPER)
      L.f[q]! += more; Rr.f[q]! += more; sx[q] = sx[q]! + (x[q]! - sx[q]!) * t; sz[q] = sz[q]! + (z[q]! - sz[q]!) * t
    }
    i = j
  }
  return { x: sx, z: sz, nx, nz, l: L.f, r: Rr.f, rawL, rawR, near, known, bayL: L.bay, bayR: Rr.bay, kL, kR, eid, al, openL, openR, wideL, wideR }
}
