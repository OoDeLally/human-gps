import type { HeightMeta } from './terrain.ts'

/** [nodeA, nodeB, nameIndex (-1 = unnamed), roadClass, flags, halfWidth in dm, speed limit in km/h, ...inner points x,z in dm] */
export type PackedEdge = number[]

export const FLAG = { oneway: 1, tunnel: 2, bridge: 4 } as const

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

export interface CityData {
  builtFrom: string
  heights: HeightMeta
  names: string[]
  /** x,z pairs in dm */
  nodes: number[]
  /** Road surface height per node in dm */
  nodeHeights: number[]
  edges: PackedEdge[]
  places: Place[]
}
