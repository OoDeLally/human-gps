/**
 * Turns public data into the static files one city needs:
 *   public/cities/<id>/city.json    road graph and places (OpenStreetMap, ODbL)
 *   public/cities/<id>/heights.bin  terrain grid (Int16, decimetres)
 *
 * Usage: npm run city -- prague [--refresh]
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fromArrayBuffer } from 'geotiff'
import { cities } from '../src/cities/index.ts'
import { cityProjection, mercX, mercY } from '../src/core/geo.ts'
import { FLAG, type CityData, type PackedEdge, type Place, type RoadClass } from '../src/core/format.ts'
import { Graph } from '../src/core/graph.ts'
import { Terrain, type HeightMeta } from '../src/core/terrain.ts'

const args = process.argv.slice(2)
const refresh = args.includes('--refresh')
const id = args.find((a) => !a.startsWith('--')) ?? 'prague'
const city = cities[id]
if (!city) throw new Error(`Unknown city "${id}". Known: ${Object.keys(cities).join(', ')}`)

const raw = `data/raw/${id}`
const out = `public/cities/${id}`
await mkdir(raw, { recursive: true })
await mkdir(out, { recursive: true })

const proj = cityProjection(city.bbox)
const bbox = city.bbox.join(',')
const [south0, west0, north0, east0] = city.bbox
const [mS, mW, mN, mE] = city.margin
const wide = [south0 - mS, west0 - mW, north0 + mN, east0 + mE] as const

async function cached(file: string, load: () => Promise<Buffer>): Promise<Buffer> {
  const path = `${raw}/${file}`
  if (!refresh && existsSync(path)) return readFile(path)
  for (let attempt = 1; ; attempt++) {
    try {
      const data = await load()
      await writeFile(path, data)
      console.log(`downloaded ${file} (${(data.length / 1e6).toFixed(1)} MB)`)
      return data
    } catch (err) {
      if (attempt === 4) throw err
      console.log(`${file}: ${err}. Retrying.`)
      await new Promise((r) => setTimeout(r, 8000 * attempt))
    }
  }
}

async function get(url: string, init?: RequestInit): Promise<Buffer> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

interface OsmElement {
  type: 'node' | 'way' | 'relation'
  id: number
  lat?: number
  lon?: number
  center?: { lat: number; lon: number }
  nodes?: number[]
  tags?: Record<string, string>
}

async function overpass(query: string): Promise<Buffer> {
  const data = await get('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'User-Agent': 'city-graph-builder' },
    body: new URLSearchParams({ data: `[out:json][timeout:100];${query}` }),
  })
  const json = JSON.parse(data.toString()) as { remark?: string; elements: unknown[] }
  if (json.remark || !json.elements.length) throw new Error(`Overpass: ${json.remark ?? 'no elements'}`)
  return data
}
const parse = (b: Buffer) => JSON.parse(b.toString()) as { osm3s: { timestamp_osm_base: string }; elements: OsmElement[] }

const [roadsBuf, placesBuf, demBuf] = await Promise.all([
  cached('roads.json', () => overpass(
    `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"](${wide.join(',')});out body;>;out skel qt;`,
  )),
  cached('places.json', () => overpass(`(
    nwr["tourism"~"^(attraction|museum|gallery|zoo)$"]["wikipedia"]["name"](${bbox});
    nwr["amenity"~"^(theatre|hospital|university|townhall|concert_hall)$"]["wikipedia"]["name"](${bbox});
    nwr["place"="square"]["name"](${bbox});
    nwr["highway"]["name"~"^${city.famous.filter((n) => /náměstí/i.test(n)).join('$|^')}$"](${bbox});
    node["railway"="station"]["name"](${bbox});
    nwr["leisure"~"^(stadium|park)$"]["wikipedia"]["name"](${bbox});
    nwr["shop"="mall"]["wikipedia"]["name"](${bbox});
    nwr["man_made"="tower"]["wikipedia"]["name"](${bbox});
  );out tags center;`)),
  cached('dem.tif', async () => {
    const [s, w, n, e] = wide
    const pad = 900
    const ext = [mercX(w) - pad, mercY(s) - pad, mercX(e) + pad, mercY(n) + pad] as const
    const px = 12.5
    const q = new URLSearchParams({
      bbox: ext.join(','), bboxSR: '3857', imageSR: '3857',
      size: `${Math.round((ext[2] - ext[0]) / px)},${Math.round((ext[3] - ext[1]) / px)}`,
      format: 'tiff', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation', compression: 'None', f: 'json',
    })
    const meta = JSON.parse((await get(`${city.elevation.exportUrl}?${q}`)).toString()) as { href?: string }
    if (!meta.href) throw new Error(`Elevation export failed: ${JSON.stringify(meta).slice(0, 200)}`)
    return get(meta.href)
  }),
])

// ---------- terrain ----------
const tiff = await (await fromArrayBuffer(demBuf.buffer.slice(demBuf.byteOffset, demBuf.byteOffset + demBuf.byteLength) as ArrayBuffer)).getImage()
const [west, , , north] = tiff.getBoundingBox() as [number, number, number, number]
const [rx, ry] = tiff.getResolution() as [number, number]
const gw = tiff.getWidth(), gh = tiff.getHeight()
const demPixels = (await tiff.readRasters())[0] as Float32Array
const [hx, hz] = proj.fromMerc(west + rx / 2, north + ry / 2)
const heights: HeightMeta = { x0: hx, z0: hz, dx: rx * proj.k, dz: -ry * proj.k, w: gw, h: gh }

const valid = (v: number | undefined): v is number => v !== undefined && v > -100 && v < 5000
const grid = new Int16Array(gw * gh)
let holes = 0
for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
  // A light blur takes the edge off walls and kerbs that a car would feel as jolts.
  let sum = 0, weight = 0
  for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
    if (i + a < 0 || i + a >= gw || j + b < 0 || j + b >= gh) continue
    const v = demPixels[(j + b) * gw + i + a]
    if (!valid(v)) continue
    const k = (2 - Math.abs(a)) * (2 - Math.abs(b))
    sum += v * k; weight += k
  }
  if (weight) grid[j * gw + i] = Math.round((sum / weight) * 10)
  else holes++
}
if (holes > gw * gh * 0.02) throw new Error(`Terrain has ${holes} missing cells`)
const terrain = new Terrain(heights, grid)

// ---------- roads ----------
const roads = parse(roadsBuf)
const pos = new Map<number, [number, number]>()
for (const e of roads.elements) if (e.type === 'node') pos.set(e.id, proj.fromLonLat(e.lon!, e.lat!))

const ALLOWED = new Set(['yes', 'destination', 'permissive', 'designated'])
const CLASS: Record<string, RoadClass> = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3 }
const ways = roads.elements.filter((e) => {
  if (e.type !== 'way') return false
  const t = e.tags!
  const access = t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access
  return access === undefined || ALLOWED.has(access)
})

const uses = new Map<number, number>()
for (const w of ways) w.nodes!.forEach((n, i, all) => uses.set(n, (uses.get(n) ?? 0) + (i === 0 || i === all.length - 1 ? 2 : 1)))

interface RawEdge { a: number; b: number; inner: number[]; name: string | null; cls: RoadClass; flags: number; half: number; kmh: number }
// Limits missing on one piece of a street are taken from the rest of that street.
const DEFAULT_KMH = 50
const signed = (t: Record<string, string>) => {
  const v = t.maxspeed ?? t['maxspeed:forward'] ?? t['maxspeed:backward']
  if (v && /^\d+$/.test(v)) return Math.max(20, Number(v))
  return v?.endsWith(':urban') ? DEFAULT_KMH : null
}
const votes = new Map<string, Map<number, number>>()
for (const w of ways) {
  const t = w.tags!, v = signed(t)
  if (!t.name || !v) continue
  const m = votes.get(t.name) ?? new Map<number, number>()
  m.set(v, (m.get(v) ?? 0) + w.nodes!.length)
  votes.set(t.name, m)
}
const usual = (name?: string) => [...(votes.get(name ?? '') ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0]

const rawEdges: RawEdge[] = []
for (const w of ways) {
  const t = w.tags!
  const kind = t.highway!.replace('_link', '')
  const round = t.junction === 'roundabout' || t.junction === 'circular'
  const reversed = t.oneway === '-1'
  const oneway = reversed || t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true'
    || (t.oneway !== 'no' && (round || kind === 'motorway'))
  const cls = CLASS[kind] ?? 4
  const lanes = Number.parseInt(t.lanes ?? '', 10) || (oneway ? (cls <= 1 ? 2 : 1) : 2)
  const half = Math.min(12, Math.max(4.5, (lanes * 3.3) / 2 + 2.2))
  const kmh = signed(t) ?? (kind === 'living_street' ? 20 : usual(t.name) ?? DEFAULT_KMH)
  const bridge = !!t.bridge && t.bridge !== 'no'
  const tunnel = !!t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage'
  const flags = (oneway ? FLAG.oneway : 0) | (tunnel ? FLAG.tunnel : 0) | (bridge ? FLAG.bridge : 0)
  const nodes = reversed ? [...w.nodes!].reverse() : w.nodes!
  let from = 0
  for (let i = 1; i < nodes.length; i++) {
    if (uses.get(nodes[i]!)! < 2) continue
    rawEdges.push({ a: nodes[from]!, b: nodes[i]!, inner: nodes.slice(from + 1, i), name: t.name?.replace(/\u00a0/g, ' ') ?? null, cls, flags, half, kmh })
    from = i
  }
}

// Keep the biggest area where every point can legally reach every other point.
function largestLoop(edges: RawEdge[]): Set<number> {
  const fwd = new Map<number, number[]>(), back = new Map<number, number[]>()
  const add = (m: Map<number, number[]>, k: number, v: number) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
  for (const e of edges) {
    add(fwd, e.a, e.b); add(back, e.b, e.a)
    if (!(e.flags & FLAG.oneway)) { add(fwd, e.b, e.a); add(back, e.a, e.b) }
  }
  const flood = (s: number, m: Map<number, number[]>) => {
    const seen = new Set([s]), stack = [s]
    while (stack.length) for (const v of m.get(stack.pop()!) ?? []) if (!seen.has(v)) { seen.add(v); stack.push(v) }
    return seen
  }
  // The main component holds most of the city, so a few busy seeds are enough to hit it.
  let best = new Set<number>()
  for (const s of [...fwd.keys()].filter((_, i, all) => i % Math.ceil(all.length / 12) === 0)) {
    if (best.has(s)) continue
    const f = flood(s, fwd), both = new Set([...flood(s, back)].filter((v) => f.has(v)))
    if (both.size > best.size) best = both
  }
  return best
}
const core = largestLoop(rawEdges)
const kept = rawEdges.filter((e) => core.has(e.a) && core.has(e.b))

// Big roads lost inside the city mean the margin is too small.
const lost = new Map<string, number>()
{
  const [x0, z0] = proj.fromLonLat(west0, north0), [x1, z1] = proj.fromLonLat(east0, south0)
  const inCity = (n: number) => { const [x, z] = pos.get(n)!; return x > x0 && x < x1 && z > z0 && z < z1 }
  for (const e of rawEdges) {
    if (e.cls > 2 || (core.has(e.a) && core.has(e.b)) || !inCity(e.a) || !inCity(e.b)) continue
    const line = [e.a, ...e.inner, e.b].map((n) => pos.get(n)!)
    const len = line.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0)
    lost.set(e.name ?? 'unnamed', (lost.get(e.name ?? 'unnamed') ?? 0) + len)
  }
}

const index = new Map<number, number>()
const nodes: number[] = []
const dm = (v: number) => Math.round(v * 10)
const nodeOf = (osm: number) => {
  let i = index.get(osm)
  if (i === undefined) {
    i = index.size
    index.set(osm, i)
    const p = pos.get(osm)!
    nodes.push(dm(p[0]), dm(p[1]))
  }
  return i
}
const names: string[] = []
const nameIndex = new Map<string, number>()
const edges: PackedEdge[] = kept.map((e) => {
  let name = -1
  if (e.name) {
    name = nameIndex.get(e.name) ?? names.push(e.name) - 1
    nameIndex.set(e.name, name)
  }
  return [nodeOf(e.a), nodeOf(e.b), name, e.cls, e.flags, dm(e.half), e.kmh, ...e.inner.flatMap((n) => pos.get(n)!.map(dm))]
})

// ---------- road heights ----------
// Nodes on the ground take the terrain height. Nodes in the middle of a bridge
// or tunnel are relaxed until each structure runs smoothly between its ends.
const count = nodes.length / 2
const nodeHeights = Array.from({ length: count }, (_, i) => terrain.at(nodes[i * 2]! / 10, nodes[i * 2 + 1]! / 10))
const grounded = new Uint8Array(count)
const spans: [number, number, number][] = []
{
  const g = new Graph({ names, nodes, nodeHeights: nodeHeights.map(dm), edges }, terrain)
  for (const e of g.edges) {
    if (e.bridge || e.tunnel) spans.push([e.a, e.b, 1 / Math.max(1, e.len)])
    else grounded[e.a] = grounded[e.b] = 1
  }
}
for (let pass = 0; pass < 3000; pass++) {
  const sum = new Map<number, [number, number]>()
  for (const [a, b, k] of spans) for (const [n, m] of [[a, b], [b, a]] as const) {
    if (grounded[n]) continue
    const s = sum.get(n) ?? [0, 0]
    s[0] += nodeHeights[m]! * k; s[1] += k
    sum.set(n, s)
  }
  let moved = 0
  for (const [n, [s, k]] of sum) { moved = Math.max(moved, Math.abs(nodeHeights[n]! - s / k)); nodeHeights[n] = s / k }
  if (moved < 0.01) break
}

// ---------- places ----------
const graph = new Graph({ names, nodes, nodeHeights: nodeHeights.map(dm), edges }, terrain)
const places = new Map<string, Place>()
const famous = new Set(city.famous.map((n) => n.toLowerCase()))
let tooFar = 0
const seenFamous = new Set<string>()
for (const e of parse(placesBuf).elements) {
  const t = e.tags!, c = e.center ?? (e as { lat: number; lon: number })
  const name = t.name!.replace(/\u00a0/g, ' ')
  const [x, z] = proj.fromLonLat(c.lon, c.lat)
  const station = t.railway === 'station' && t.station !== 'funicular'
  const isFamous = famous.has(name.toLowerCase())
  if (isFamous) seenFamous.add(name.toLowerCase())
  if (t.highway && !t.railway && !isFamous) continue
  let spot: { edge: number; along: number; d: number } | null = null
  for (const edge of graph.near(x, z, 250)) {
    if (edge.tunnel || edge.bridge || edge.cls === 0) continue
    const p = graph.project(edge, x, z)
    if (!spot || p.d < spot.d) spot = { edge: edge.id, along: Math.round(p.along), d: p.d }
  }
  if (!spot || spot.d > 250) { tooFar++; continue }
  const kind = station ? 'station' : t.place ?? t.tourism ?? t.amenity ?? t.leisure ?? t.shop ?? t.man_made ?? 'square'
  const level = station || isFamous ? 'easy' : 'medium'
  const old = places.get(name)
  if (old && (old.level === 'easy' || level === 'medium')) continue
  places.set(name, { id: `${e.type[0]}${e.id}`, name, kind, level, edge: spot.edge, along: spot.along })
}

const data: CityData = {
  builtFrom: roads.osm3s.timestamp_osm_base, heights, names, nodes, nodeHeights: nodeHeights.map(dm), edges, places: [...places.values()],
}
await writeFile(`${out}/city.json`, JSON.stringify(data))
await writeFile(`${out}/heights.bin`, new Uint8Array(grid.buffer))

const km = graph.edges.reduce((s, e) => s + e.len, 0) / 1000
console.log(`${city.name}: ${edges.length} road pieces, ${km.toFixed(0)} km, ${names.length} street names`)
console.log(`dropped ${rawEdges.length - kept.length} pieces that are cut off or one-way traps`)
console.log(`big roads lost inside the city: ${[...lost].map(([n, m]) => `${n} ${m.toFixed()} m`).join(', ') || 'none'}`)
console.log(`${data.places.filter((p) => p.level === 'easy').length} easy and ${data.places.filter((p) => p.level === 'medium').length} medium places, ${tooFar} too far from a road`)
console.log(`famous names not found: ${city.famous.filter((n) => !seenFamous.has(n.toLowerCase())).join(', ') || 'none'}`)
let hMin = Infinity, hMax = -Infinity
for (const v of grid) { if (v < hMin) hMin = v; if (v > hMax) hMax = v }
console.log(`terrain ${gw}x${gh}, ${hMin / 10} to ${hMax / 10} m`)
