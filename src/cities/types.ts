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
  /** The Digital Technical Map of Czechia has the real kerbs. `region` is its code there. */
  survey?: { region: string; credit: string; creditUrl: string }
  imagery: { url: string; maxZoom: number; credit: string; creditUrl: string }
  /** `surfaceUrl` has the heights with everything that stands on the ground, such as bridges. */
  elevation: { exportUrl: string; surfaceUrl?: string; credit: string }
  /** Visual height multiplier. Physics always uses real slopes. */
  exaggeration: number
  /**
   * Bridges for pedestrians, by their OpenStreetMap way. The map only has a line. If
   * the bridge has a special shape, its sides can be traced from the photo: metres
   * along that line, then metres to the right of it.
   */
  footbridges: { way: number; left?: [number, number][]; right?: [number, number][] }[]
  /** Well known places on top of the stations, which are always "easy". */
  famous: string[]
}
