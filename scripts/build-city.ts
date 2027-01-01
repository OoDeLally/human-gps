/**
 * Turns public data into the static files one city needs:
 *   public/cities/<id>/city.json    road graph and places (OpenStreetMap, ODbL)
 *   public/cities/<id>/kerbs.bin    distance to the kerbs along every road (Uint8, decimetres)
 *   public/cities/<id>/roads.bin    shape of every road (see scripts/roads/build.ts)
 *   public/cities/<id>/heights.bin  terrain grid, sharper on roads and around tunnel mouths (see src/core/packed-heights.ts)
 *
 * Usage: npm run city -- prague [--refresh]
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fromArrayBuffer } from 'geotiff'
import { cities } from '../src/cities/index.ts'
import { cityProjection, mercX, mercY } from '../src/core/geo.ts'
import { FLAG, type CityData, type Footbridge, type PackedEdge, type Place, type RoadClass } from '../src/core/format.ts'
import { beside, curveThrough, FOOT_HALF } from '../src/core/footbridges.ts'
import { Graph, halfWidth } from '../src/core/graph.ts'
import { packHeights } from '../src/core/packed-heights.ts'
import { measureKerbs, stopAtCliffs, stopAtWalls, type Shape } from './measure-kerbs.ts'
import { districtOf, parseBarriers, parseSurfaces, parseTrams, surveyFiles, type Surface } from './survey.ts'
import { dropCliffs, hasStep, heightAt, isSmooth, raisedParts, raisedRoads, type Raised } from './raised-roads.ts'
import { openTracks, type Track } from './tram-tracks.ts'
import { closeUnderpasses } from './underpasses.ts'
import { parkedOf, parkingOf, roadSides, type Parked, type Parking } from './road-sides.ts'
import { SPLIT, Terrain, type HeightMeta } from '../src/core/terrain.ts'
import { approachNodes, cellsAround, cellsOnRoads, sharpenMouths, tunnelMouths } from './tunnel-mouths.ts'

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
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(300_000) })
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
/** Elevation as a TIFF. The extent is in Web Mercator: west, south, east, north. */
async function dem(ext: readonly number[], width: number, height: number, url = city!.elevation.exportUrl): Promise<Buffer> {
  const q = new URLSearchParams({
    bbox: ext.join(','), bboxSR: '3857', imageSR: '3857', size: `${width},${height}`,
    format: 'tiff', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation', compression: 'None', f: 'json',
  })
  const meta = JSON.parse((await get(`${url}?${q}`)).toString()) as { href?: string }
  if (!meta.href) throw new Error(`Elevation export failed: ${JSON.stringify(meta).slice(0, 200)}`)
  return get(meta.href)
}
const readTiff = async (b: Buffer) => (await fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)).getImage()
const parse = (b: Buffer) => JSON.parse(b.toString()) as { osm3s: { timestamp_osm_base: string }; elements: OsmElement[] }

const [roadsBuf, placesBuf, demBuf, pavementsBuf, tramsBuf] = await Promise.all([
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
  cached('dem.tif', () => {
    const [s, w, n, e] = wide
    const pad = 900
    const ext = [mercX(w) - pad, mercY(s) - pad, mercX(e) + pad, mercY(n) + pad] as const
    const px = 12.5
    return dem(ext, Math.round((ext[2] - ext[0]) / px), Math.round((ext[3] - ext[1]) / px))
  }),
  cached('pavements.json', () => overpass(
    `(way["footway"~"^(sidewalk|crossing)$"](${wide.join(',')});node["barrier"="kerb"](${wide.join(',')}););out tags geom qt;`,
  )),
  cached('trams.json', () => overpass(`way["railway"="tram"](${bbox});out geom;`)),
  // Only for the debug view so far
  cached('parking.json', () => overpass(`way["amenity"="parking"](${wide.join(',')});out tags geom qt;`)),
])

// ---------- terrain ----------
const tiff = await readTiff(demBuf)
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
const coarse = new Terrain(heights, grid)

// ---------- roads ----------
const roads = parse(roadsBuf)
const pos = new Map<number, [number, number]>()
for (const e of roads.elements) if (e.type === 'node') pos.set(e.id, proj.fromLonLat(e.lon!, e.lat!))

const ALLOWED = new Set(['yes', 'destination', 'permissive', 'designated'])
const forCars = (t: Record<string, string>) => {
  const access = t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access
  return access === undefined || ALLOWED.has(access)
}
/** The rails of a tram lie in the lanes of this street. */
const hasRails = (t: Record<string, string>) => t.railway === 'tram' || Object.entries(t).some(([k, v]) => k.startsWith('embedded_rails') && /tram|yes/.test(v))
const CLASS: Record<string, RoadClass> = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3 }
const ways = roads.elements.filter((e) => {
  if (e.type !== 'way') return false
  const t = e.tags!
  return forCars(t)
})

const uses = new Map<number, number>()
for (const w of ways) w.nodes!.forEach((n, i, all) => uses.set(n, (uses.get(n) ?? 0) + (i === 0 || i === all.length - 1 ? 2 : 1)))

interface RawEdge { a: number; b: number; inner: number[]; name: string | null; cls: RoadClass; flags: number; half: number; width: number; kmh: number; parking: Parking; parked: [Parked | null, Parked | null]; rails: boolean }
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
  const half = halfWidth(lanes)
  // In metres. 0 if the map doesn't say, or says something that can't be a road.
  const told = Number.parseFloat((t.width ?? '').replace(',', '.')), width = told >= 2 && told <= 30 && !/'|ft/.test(t.width!) ? told : 0
  const kmh = signed(t) ?? (kind === 'living_street' ? 20 : usual(t.name) ?? DEFAULT_KMH)
  const bridge = !!t.bridge && t.bridge !== 'no'
  const tunnel = !!t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage'
  const flags = (oneway ? FLAG.oneway : 0) | (tunnel ? FLAG.tunnel : 0) | (bridge ? FLAG.bridge : 0)
  const [left, right] = parkingOf(t), parking: Parking = reversed ? [right, left] : [left, right]
  const beside = parkedOf(t), parked = reversed ? [beside[1], beside[0]] as typeof beside : beside
  const nodes = reversed ? [...w.nodes!].reverse() : w.nodes!
  let from = 0
  for (let i = 1; i < nodes.length; i++) {
    if (uses.get(nodes[i]!)! < 2) continue
    rawEdges.push({ a: nodes[from]!, b: nodes[i]!, inner: nodes.slice(from + 1, i), name: t.name?.replace(/\u00a0/g, ' ') ?? null, cls, flags, half, width, kmh, parking, parked, rails: hasRails(t) })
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
const connected = rawEdges.filter((e) => core.has(e.a) && core.has(e.b))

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

// ---------- raised roads ----------
// Height of the real surface, bridges included. Streets on a deck that the map
// does not know become raised roads, and every bridge gets its real heights.
const kept: RawEdge[] = []
/** Where a piece of road lies on the one it was cut from */
const cutFrom = new Map<RawEdge, { raised: Raised; len: number; from: number; to: number }>()
if (!city.elevation.surfaceUrl) kept.push(...connected)
else {
  const ids = [...new Set(connected.flatMap((e) => [e.a, e.b]))], at = new Map(ids.map((n, i) => [n, i]))
  const xy = (n: number) => pos.get(n)!.map((v) => Math.round(v * 10))
  const g = new Graph({ names: [], nodes: ids.flatMap(xy), nodeHeights: ids.map(() => 0),
    edges: connected.map((e) => [at.get(e.a)!, at.get(e.b)!, -1, e.cls, e.flags, 29, 50, ...e.inner.flatMap(xy)]) }, coarse)
  // Big roads, bridges, and whatever starts there
  const big = g.edges.filter((e) => !e.tunnel && (e.cls <= 2 || e.bridge)), ends = new Set(big.flatMap((e) => [e.a, e.b]))
  const PX = 512, RES = 3, SIZE = PX * RES
  const merc = (x: number, z: number) => { const [lon, lat] = proj.toLonLat(x, z); return [mercX(lon), mercY(lat)] as const }
  const keys = new Set(big.flatMap((e) => Array.from({ length: Math.ceil(e.len / 20) + 1 }, (_, i) => { const p = g.pointAt(e, i * 20), [x, y] = merc(p.x, p.z); return `${Math.floor(x / SIZE)}_${Math.floor(y / SIZE)}` })))
  const tiles = new Map<string, Float32Array>(), left = [...keys]
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let key = left.pop(); key; key = left.pop()) {
      const [i, j] = key.split('_').map(Number) as [number, number]
      const image = await readTiff(await cached(`surface-${key}.tif`, () => dem([i * SIZE, j * SIZE, (i + 1) * SIZE, (j + 1) * SIZE], PX, PX, city.elevation.surfaceUrl)))
      tiles.set(key, (await image.readRasters())[0] as Float32Array)
    }
  }))
  const surface = (x: number, z: number) => {
    const [mx, my] = merc(x, z), i = Math.floor(mx / SIZE), j = Math.floor(my / SIZE)
    const v = tiles.get(`${i}_${j}`)?.[Math.floor(((j + 1) * SIZE - my) / RES) * PX + Math.floor((mx - i * SIZE) / RES)]
    return valid(v) ? v : null
  }
  const found = raisedRoads(g, g.edges.filter((e) => !e.tunnel && (e.cls <= 2 || e.bridge || ends.has(e.a) || ends.has(e.b))), surface, (x, z) => coarse.at(x, z))
  const partsOf = new Map<number, [number, number][]>()
  for (const e of g.edges) {
    // The build has its own way to get streets into a tunnel.
    const raised = found.get(e), mouth = [e.a, e.b].some((n) => g.byNode[n]!.some((id) => g.edges[id]!.tunnel))
    if (raised && !e.bridge && !mouth) partsOf.set(e.id, raisedParts(e.len, raised).filter(([a, b]) => !hasStep(e.len, raised, a, b) && isSmooth(g, e, surface, a, b)))
  }
  dropCliffs(g, found, partsOf, (x, z) => coarse.at(x, z))
  let next = -1, total = 0
  for (const e of g.edges) {
    const raw = connected[e.id]!, raised = found.get(e)
    const parts = partsOf.get(e.id) ?? []
    if (raised && e.bridge && !hasStep(e.len, raised) && isSmooth(g, e, surface)) cutFrom.set(raw, { raised, len: e.len, from: 0, to: e.len })
    if (!parts.length) { kept.push(raw); continue }
    const cuts = [...new Set([0, ...parts.flat(), e.len])].sort((a, b) => a - b)
    let a = raw.a
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1]!, to = cuts[i]!, up = parts.some(([s, t]) => s <= from && t >= to), p = g.pointAt(e, to)
      const b = to === e.len ? raw.b : next--
      if (b < 0) pos.set(b, [p.x, p.z])
      const piece = { ...raw, a, b, inner: raw.inner.filter((_, k) => e.cum[k + 1]! > from + 0.1 && e.cum[k + 1]! < to - 0.1), flags: raw.flags | (up ? FLAG.bridge | FLAG.raised : 0) }
      kept.push(piece)
      if (up) { cutFrom.set(piece, { raised: raised!, len: e.len, from, to }); total += to - from }
      a = b
    }
  }
  console.log(`${(total / 1000).toFixed(1)} km of raised roads that are no bridge on the map`)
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

// ---------- both sides of the road ----------
const walks: [number, number][][] = [], kerbs: [number, number][] = []
for (const e of (parse(pavementsBuf).elements as (OsmElement & { geometry?: { lat: number; lon: number }[] })[])) {
  if (e.type === 'node') kerbs.push(proj.fromLonLat(e.lon!, e.lat!))
  else if (e.tags!.footway === 'sidewalk') walks.push(e.geometry!.map((p) => proj.fromLonLat(p.lon, p.lat)))
}
const noHeights = new Array<number>(nodes.length / 2).fill(0)
const sides = roadSides(new Graph({ names, nodes, nodeHeights: noHeights, edges }, coarse), { walks, kerbs }, kept.map((e) => e.parking))

// ---------- real kerbs ----------
const shapes: Shape[] = []
if (city.survey) {
  const { region } = city.survey
  const json = async <T>(file: string, load: () => Promise<T>) => JSON.parse((await cached(file, async () => Buffer.from(JSON.stringify(await load())))).toString()) as T
  const left = [
    ...(await json('survey.json', () => surveyFiles(region, 'OPL'))).map((url) => ({ url, file: 'survey', parse: parseSurfaces })),
    ...(await json('survey.json', () => surveyFiles(region, 'OPL'))).map((url) => ({ url, file: 'trams', parse: parseTrams })),
    ...(await json('barriers.json', () => surveyFiles(region, 'KR'))).map((url) => ({ url, file: 'barriers', parse: parseBarriers })),
  ]
  await Promise.all([0, 1, 2].map(async () => {
    for (let next = left.pop(); next; next = left.pop()) {
      const { url, file, parse } = next
      const found: Surface[] = await json(`${file}-${districtOf(url)}.json`, async () => parse(await get(url)))
      for (const { kind, level, rings } of found) shapes.push({ kind, level, rings: rings.map((ring) => {
        const line = new Float64Array(ring.length)
        for (let i = 0; i < ring.length; i += 2) line.set(proj.fromLonLat(ring[i]!, ring[i + 1]!), i)
        return line
      }) })
    }
  }))
}
const tracks: Track[] = (parse(tramsBuf).elements as (OsmElement & { geometry?: { lat: number; lon: number }[] })[]).flatMap((w) => {
  const t = w.tags!, only = t.highway === 'busway' || (!!t.highway && !forCars(t)), line = w.geometry!.map((p) => proj.fromLonLat(p.lon, p.lat))
  return line.slice(1).map(([bx, bz], i) => ({ ax: line[i]![0], az: line[i]![1], bx, bz, only }))
})
const plain = new Graph({ names, nodes, nodeHeights: noHeights, edges, sides }, coarse)
const rails = kept.map((e) => e.rails)
const kerbLines = measureKerbs(plain, openTracks(plain, closeUnderpasses(plain, shapes), rails, tracks))
/** With underpasses drawn right through, to shape the ground. On top of them it is flat past the kerbs too, up to the portal. */
const flatTo = measureKerbs(plain, openTracks(plain, shapes, rails, tracks))

// ---------- tunnel mouths ----------
// The grid smears the wall above a tunnel over the road in front of it, so the
// road seems to climb before it goes in. Load that ground again, much sharper.
const flat = new Graph({ names, nodes, nodeHeights: noHeights, edges, sides }, coarse, flatTo.data)
const mouths = tunnelMouths(flat), low = approachNodes(flat, mouths)
/** Height of a node on the ground. A street above a road that was cut in is on the ground from before. */
const nodeLevel = (ground: Terrain, i: number) => {
  const x = nodes[i * 2]! / 10, z = nodes[i * 2 + 1]! / 10, h = ground.at(x, z)
  return low.has(i) ? h : Math.max(h, ground.bank(x, z) ?? h)
}
const BLOCK = 32
const BLOCK_PX = BLOCK * SPLIT
const blocks = new Map<string, Float32Array>()
{
  const keys = [...new Set([...cellsAround(mouths, heights), ...cellsOnRoads(flat, mouths)].flatMap(([i, j]) =>
    // The far corners of a cell can belong to the next block.
    [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].map(([a, b]) => `${Math.floor(a! / BLOCK)}-${Math.floor(b! / BLOCK)}`)))]
  const load = async (key: string) => {
    const [bi, bj] = key.split('-').map(Number) as [number, number]
    const px = rx / SPLIT, py = -ry / SPLIT
    // Pixel centres sit exactly on the corners of the fine grid.
    const w = west + rx / 2 + bi * BLOCK_PX * px - px / 2, n = north + ry / 2 - bj * BLOCK_PX * py + py / 2
    const image = await readTiff(await cached(`mouth-${key}.tif`, () => dem([w, n - BLOCK_PX * py, w + BLOCK_PX * px, n], BLOCK_PX, BLOCK_PX)))
    if (image.getWidth() !== BLOCK_PX || image.getHeight() !== BLOCK_PX) throw new Error(`mouth-${key}.tif has the wrong size`)
    blocks.set(key, (await image.readRasters())[0] as Float32Array)
  }
  // A few at a time, to be nice to the server
  await Promise.all([0, 1, 2, 3].map(async () => { for (let k = keys.pop(); k; k = keys.pop()) await load(k) }))
}
/** Measured heights along bridges, about every 4 m, and at their ends */
const deckLines = new Map<number, number[]>(), deckEnds = new Map<number, number>()
kept.forEach((raw, id) => {
  const cut = cutFrom.get(raw)
  if (!cut) return
  const n = Math.max(1, Math.ceil((cut.to - cut.from) / 4))
  const line = Array.from({ length: n + 1 }, (_, i) => heightAt(cut.len, cut.raised, cut.from + ((cut.to - cut.from) * i) / n))
  if (line.some((h) => h === null)) return
  const known = line as number[]
  // The measurement is noisy by about 0.1 m.
  deckLines.set(id, known.map((h, i) => (i && i < n ? (known[i - 1]! + 2 * h + known[i + 1]!) / 4 : h)))
  deckEnds.set(edges[id]![0]!, known[0]!)
  deckEnds.set(edges[id]![1]!, known[n]!)
})
const terrain = sharpenMouths(flat, grid, mouths, (gi, gj) => {
  const block = blocks.get(`${Math.floor(gi / BLOCK_PX)}-${Math.floor(gj / BLOCK_PX)}`)
  const v = block?.[(gj % BLOCK_PX) * BLOCK_PX + (gi % BLOCK_PX)]
  return valid(v) ? v : null
}, deckEnds, (ground, flat) => {
  // Before the lanes are made flat, or the ground would be filled up to a kerb that is past a drop.
  const at = Array.from({ length: nodes.length / 2 }, (_, i) => dm(nodeLevel(ground, i)))
  const graphWith = (kerbs: typeof kerbLines) => new Graph({ names, nodes, nodeHeights: at, edges, sides }, ground, kerbs.data)
  const stop = flat ? stopAtWalls : stopAtCliffs
  console.log(`${stop(graphWith(kerbLines), kerbLines)} kerbs moved back from a ${flat ? 'wall' : 'drop'}`)
  const wide = graphWith(flatTo)
  stop(wide, flatTo)
  return wide
})

// ---------- road heights ----------
// Nodes on the ground take the terrain height. Nodes in the middle of a bridge
// or tunnel are relaxed until each structure runs smoothly between its ends.
const count = nodes.length / 2
const nodeHeights = Array.from({ length: count }, (_, i) => nodeLevel(terrain, i))
const grounded = new Uint8Array(count)
const spans: [number, number, number][] = []
{
  const g = new Graph({ names, nodes, nodeHeights: nodeHeights.map(dm), edges, sides }, terrain, kerbLines.data)
  for (const e of g.edges) {
    if (e.bridge || e.tunnel) spans.push([e.a, e.b, 1 / Math.max(1, e.len)])
    else grounded[e.a] = grounded[e.b] = 1
  }
}
// Where a deck meets the ground, the ground counts. If that makes it too steep, the
// measurement is wrong, and the bridge runs straight between its ends.
const decks: Record<string, number[]> = {}
deckEnds.clear()
for (const [id, line] of deckLines) {
  const ends = edges[id]!.slice(0, 2), n = line.length - 1, len = plain.edges[id]!.len, over = Math.min(16, len)
  const off = ends.map((node, i) => (grounded[node] ? nodeHeights[node]! - line[i * n]! : 0))
  const fitted = line.map((h, i) => h + off[0]! * Math.max(0, 1 - (len * i) / n / over) + off[1]! * Math.max(0, 1 - (len * (n - i)) / n / over))
  if (fitted.some((h, i) => i && Math.abs(h - fitted[i - 1]!) > (len / n) * 0.2)) continue
  decks[id] = fitted.map(dm)
  ends.forEach((node, i) => { if (!grounded[node]) deckEnds.set(node, line[i * n]!) })
}
console.log(`${Object.keys(decks).length} bridges and raised roads with measured heights, ${deckLines.size - Object.keys(decks).length} too steep`)
for (const [n, h] of deckEnds) if (!grounded[n]) { nodeHeights[n] = h; grounded[n] = 1 }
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

// Smooth walls take a bit of the ground next to wide streets.
console.log(`${stopAtWalls(new Graph({ names, nodes, nodeHeights: nodeHeights.map(dm), edges, sides }, terrain, kerbLines.data), kerbLines)} more after smoothing the walls`)

// ---------- places ----------
const graph = new Graph({ names, nodes, nodeHeights: nodeHeights.map(dm), edges, sides, decks }, terrain, kerbLines.data)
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

// ---------- footbridges ----------
// The ground model has no bridges, but it knows both ends. The deck runs straight between them.
const footbridges: Footbridge[] = []
if (city.footbridges.length) {
  const ids = city.footbridges.map((f) => f.way)
  const found = JSON.parse((await cached(`footbridges-${ids.join('-').slice(0, 80)}.json`, () => overpass(`way(id:${ids.join(',')});out geom;`))).toString()) as
    { elements: { id: number; geometry: { lat: number; lon: number }[] }[] }
  for (const f of city.footbridges) {
    const way = found.elements.find((e) => e.id === f.way)
    if (!way) throw new Error(`Footbridge ${f.way} is not on the map any more`)
    const line = way.geometry.map((p) => proj.fromLonLat(p.lon, p.lat))
    const len = line.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0)
    const side = (o: number): [number, number][] => { let s = 0; return line.map((p, i) => [s += i ? Math.hypot(p[0] - line[i - 1]![0], p[1] - line[i - 1]![1]) : 0, o]) }
    const n = Math.ceil(len / 1.5)
    const [left, right] = [f.left ?? side(-FOOT_HALF), f.right ?? side(FOOT_HALF)].map((s) => curveThrough(beside(line, s), n).flatMap((p) => p.map(dm)))

    const lons = way.geometry.map((p) => mercX(p.lon)), lats = way.geometry.map((p) => mercY(p.lat)), pad = 20
    const ext = [Math.min(...lons) - pad, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad] as const
    const image = await readTiff(await cached(`footbridge-${f.way}.tif`, () => dem(ext, Math.round(ext[2] - ext[0]), Math.round(ext[3] - ext[1]))))
    const pixels = (await image.readRasters())[0] as Float32Array, [w0, , , n0] = image.getBoundingBox() as [number, number, number, number]
    const [sx, sy] = image.getResolution() as [number, number]
    const ground = (s: number) => {
      const [x, z] = beside(line, [[s, 0]])[0]!, [ox, oz] = proj.fromMerc(w0, n0)
      const i = Math.floor((x - ox) / (sx * proj.k)), j = Math.floor((z - oz) / (-sy * proj.k)), v = pixels[j * image.getWidth() + i]
      if (!valid(v)) throw new Error(`Footbridge ${f.way} has no ground at its ends`)
      return v
    }
    // Just past the ends, because the map can put them on the slope.
    const top = (from: number) => Math.max(...[1, 2, 3, 4].map((d) => ground(from ? len + d : -d)))
    footbridges.push({ left: left!, right: right!, ends: [dm(top(0)), dm(top(1))] })
  }
}

const data: CityData = {
  builtFrom: roads.osm3s.timestamp_osm_base, heights: terrain.meta, names, nodes, nodeHeights: nodeHeights.map(dm), edges, sides, decks, places: [...places.values()], footbridges,
}
await writeFile(`${out}/city.json`, JSON.stringify(data))
await writeFile(`${out}/heights.bin`, await packHeights(terrain.data, terrain.meta))
await writeFile(`${out}/kerbs.bin`, kerbLines.data)
// The shapes of the roads are made from the finished city, see scripts/roads.
await writeFile(`${raw}/for-roads.json`, JSON.stringify({ rails, tracks, parked: kept.map((e) => e.parked), widths: kept.map((e) => e.width) }))
await import('./roads/build.ts')

const km = graph.edges.reduce((s, e) => s + e.len, 0) / 1000
console.log(`${city.name}: ${edges.length} road pieces, ${km.toFixed(0)} km, ${names.length} street names`)
console.log(`dropped ${rawEdges.length - connected.length} pieces that are cut off or one-way traps`)
console.log(`big roads lost inside the city: ${[...lost].map(([n, m]) => `${n} ${m.toFixed()} m`).join(', ') || 'none'}`)
console.log(`${data.places.filter((p) => p.level === 'easy').length} easy and ${data.places.filter((p) => p.level === 'medium').length} medium places, ${tooFar} too far from a road`)
console.log(`famous names not found: ${city.famous.filter((n) => !seenFamous.has(n.toLowerCase())).join(', ') || 'none'}`)
let hMin = Infinity, hMax = -Infinity
for (const v of grid) { if (v < hMin) hMin = v; if (v > hMax) hMax = v }
console.log(`${mouths.length} tunnel mouths, ${terrain.meta.sharp} sharp cells, ${terrain.meta.banks ?? 0} with a bank above the road`)
console.log(`${footbridges.length} footbridges, decks at ${footbridges.map((f) => f.ends.map((h) => h / 10).join(' to ')).join(', ')} m`)
console.log(`terrain ${gw}x${gh}, ${hMin / 10} to ${hMax / 10} m`)
