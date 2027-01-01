/**
 * Works out the shape of every road in the city, and writes it to
 *   public/cities/prague/roads.bin    (see src/core/road-shape.ts)
 * Needs the files of `build-city.ts`, which runs this at its end.
 */
import { writeFileSync } from 'node:fs'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { packShape, shapeSamples } from '../../src/core/road-shape.ts'

const PARTS = 12
/** Islands this close to the line of a road are left out, or they would block it */
const CLEAR = 1.3

interface Result { sides: [number, number[]][]; corners: [number, number[]][]; want: number; got: number }

if (isMainThread) {
  const t0 = Date.now()
  const parts = await Promise.all(Array.from({ length: PARTS }, (_, part) => new Promise<Result>((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: part })
    w.on('message', done); w.on('error', fail)
  })))
  const { g, islands } = await import('./data.ts')
  const byId = (a: [number, unknown], b: [number, unknown]) => a[0] - b[0]
  const sides = parts.flatMap((p) => p.sides).sort(byId), corners = parts.flatMap((p) => p.corners).sort(byId)
  if (sides.length !== g.edges.length) throw new Error(`${g.edges.length - sides.length} roads have no shape`)
  const keep = islands.filter((r) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]!); x1 = Math.max(x1, r[i]!); z0 = Math.min(z0, r[i + 1]!); z1 = Math.max(z1, r[i + 1]!) }
    const x = (x0 + x1) / 2, z = (z0 + z1) / 2, size = Math.hypot(x1 - x0, z1 - z0) / 2
    return !g.near(x, z, size + 5).some((e) => {
      if (e.tunnel || e.bridge || g.project(e, x, z).d > size + CLEAR) return false
      for (let s = 0, n = Math.ceil(e.len / 0.5); s <= n; s++) { const p = g.pointAt(e, (s / n) * e.len); if (Math.hypot(p.x - x, p.z - z) < size + CLEAR && near(r, p.x, p.z)) return true }
      return false
    })
  })
  const bytes = packShape({
    sides: Int16Array.from(sides.flatMap(([, v]) => v)),
    corners: Int32Array.from(corners.flatMap(([, v]) => v)),
    islands: Int32Array.from(keep.flatMap((r) => [r.length / 2, ...Array.from(r, (v) => Math.round(v * 100))])),
  })
  writeFileSync(new URL('../../public/cities/prague/roads.bin', import.meta.url), bytes)
  const want = parts.reduce((s, p) => s + p.want, 0), got = parts.reduce((s, p) => s + p.got, 0)
  console.log(`road shapes: ${sides.length} roads, ${got} of ${want} corners with a curve, ${keep.length} of ${islands.length} islands, ${(bytes.length / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed()} s`)
} else {
  // Each part would say the same about the survey.
  console.log = () => {}
  const { g, streets } = await import('./data.ts'), { stripe } = await import('./stripe.ts'), { corners, indexOf } = await import('./corner.ts')
  const part = workerData as number, S = streets(), street = new Map<number, number>(), made = new Map<number, ReturnType<typeof stripe>>()
  S.forEach((s, i) => s.forEach((l) => street.set(l.e.id, i)))
  const get = (i: number) => { let t = made.get(i); if (!t) made.set(i, t = stripe(S[i]!)); return t }
  const out: Result = { sides: [], corners: [], want: 0, got: 0 }, cm = (v: number) => Math.round(v * 100)
  S.forEach((s, i) => {
    if (i % PARTS !== part) return
    const t = get(i), wideL = t.l.map((v, k) => Math.max(v, t.openL[k]!)), wideR = t.r.map((v, k) => Math.max(v, t.openR[k]!))
    let first = 0
    for (const { e, fwd } of s) {
      const m = Math.max(1, Math.round(e.len)), n = shapeSamples(e.len), row: number[] = []
      for (let k = 0; k < n; k++) {
        const f = k / (n - 1), at = first + (fwd ? f : 1 - f) * m, a = Math.min(t.x.length - 2, Math.floor(at)), w = at - a, p = g.pointAt(e, f * e.len)
        const side = (o: number[], by: number) => [t.x, t.z].map((c, d) => { const q = (j: number) => c[j]! + (d ? t.nz : t.nx)[j]! * o[j]! * by; return q(a) + (q(a + 1) - q(a)) * w }) as [number, number]
        const L = side(wideL, -1), R = side(wideR, 1), [l, r] = fwd ? [L, R] : [R, L]
        row.push(...[l[0] - p.x, l[1] - p.z, r[0] - p.x, r[1] - p.z].map((v) => { if (Math.abs(v) > 320) throw new Error(`road ${e.id} is ${v} m wide`); return cm(v) }))
      }
      out.sides.push([e.id, row])
      first += m
    }
  })
  // Neighbours together, so most streets are only needed in one part
  const nodes = [...g.byNode.keys()].filter((n) => g.byNode[n]!.length > 2).sort((a, b) => g.nodeX[a]! - g.nodeX[b]! || a - b)
  const from = Math.floor((nodes.length * part) / PARTS), to = Math.floor((nodes.length * (part + 1)) / PARTS)
  for (const n of nodes.slice(from, to)) {
    const c = corners(indexOf([...new Set(g.byNode[n]!.map((id) => street.get(id)!))].map(get)), n)
    out.want += c.want; out.got += c.got
    out.corners.push([n, c.curves.flatMap((v) => [n, v.from.length, v.to.length, ...[...v.curve, ...v.from, ...v.to].flatMap(([x, z]) => [cm(x - g.nodeX[n]!), cm(z - g.nodeZ[n]!)])])])
  }
  parentPort!.postMessage(out)
}

/** Whether a spot is on an island, or close to it */
function near(r: ArrayLike<number>, x: number, z: number): boolean {
  let odd = false
  for (let i = 0; i < r.length; i += 2) {
    const j = (i + 2) % r.length, ax = r[i]!, az = r[i + 1]!, ux = r[j]! - ax, uz = r[j + 1]! - az, t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
    if (Math.hypot(ax + ux * t - x, az + uz * t - z) < CLEAR) return true
    if (az > z !== az + uz > z && x < ax + ((z - az) / uz) * ux) odd = !odd
  }
  return odd
}
