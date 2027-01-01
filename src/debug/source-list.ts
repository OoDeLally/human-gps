/** Who the data comes from. The legend is grouped by this. */
export const GROUPS = { osm: 'OpenStreetMap', survey: 'DMVS survey', heights: 'CUZK height models', build: 'Human GPS' } as const

/** Every source the debug view can show. `id` is a short name to talk about it. `css` is the colour in the game and in the legend. */
export const SOURCES = {
  osmRoad: { id: 'rdl', label: 'Road lines', group: 'osm', css: '#ff00e6' },
  osmPavement: { id: 'pav', label: 'Pavements, crossings and kerb points', group: 'osm', css: '#a970ff' },
  osmTram: { id: 'trl', label: 'Tram lines', group: 'osm', css: '#ff8ac4' },
  osmParking: { id: 'pka', label: 'Parking areas', group: 'osm', css: '#ffd8a8' },
  osmParkingTag: { id: 'pkt', label: 'Streets tagged with parked cars, side only', group: 'osm', css: '#d0ff8a' },
  surveyRoad: { id: 'rpo', label: 'Road outlines', group: 'survey', css: '#00e5ff' },
  surveyParking: { id: 'pks', label: 'Parking outlines', group: 'survey', css: '#ffb300' },
  surveyIsland: { id: 'isl', label: 'Traffic islands', group: 'survey', css: '#2f7bff' },
  surveyBarrier: { id: 'wal', label: 'Walls, railings and crash barriers', group: 'survey', css: '#ff2a2a' },
  surveyTram: { id: 'tto', label: 'Tram track outlines', group: 'survey', css: '#00ffb0' },
  ground: { id: 'bg8', label: 'Bare ground every 8 m (DMR 5G)', group: 'heights', css: '#fff200' },
  groundFine: { id: 'bg2', label: 'Bare ground at tunnels, 2 m (DMR 5G)', group: 'heights', css: '#ff8c00' },
  surface: { id: 'bth', label: 'Bridges, trees and houses (DMP 1G)', group: 'heights', css: '#4dff00' },
  used: { id: 'edg', label: 'Road edge after our build', group: 'build', css: '#ffffff' },
} as const satisfies Record<string, { id: string; label: string; group: keyof typeof GROUPS; css: string }>
export type SourceId = keyof typeof SOURCES

export interface SourceLine {
  source: SourceId
  /** x,z pairs. A single pair is a point. */
  points: number[]
}

/** What the dev server sends */
export interface Sources {
  lines: SourceLine[]
  /** x, z and height of every measured spot */
  points: Partial<Record<SourceId, number[]>>
}
