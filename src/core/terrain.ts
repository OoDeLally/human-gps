export interface HeightMeta {
  x0: number
  z0: number
  dx: number
  dz: number
  w: number
  h: number
}

/** Bare-earth heights in metres above sea level, bilinearly sampled. */
export class Terrain {
  readonly meta: HeightMeta
  private readonly data: Int16Array

  constructor(meta: HeightMeta, decimetres: Int16Array) {
    if (decimetres.length !== meta.w * meta.h) throw new Error('Height grid does not match its metadata')
    this.meta = meta
    this.data = decimetres
  }

  at(x: number, z: number): number {
    const { x0, z0, dx, dz, w, h } = this.meta
    const fx = Math.min(w - 1.001, Math.max(0, (x - x0) / dx))
    const fz = Math.min(h - 1.001, Math.max(0, (z - z0) / dz))
    const i = Math.floor(fx), j = Math.floor(fz)
    const u = fx - i, v = fz - j
    const d = this.data, o = j * w + i
    return ((d[o]! * (1 - u) + d[o + 1]! * u) * (1 - v) + (d[o + w]! * (1 - u) + d[o + w + 1]! * u) * v) / 10
  }
}
