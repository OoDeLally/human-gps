import type { CityConfig } from './types.ts'
import { prague } from './prague.ts'

export const cities: Record<string, CityConfig> = { prague }

/** prague.example.com picks Prague. Anything unknown falls back to the first city. */
export function cityFromHost(host: string): CityConfig {
  return cities[host.split('.')[0]!] ?? prague
}
