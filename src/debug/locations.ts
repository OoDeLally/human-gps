export interface DebugLocation {
  name: string
  lat: number
  lon: number
  /** Compass degrees */
  heading: number
  /** Metres above sea level. Tells a bridge from the road below it. */
  alt: number
}

/** A spot to jump to. Without a height the closest road counts, without a heading the car faces along it. */
export type Spot = Pick<DebugLocation, 'lat' | 'lon'> & Partial<Pick<DebugLocation, 'heading' | 'alt'>>

/** Reads pasted coordinates, latitude first, like "50.0754, 14.4458". The first line of "Show position" works too. Null if it is anything else. */
export function parseCoordinates(text: string): Spot | null {
  const number = String.raw`(-?\d+(?:\.\d+)?)`
  const found = new RegExp(String.raw`^\s*(?:gps\s+)?${number}\s*°?\s*N?\s*[,;\s]\s*${number}\s*°?\s*E?(?:\s+alt\s+${number})?(?:\s+heading\s+${number})?\s*$`, 'i').exec(text)
  if (!found) return null
  const [lat, lon, alt, heading] = found.slice(1).map((v) => (v === undefined ? undefined : Number(v)))
  if (Math.abs(lat!) > 90 || Math.abs(lon!) > 180) return null
  return { lat: lat!, lon: lon!, ...(alt !== undefined && { alt }), ...(heading !== undefined && { heading }) }
}

/** Checks untrusted JSON, so a bad save can never break the file. */
export function parseLocations(data: unknown): DebugLocation[] {
  if (!Array.isArray(data)) throw new Error('Expected a list of locations')
  return data.map((d: Partial<DebugLocation>, i) => {
    const { name, lat, lon, heading, alt } = d
    if (typeof name !== 'string' || !name.trim()) throw new Error(`Location ${i + 1} has no name`)
    if (![lat, lon, heading, alt].every(Number.isFinite)) throw new Error(`Location "${name}" has bad numbers`)
    return { name: name.trim(), lat: lat!, lon: lon!, heading: heading!, alt: alt! }
  })
}
