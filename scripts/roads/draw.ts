/** Draws the new road shape on the satellite photo, with the sources it was made from. */
import pc from 'polygon-clipping'
import { chromium } from 'playwright-core'
import { g, proj, shapes, streets, pkaShapes, islands } from './data.ts'
import { stripe, type Stripe } from './stripe.ts'
import { corners, indexOf, type P } from './corner.ts'
async function tile(Z: number, a: number, b: number): Promise<Buffer> {
  for (let t = 0; ; t++) try { const r = await fetch(`https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/${Z}/${b}/${a}`, { signal: AbortSignal.timeout(8000) }); return Buffer.from(await r.arrayBuffer()) } catch { if (t === 2) { console.log('no photo', a, b); return Buffer.alloc(0) } await new Promise((r) => setTimeout(r, 1500)) }
}
const S = streets(), street = new Map<number, number>(); S.forEach((s, i) => s.forEach((l) => street.set(l.e.id, i)))
const [out, ...spots] = process.argv.slice(2)
if (!out || !spots.length) { console.log('node scripts/roads/draw.ts out.png "50.0754,14.44575" ["lat,lon,half size in metres" ...]'); process.exit(1) }
const SP = spots.map((s): [string, number, number, number, number] => { const [lat, lon, R = 40] = s.split(',').map(Number) as [number, number, number?]; return [s, lat, lon, R, R < 50 ? 1.4 : 1] })
const mm = (r: P[]): P[] => r.map((p): P => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000])
const fig = await Promise.all(SP.map(async ([name, lat, lon, R, br]) => { const [cx, cz] = proj.fromLonLat(lon, lat), Z = R < 50 ? 20 : 19, ts = proj.tileSize(Z), [a0, b0] = proj.tileAt(Z, cx - R, cz - R), [a1, b1] = proj.tileAt(Z, cx + R, cz + R), jobs: Promise<string>[] = []
  for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) jobs.push((async () => { const buf = await tile(Z, a, b); const [x, z] = proj.tileOrigin(Z, a, b); return `<image x="${x}" y="${z}" width="${ts + .03}" height="${ts + .03}" href="data:image/jpeg;base64,${buf.toString('base64')}"/>` })())
  const photo = (await Promise.all(jobs)).join(''), near = g.near(cx, cz, R * 1.4).filter((e) => g.project(e, cx, cz).d < R * 1.6), strips = [...new Set(near.map((e) => street.get(e.id)!))].map((i) => stripe(S[i]!)), ix = indexOf(strips)
  const box = (r: P[]) => r.some((p) => Math.abs(p[0] - cx) < R * 1.5 && Math.abs(p[1] - cz) < R * 1.5)
  // In short pieces, so only the part around here is joined
  const rings: P[][] = strips.flatMap((t: Stripe) => { const o: P[][] = []; for (let i = 0; i + 1 < t.x.length; i += 12) { const j = Math.min(t.x.length - 1, i + 12), A: P[] = [], B: P[] = []; for (let k = i; k <= j; k++) { A.push([t.x[k]! + t.nx[k]! * t.r[k]!, t.z[k]! + t.nz[k]! * t.r[k]!]); B.push([t.x[k]! - t.nx[k]! * t.l[k]!, t.z[k]! - t.nz[k]! * t.l[k]!]) } const q = [...A, ...B.reverse()]; q.push(q[0]!); o.push(mm(q)) } return o }).filter(box)
  const nodes = [...new Set(near.flatMap((e) => [e.a, e.b]))].filter((n) => g.byNode[n]!.length > 2 && Math.hypot(g.nodeX[n]! - cx, g.nodeZ[n]! - cz) < R * 1.6), cs = nodes.map((n) => ({ n, ...corners(ix, n) }))
  for (const { n, curves } of cs) for (const c of curves) { const q: P[] = [[g.nodeX[n]!, g.nodeZ[n]!], ...c, [g.nodeX[n]!, g.nodeZ[n]!]]; rings.push(mm(q)) }
  let whole = pc.union([rings[0]!] as any, ...(rings.slice(1).map((r) => [r]) as any)) as any as P[][][]
  const isl = islands.map((r) => { const o: P[] = []; for (let i = 0; i < r.length; i += 2) o.push([r[i]!, r[i + 1]!]); return mm(o) }).filter(box); if (isl.length) whole = pc.difference(whole as any, ...(isl.map((r) => [r]) as any)) as any
  console.log(name, 'corners', cs.reduce((s, c) => s + c.want, 0), 'curves', cs.reduce((s, c) => s + c.curves.length, 0))
  const w = R / 200, path = (r: ArrayLike<number>, c: string) => { let o = 'M'; for (let i = 0; i < r.length; i += 2) o += `${i ? 'L' : ''}${r[i]} ${r[i + 1]}`; return `<path d="${o}" fill="none" stroke="${c}" stroke-width="${w}"/>` }, inb = (r: ArrayLike<number>) => { for (let i = 0; i < r.length; i += 2) if (Math.abs(r[i]! - cx) < R * 2 && Math.abs(r[i + 1]! - cz) < R * 2) return true; return false }
  const raw = shapes.filter((s) => s.kind === 'road' || s.kind === 'parking').flatMap((s) => s.rings.filter(inb).map((r) => path(r, s.kind === 'road' ? '#00e5ff' : '#ffb300'))).join('') + pkaShapes.filter(inb).map((r: any) => path(r, '#ffd8a8')).join('') + near.map((e) => path(e.pts, '#ff00e6')).join('')
  const d = whole.flat().map((r: P[]) => `M${r.map((p) => p.join(' ')).join('L')}Z`).join('')
  return `<figure><figcaption>${name}</figcaption><svg width="800" height="800" viewBox="${cx - R} ${cz - R} ${2 * R} ${2 * R}"><g style="filter:brightness(${br})">${photo}</g>${raw}<path d="${d}" fill="#4dff00" fill-opacity=".18" stroke="#fff" stroke-width="${w * 2}" fill-rule="evenodd"/></svg></figure>` }))
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' }), p = await b.newPage({ viewport: { width: 1620, height: 835 * Math.ceil(SP.length / 2) } })
await p.setContent(`<style>body{margin:4px;background:#111;color:#fff;font:16px sans-serif;display:grid;grid-template-columns:1fr 1fr;gap:4px}figure{margin:0}</style>${fig.join('')}`); await p.screenshot({ path: out }); await b.close()
