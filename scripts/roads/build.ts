/**
 * Works out the shape of every road in the city, and writes it to
 *   public/cities/prague/roads.bin    (see src/core/road-shape.ts)
 * Needs the files of `build-city.ts`, which runs this at its end.
 *
 * While trying things out, only some places (x, z and radius in metres), which takes seconds:
 *   node scripts/roads/build.ts -1932,4394,100 3810,4054,100
 * That leaves the rest of the city as it was, so build all of it in the end.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import type { Edge } from '../../src/core/graph.ts'
import { packShape, shapeSamples, SHAPE_VERSION } from '../../src/core/road-shape.ts'

/** Each part needs 2 GB of memory */
const PARTS = 8
/** Islands this close to the line of a road are left out, or they would block it */
const CLEAR = 1.3

interface Result { sides: [number, number[]][]; corners: [number, number[]][]; want: number; got: number; gaps: number[][]; starts?: number[] }
interface Job { part: number; parts: number; places: number[][] }
const FILE = new URL('../../public/cities/prague/roads.bin', import.meta.url)
const run = (job: Job) => new Promise<Result>((done, fail) => {
  const w = new Worker(new URL(import.meta.url), { workerData: job })
  w.on('message', done); w.on('error', fail)
})

const places = isMainThread && process.argv[1] === fileURLToPath(import.meta.url) ? process.argv.slice(2).map((a) => a.split(',').map(Number)) : []
if (places.some((p) => p.length !== 3 || !p.every(Number.isFinite))) throw new Error('Give every place as x,z,radius')

if (isMainThread && places.length) {
  const t0 = Date.now(), { sides, corners, starts } = await run({ part: 0, parts: 1, places })
  const buf = readFileSync(FILE), bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), [version, ns, nc, ni] = new Int32Array(bytes, 0, 4) as unknown as [number, number, number, number]
  const old = new Int32Array(bytes, 16, nc), row = new Int16Array(bytes, 16 + (nc + ni) * 4, ns)
  if (version !== SHAPE_VERSION || ns !== starts!.at(-1)) throw new Error('The road map has changed. Build the whole city first.')
  for (const [id, v] of sides) row.set(v, starts![id]!)
  // Corners are sorted by their node
  const all = new Map<number, number[]>()
  for (let i = 0; i < nc;) { const size = 11 + (old[i + 1]! + old[i + 2]!) * 2, list = all.get(old[i]!) ?? []; list.push(...old.subarray(i, i + size)); all.set(old[i]!, list); i += size }
  for (const [n, v] of corners) all.set(n, v)
  writeFileSync(FILE, packShape({ sides: row, corners: Int32Array.from([...all].sort((a, b) => a[0] - b[0]).flatMap(([, v]) => v)), islands: new Int32Array(bytes, 16 + nc * 4, ni) }))
  console.log(`road shapes: only ${sides.length} roads and ${corners.length} junctions, ${((Date.now() - t0) / 1000).toFixed(1)} s. Build the whole city before you commit.`)
} else if (isMainThread) {
  const t0 = Date.now()
  const parts = await Promise.all(Array.from({ length: PARTS }, (_, part) => run({ part, parts: PARTS, places: [] })))
  const { g, islands: drawn } = await import('./data.ts')
  // Several junctions find the same gap, and a gap can be an island that is drawn too.
  const spot = (r: ArrayLike<number>) => { let x = 0, z = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]!; z += r[i + 1]! } return [(x * 2) / r.length, (z * 2) / r.length] as const }
  const islands: ArrayLike<number>[] = [], spots = new Map<string, (readonly [number, number])[]>()
  for (const r of [...drawn, ...parts.flatMap((p) => p.gaps)]) {
    const [x, z] = spot(r), i = Math.floor(x / 10), j = Math.floor(z / 10)
    if (islands.length >= drawn.length && [-1, 0, 1].some((a) => [-1, 0, 1].some((b) => spots.get(`${i + a},${j + b}`)?.some((p) => Math.hypot(p[0] - x, p[1] - z) < 1.5)))) continue
    islands.push(r); const k = `${i},${j}`, l = spots.get(k); if (l) l.push([x, z]); else spots.set(k, [[x, z]])
  }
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
    islands: Int32Array.from(keep.flatMap((r) => [soft(r).length / 2, ...soft(r).map((v) => Math.round(v * 100))])),
  })
  writeFileSync(FILE, bytes)
  const want = parts.reduce((s, p) => s + p.want, 0), got = parts.reduce((s, p) => s + p.got, 0)
  console.log(`road shapes: ${sides.length} roads, ${got} of ${want} corners with a curve, ${keep.length} of ${islands.length} islands, ${(bytes.length / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed()} s`)
} else {
  // Each part would say the same about the survey.
  console.log = () => {}
  const { g, streets } = await import('./data.ts'), { stripe } = await import('./stripe.ts'), { beyondIds, corners, indexOf, tips } = await import('./corner.ts'), { gapsAround } = await import('./gaps.ts')
  const t0 = Date.now(), { part, parts, places } = workerData as Job, S = streets(), street = new Map<number, number>(), made = new Map<number, ReturnType<typeof stripe>>()
  S.forEach((s, i) => s.forEach((l) => street.set(l.e.id, i)))
  const get = (i: number) => { let t = made.get(i); if (!t) made.set(i, t = stripe(S[i]!)); return t }
  const out: Result = { sides: [], corners: [], want: 0, got: 0, gaps: [] }, cm = (v: number) => Math.round(v * 100)
  const here = (x: number, z: number) => !places.length || places.some(([a, b, r]) => Math.hypot(x - a!, z - b!) < r!)
  const wanted = (e: Edge) => !places.length || places.some(([a, b, r]) => g.project(e, a!, b!).d < r!)
  S.forEach((s, i) => {
    if (i % parts !== part || !s.some((l) => wanted(l.e))) return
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
      if (wanted(e)) out.sides.push([e.id, row])
      first += m
    }
  })
  // Neighbours together, so most streets are only needed in one part
  const nodes = [...g.byNode.keys()].filter((n) => g.byNode[n]!.length > 2 && here(g.nodeX[n]!, g.nodeZ[n]!)).sort((a, b) => g.nodeX[a]! - g.nodeX[b]! || a - b)
  const from = Math.floor((nodes.length * part) / parts), to = Math.floor((nodes.length * (part + 1)) / parts)
  const t1 = Date.now()
  for (const n of nodes.slice(from, to)) {
    const ix = indexOf([...new Set(g.byNode[n]!.map((id) => street.get(id)!))].map(get)), c = corners(ix, n)
    out.want += c.want; out.got += c.got
    const far = [...new Set([...g.byNode[n]!, ...beyondIds(n)])], all = tips(indexOf([...new Set(far.map((id) => street.get(id)!))].map(get)), n)
    out.corners.push([n, [...c.curves, ...all].flatMap((v) => [n, v.from.length, v.to.length, ...[...v.curve, ...v.from, ...v.to].flatMap(([x, z]) => [cm(x - g.nodeX[n]!), cm(z - g.nodeZ[n]!)])])])
  }
  if (!places.length) out.gaps = gapsAround(nodes.slice(from, to))
  if (places.length) { out.starts = [0]; for (const e of g.edges) out.starts.push(out.starts.at(-1)! + shapeSamples(e.len) * 4) }
  if (process.env.TIMES) console.error(part, 'roads', t1 - t0, 'corners', Date.now() - t1, 'ms,', made.size, 'streets')
  parentPort!.postMessage(out)
}

/** An island without sharp corners: each one is cut off twice, at most half a metre from its tip */
function soft(r: ArrayLike<number>): number[] {
  let p = Array.from(r)
  for (let pass = 0; pass < 2; pass++) {
    const out: number[] = [], n = p.length
    for (let i = 0; i < n; i += 2) {
      const x = p[i]!, z = p[i + 1]!, toward = (k: number, most: number) => { const a = p[(k + n) % n]! - x, b = p[(k + 1 + n) % n]! - z, l = Math.hypot(a, b) || 1, t = Math.min(most, l / 3) / l; return [x + a * t, z + b * t] }
      const ax = x - p[(i - 2 + n) % n]!, az = z - p[(i - 1 + n) % n]!, bx = p[(i + 2) % n]! - x, bz = p[(i + 3) % n]! - z
      // Round enough already
      if (ax * bx + az * bz > 0.9 * Math.hypot(ax, az) * Math.hypot(bx, bz)) out.push(x, z)
      else out.push(...toward(i - 2, 0.5), ...toward(i + 2, 0.5))
    }
    p = out
  }
  return p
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
