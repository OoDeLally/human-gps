import { inflateRawSync } from 'node:zlib'
import proj4 from 'proj4'

/**
 * The public part of the Digital Technical Map of Czechia: every road surface,
 * measured kerb to kerb, and the barriers on them. It comes as zipped XML, with
 * one file of surfaces and one of lines per city district.
 */
const API = 'https://dmvs.cuzk.gov.cz/api/rest/open-data/datove-sady/stavove/seznam-url'

/** Object types we need, by their prefix in the file */
export const KINDS = {
  /** Carriageway */
  pokpol: 'road',
  /** Parking next to it */
  paopol: 'parking',
  /** Strip that belongs to the road, such as a gutter */
  ppkpol: 'road',
  doopol: 'island',
} as const
/** Tram tracks */
const TRAMS = { trapol: 'tram' } as const
/** Lines that no car gets through. The survey draws one road surface across all of them. */
const BARRIERS = [
  /** Crash barrier */
  'svodid',
  /** Wall */
  'zedlin',
  /** Railing */
  'zabrad',
  /** Noise barrier */
  'proste',
]
export type Kind = (typeof KINDS)[keyof typeof KINDS] | 'barrier' | 'tram'

export interface Surface {
  kind: Kind
  /** 0 is the ground, 1 a bridge above it, -1 below, and so on */
  level: number
  /** Outline first, then holes. Just one line for a barrier. Pairs of longitude and latitude. */
  rings: number[][]
}

/** S-JTSK, the national grid. Checked against mapped kerbs: a quarter of a metre off on average, in no fixed direction. */
const GRID = proj4('+proj=krovak +lat_0=49.5 +lon_0=24.83333333333333 +alpha=30.28813972222222 +k=0.9999 +x_0=0 +y_0=0 +ellps=bessel'
  + ' +towgs84=570.8,85.7,462.8,4.998,1.587,5.261,3.56 +units=m +no_defs', 'WGS84')

/** Links to the newest file of every district, with surfaces or with lines */
export async function surveyFiles(region: string, type: 'OPL' | 'KR'): Promise<string[]> {
  const res = await fetch(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isDtmk: [region] }), signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`Survey list: HTTP ${res.status}`)
  const all = (await res.text()).split(/\s+/).filter((u) => u.endsWith(`_ZPS_${type}.jvf.zip`))
  const day = (u: string) => /_(\d{8})_ZPS/.exec(u)?.[1] ?? ''
  const newest = all.map(day).sort().at(-1)
  if (!newest) throw new Error(`No survey files for ${region}`)
  return all.filter((u) => day(u) === newest)
}

export const districtOf = (url: string) => /_MOMC_(\d+)_/.exec(url)?.[1] ?? url.split('/').at(-1)!

/** The first file in a zip archive */
function unzip(zip: Buffer): Buffer {
  // Sizes are only reliable in the directory at the end.
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  if (end < 0) throw new Error('Not a complete zip file')
  const entry = zip.readUInt32LE(end + 16), method = zip.readUInt16LE(entry + 10), size = zip.readUInt32LE(entry + 20), at = zip.readUInt32LE(entry + 42)
  const from = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28), body = zip.subarray(from, from + size)
  return method === 0 ? body : inflateRawSync(body)
}

/** Every object of one type. The files are too big for one string, so this cuts them out one at a time. */
function* objects(xml: Buffer, prefix: string): Generator<{ text: string; level: number }> {
  const open = `<${prefix}:ZaznamObjektuRefV>`, close = `</${prefix}:ZaznamObjektuRefV>`
  for (let i = xml.indexOf(open); i >= 0; i = xml.indexOf(open, i + 1)) {
    const text = xml.toString('utf8', i, xml.indexOf(close, i))
    yield { text, level: Number(/<atr:UrovenUmisteniObjektuZPS>(-?\d+)</.exec(text)?.[1] ?? 0) }
  }
}

/** Coordinates in the national grid, two or three per point */
function points(list: string, size: number): number[] {
  const v = list.trim().split(/\s+/).map(Number), out: number[] = []
  for (let k = 0; k + 1 < v.length; k += size) out.push(...GRID.forward([v[k]!, v[k + 1]!]).map((d) => Number(d.toFixed(7))))
  return out
}

export const parseTrams = (zip: Buffer) => parseSurfaces(zip, TRAMS)

export function parseSurfaces(zip: Buffer, kinds: Record<string, Kind> = KINDS): Surface[] {
  const xml = unzip(zip), out: Surface[] = []
  for (const [prefix, kind] of Object.entries(kinds)) for (const { text, level } of objects(xml, prefix)) {
    const flat = /<cmn:Plocha2D>([\s\S]*?)<\/cmn:Plocha2D>/.exec(text)?.[1]
    if (flat) out.push({ kind, level, rings: [...flat.matchAll(/<gml:posList>([^<]+)</g)].map((m) => points(m[1]!, 2)) })
  }
  return out
}

export function parseBarriers(zip: Buffer): Surface[] {
  const xml = unzip(zip), out: Surface[] = []
  for (const prefix of BARRIERS) for (const { text, level } of objects(xml, prefix))
    for (const m of text.matchAll(/srsDimension="(\d)"[^>]*>\s*<gml:posList>([^<]+)</g)) out.push({ kind: 'barrier', level, rings: [points(m[2]!, Number(m[1]))] })
  return out
}
