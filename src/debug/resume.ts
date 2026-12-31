import type { Pose } from '../core/drive.ts'
import type { Trip } from '../core/trips.ts'

const KEY = 'debug-resume'

/** A ride in progress. */
export interface Ride {
  /** Which city data it belongs to. Road numbers change when the city is built again. */
  city: string
  trip: Trip
  pose: Pose
  driven: number
  busts: number
  trail: number[]
  seconds: number
  hints: number
  sinceHint: number
}

/** Kept per tab, so two open games do not overwrite each other. Null forgets the last ride. */
export function saveRide(ride: Ride | null, store: Storage = sessionStorage): void {
  if (ride) store.setItem(KEY, JSON.stringify(ride))
  else store.removeItem(KEY)
}

export function loadRide(city: string, store: Storage = sessionStorage): Ride | null {
  try {
    const ride = JSON.parse(store.getItem(KEY) ?? 'null') as Ride | null
    return ride?.city === city ? ride : null
  } catch {
    return null
  }
}
