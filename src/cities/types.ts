export interface CityConfig {
  id: string
  name: string
  /** south, west, north, east in degrees */
  bbox: [number, number, number, number]
  /**
   * Extra degrees of roads around the bbox, same order. Big roads often only let
   * you turn back outside of it. Without that loop they count as dead ends.
   */
  margin: [number, number, number, number]
  /** Web Mercator tile template with {z} {x} {y} */
  imagery: { url: string; maxZoom: number; credit: string; creditUrl: string }
  elevation: { exportUrl: string; credit: string }
  /** Visual height multiplier. Physics always uses real slopes. */
  exaggeration: number
  /** Well known places on top of the stations, which are always "easy". */
  famous: string[]
}
