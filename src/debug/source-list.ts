/** -1 in a tunnel, 1 on a bridge */
export type Level = -1 | 0 | 1

/** Who the data comes from. The legend is grouped by this. */
export const GROUPS = { osm: 'OpenStreetMap', survey: 'DMVS survey', heights: 'CUZK height models', build: 'Human GPS' } as const

/** Every source the debug view can show. `css` is the colour in the game and in the legend. */
export const SOURCES = {
  osmRoad: { label: 'Road lines', group: 'osm', css: '#ff00e6' },
  osmPavement: { label: 'Pavements, crossings and kerb points', group: 'osm', css: '#a970ff' },
  osmTram: { label: 'Tram lines', group: 'osm', css: '#ff8ac4' },
  surveyRoad: { label: 'Road and parking outlines', group: 'survey', css: '#00e5ff' },
  surveyIsland: { label: 'Traffic islands', group: 'survey', css: '#2f7bff' },
  surveyBarrier: { label: 'Walls, railings and crash barriers', group: 'survey', css: '#ff2a2a' },
  surveyTram: { label: 'Tram track outlines', group: 'survey', css: '#00ffb0' },
  ground: { label: 'Bare ground every 8 m (DMR 5G)', group: 'heights', css: '#fff200' },
  groundFine: { label: 'Bare ground at tunnels, 2 m (DMR 5G)', group: 'heights', css: '#ff8c00' },
  surface: { label: 'Bridges, trees and houses (DMP 1G)', group: 'heights', css: '#4dff00' },
  used: { label: 'Road edge after our build', group: 'build', css: '#ffffff' },
} as const satisfies Record<string, { label: string; group: keyof typeof GROUPS; css: string }>
export type SourceId = keyof typeof SOURCES

export interface SourceLine {
  source: SourceId
  level: Level
  /** x,z pairs. A single pair is a point. */
  points: number[]
}

/** What the dev server sends */
export interface Sources {
  lines: SourceLine[]
  /** x, z and height of every measured spot */
  points: Partial<Record<SourceId, number[]>>
}
