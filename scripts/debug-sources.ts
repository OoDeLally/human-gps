import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { fromArrayBuffer } from 'geotiff'
import { cities } from '../src/cities/index.ts'
import { cityProjection, type Projection } from '../src/core/geo.ts'
import type { SourceId, SourceLine, Sources } from '../src/debug/source-list.ts'
import type { Surface } from './survey.ts'

/**
 * The downloads in data/raw as they came in, before the build changes anything.
 * For the debug menu, served by the dev server (see vite.config.ts).
 */
interface Line extends SourceLine { box: [number, number, number, number] }
interface Raster { id: SourceId; box: [number, number, number, number]; file: string }
interface Loaded { lines: Line[]; rasters: Raster[]; proj: Projection }
interface Pixels { data: Float32Array; w: number; h: number; west: number; north: number; rx: number; ry: number }
interface OsmWay { type: string; id: number; lat?: number; lon?: number; nodes?: number[]; geometry?: { lat: number; lon: number }[]; tags?: Record<string, string> }

/** The tags only tell the side of the street, so the line is drawn this far from the road line, in metres */
const TAG_ASIDE = 2.5

/** A line beside another one. Negative is left of its direction. */
function aside(line: [number, number][], by: number): number[] {
  return line.flatMap(([x, z], i) => {
    const [ax, az] = line[Math.max(0, i - 1)]!, [bx, bz] = line[Math.min(line.length - 1, i + 1)]!, l = Math.hypot(bx - ax, bz - az) || 1
    return [x - ((bz - az) / l) * by, z + ((bx - ax) / l) * by]
  })
}

const loaded = new Map<string, Promise<Loaded>>()
const rasters = new Map<string, Promise<Pixels>>()

const SURVEY: Record<Surface['kind'], SourceId> = { road: 'surveyRoad', parking: 'surveyParking', island: 'surveyIsland', barrier: 'surveyBarrier', tram: 'surveyTram' }

async function open(file: string) {
  const b = await readFile(file), image = await (await fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)).getImage()
  const [west, , , north] = image.getBoundingBox() as [number, number, number, number], [rx, ry] = image.getResolution() as [number, number]
  return { image, w: image.getWidth(), h: image.getHeight(), west, north, rx, ry }
}

async function pixels(file: string): Promise<Pixels> {
  const { image, ...rest } = await open(file)
  return { ...rest, data: (await image.readRasters())[0] as Float32Array }
}

async function load(id: string): Promise<Loaded> {
  const city = cities[id]!, dir = `data/raw/${id}`, proj = cityProjection(city.bbox), lines: Line[] = [], found: Raster[] = []
  const files = await readdir(dir)
  const json = async <T>(f: string) => JSON.parse(await readFile(`${dir}/${f}`, 'utf8')) as T
  const add = (source: SourceId, points: number[]) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (let i = 0; i < points.length; i += 2) {
      x0 = Math.min(x0, points[i]!); x1 = Math.max(x1, points[i]!)
      z0 = Math.min(z0, points[i + 1]!); z1 = Math.max(z1, points[i + 1]!)
    }
    lines.push({ source, points, box: [x0, z0, x1, z1] })
  }
  const shape = (w: OsmWay) => w.geometry!.flatMap((p) => proj.fromLonLat(p.lon, p.lat))
  await Promise.all(files.map(async (f) => {
    if (f === 'roads.json') {
      const { elements } = await json<{ elements: OsmWay[] }>(f), at = new Map(elements.filter((e) => e.type === 'node').map((n) => [n.id, proj.fromLonLat(n.lon!, n.lat!)]))
      for (const w of elements) if (w.type === 'way') {
        const line = w.nodes!.map((n) => at.get(n)!)
        add('osmRoad', line.flat())
        for (const [side, by] of [['left', -TAG_ASIDE], ['right', TAG_ASIDE]] as const) {
          const kind = w.tags![`parking:${side}`] ?? w.tags!['parking:both']
          // Separate ones are areas of their own.
          if (kind && !['no', 'none', 'separate'].includes(kind)) add('osmParkingTag', aside(line, by))
        }
      }
    } else if (f === 'parking.json') {
      for (const w of (await json<{ elements: OsmWay[] }>(f)).elements) add('osmParking', shape(w))
    } else if (f === 'trams.json') {
      for (const w of (await json<{ elements: OsmWay[] }>(f)).elements) add('osmTram', shape(w))
    } else if (f === 'pavements.json') {
      for (const w of (await json<{ elements: OsmWay[] }>(f)).elements)
        add('osmPavement', w.type === 'node' ? proj.fromLonLat(w.lon!, w.lat!) : shape(w))
    } else if (/^(survey|barriers|trams)-\d+\.json$/.test(f)) {
      for (const s of await json<Surface[]>(f)) for (const ring of s.rings) {
        const points: number[] = []
        for (let i = 0; i < ring.length; i += 2) points.push(...proj.fromLonLat(ring[i]!, ring[i + 1]!))
        add(SURVEY[s.kind], points)
      }
    } else if (/^(dem|(mouth|surface)-.*)\.tif$/.test(f)) {
      // Only the position. The pixels are read once somebody gets there.
      const p = await open(`${dir}/${f}`), [x0, z0] = proj.fromMerc(p.west, p.north), [x1, z1] = proj.fromMerc(p.west + p.w * p.rx, p.north + p.h * p.ry)
      found.push({ id: f === 'dem.tif' ? 'ground' : f.startsWith('mouth') ? 'groundFine' : 'surface', box: [x0, z0, x1, z1], file: `${dir}/${f}` })
    }
  }))
  return { lines, rasters: found, proj }
}

const dm = (v: number) => Math.round(v * 10) / 10

/** Everything within `r` metres of a spot. Null when this city was never built here. */
export async function sourcesAround(id: string, x: number, z: number, r: number): Promise<Sources | null> {
  if (!Object.hasOwn(cities, id) || !existsSync(`data/raw/${id}/roads.json`)) return null
  let all = loaded.get(id)
  if (!all) {
    all = load(id)
    loaded.set(id, all)
    all.catch(() => loaded.delete(id))
  }
  const { lines, rasters: files, proj } = await all
  const hit = (b: readonly number[]) => b[0]! <= x + r && b[2]! >= x - r && b[1]! <= z + r && b[3]! >= z - r
  const points: Sources['points'] = {}
  await Promise.all(files.filter((f) => hit(f.box)).map(async ({ id: source, file }) => {
    let image = rasters.get(file)
    if (!image) rasters.set(file, image = pixels(file))
    const { data, w, h, west, north, rx, ry } = await image, out = points[source] ??= []
    const [ox, oz] = proj.fromMerc(west + rx / 2, north + ry / 2), dx = rx * proj.k, dz = -ry * proj.k
    for (let j = Math.max(0, Math.ceil((z - r - oz) / dz)); j < h && oz + j * dz <= z + r; j++)
      for (let i = Math.max(0, Math.ceil((x - r - ox) / dx)); i < w && ox + i * dx <= x + r; i++) {
        const v = data[j * w + i]!
        if (v > -100 && v < 5000) out.push(dm(ox + i * dx), dm(oz + j * dz), dm(v))
      }
  }))
  return { lines: lines.filter((l) => hit(l.box)).map(({ source, points: p }) => ({ source, points: p.map((v) => Math.round(v * 100) / 100) })), points }
}
