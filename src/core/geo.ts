const R = 6378137
const rad = (d: number) => (d * Math.PI) / 180

export const mercX = (lon: number) => rad(lon) * R
export const mercY = (lat: number) => R * Math.asinh(Math.tan(rad(lat)))

/**
 * Local metres around a city centre: x grows east, z grows south.
 * It is scaled Web Mercator, so map tiles stay perfect squares.
 */
export class Projection {
  readonly ox: number
  readonly oy: number
  readonly k: number

  constructor(lat: number, lon: number) {
    this.ox = mercX(lon)
    this.oy = mercY(lat)
    this.k = Math.cos(rad(lat))
  }

  fromLonLat(lon: number, lat: number): [number, number] {
    return this.fromMerc(mercX(lon), mercY(lat))
  }

  fromMerc(mx: number, my: number): [number, number] {
    return [(mx - this.ox) * this.k, (this.oy - my) * this.k]
  }

  toLonLat(x: number, z: number): [number, number] {
    const deg = 180 / Math.PI
    return [((x / this.k + this.ox) / R) * deg, Math.atan(Math.sinh((this.oy - z / this.k) / R)) * deg]
  }

  tileSize(z: number): number {
    return ((2 * Math.PI * R) / 2 ** z) * this.k
  }

  /** North-west corner of a tile. */
  tileOrigin(z: number, tx: number, ty: number): [number, number] {
    const s = (2 * Math.PI * R) / 2 ** z
    return this.fromMerc(tx * s - Math.PI * R, Math.PI * R - ty * s)
  }

  tileAt(z: number, x: number, zz: number): [number, number] {
    const [x0, z0] = this.tileOrigin(z, 0, 0)
    const s = this.tileSize(z)
    return [Math.floor((x - x0) / s), Math.floor((zz - z0) / s)]
  }
}

export function cityProjection(bbox: readonly [number, number, number, number]): Projection {
  return new Projection((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
}
