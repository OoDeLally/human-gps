import { inflateRawSync } from 'node:zlib'
import proj4 from 'proj4'

/**
 * The public part of the Digital Technical Map of Czechia: every road surface,
 * measured kerb to kerb. It comes as one zipped XML file per city district.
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
export type Kind = (typeof KINDS)[keyof typeof KINDS]

export interface Surface {
  kind: Kind
  /** 0 is the ground, 1 a bridge above it, -1 below, and so on */
  level: number
  /** Outline first, then holes. Pairs of longitude and latitude. */
  rings: number[][]
}

/** S-JTSK, the national grid. Checked against mapped kerbs: a quarter of a metre off on average, in no fixed direction. */
const GRID = proj4('+proj=krovak +lat_0=49.5 +lon_0=24.83333333333333 +alpha=30.28813972222222 +k=0.9999 +x_0=0 +y_0=0 +ellps=bessel'
  + ' +towgs84=570.8,85.7,462.8,4.998,1.587,5.261,3.56 +units=m +no_defs', 'WGS84')

/** Links to the newest surface file of every district */
export async function surveyFiles(region: string): Promise<string[]> {
  const res = await fetch(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isDtmk: [region] }), signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`Survey list: HTTP ${res.status}`)
  const all = (await res.text()).split(/\s+/).filter((u) => u.endsWith('_ZPS_OPL.jvf.zip'))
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

export function parseSurvey(zip: Buffer): Surface[] {
  const xml = unzip(zip), out: Surface[] = []
  for (const [prefix, kind] of Object.entries(KINDS)) {
    const open = `<${prefix}:ZaznamObjektuRefV>`, close = `</${prefix}:ZaznamObjektuRefV>`
    // The files are too big for one string, so cut out one object at a time.
    for (let i = xml.indexOf(open); i >= 0; i = xml.indexOf(open, i + 1)) {
      const text = xml.toString('utf8', i, xml.indexOf(close, i))
      const flat = /<cmn:Plocha2D>([\s\S]*?)<\/cmn:Plocha2D>/.exec(text)?.[1]
      if (!flat) continue
      const rings = [...flat.matchAll(/<gml:posList>([^<]+)</g)].map((m) => {
        const v = m[1]!.trim().split(/\s+/).map(Number), ring: number[] = []
        for (let k = 0; k + 1 < v.length; k += 2) ring.push(...GRID.forward([v[k]!, v[k + 1]!]).map((d) => Number(d.toFixed(7))))
        return ring
      })
      out.push({ kind, level: Number(/<atr:UrovenUmisteniObjektuZPS>(-?\d+)</.exec(text)?.[1] ?? 0), rings })
    }
  }
  return out
}
