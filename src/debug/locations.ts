export interface DebugLocation {
  name: string
  lat: number
  lon: number
  /** Compass degrees */
  heading: number
  /** Metres above sea level. Tells a bridge from the road below it. */
  alt: number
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
