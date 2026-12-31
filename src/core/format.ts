import type { HeightMeta } from './terrain.ts'

/** [nodeA, nodeB, nameIndex (-1 = unnamed), roadClass, flags, halfWidth in dm, speed limit in km/h, ...inner points x,z in dm] */
export type PackedEdge = number[]

/** Raised is a street that runs on a deck, although the map has no bridge there. It has the bridge flag too, but keeps the rules of a street. */
export const FLAG = { oneway: 1, tunnel: 2, bridge: 4, raised: 8 } as const

/** 0 motorway/trunk, 1 primary, 2 secondary, 3 tertiary, 4 everything else */
export type RoadClass = 0 | 1 | 2 | 3 | 4

export type PlaceLevel = 'easy' | 'medium'

export interface Place {
  id: string
  name: string
  kind: string
  level: PlaceLevel
  /** Closest drivable point */
  edge: number
  along: number
}

/** A bridge for pedestrians above a road. Both sides have the same number of points, as x,z pairs in dm. */
export interface Footbridge {
  left: number[]
  right: number[]
  /** Height of the deck at both ends in dm */
  ends: [number, number]
}

export interface CityData {
  builtFrom: string
  heights: HeightMeta
  names: string[]
  /** x,z pairs in dm */
  nodes: number[]
  /** Road surface height per node in dm */
  nodeHeights: number[]
  edges: PackedEdge[]
  /** Half width to the left and right of every edge in dm. Without it both sides use the one from the lanes. */
  sides?: number[]
  /** Measured heights at even steps along bridges, in dm, by edge */
  decks?: Record<string, number[]>
  places: Place[]
  footbridges: Footbridge[]
}
