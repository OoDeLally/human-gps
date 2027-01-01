export interface HeightMeta {
  x0: number
  z0: number
  dx: number
  dz: number
  w: number
  h: number
  /** Number of grid cells that come with a sharper copy, see `Terrain` */
  sharp?: number
  /** Steps per metre of the heights in sharp cells, 10 if left out. The points are so close that 10 would make roads bumpy. */
  fine?: number
  /** Number of cells that also keep the ground above a road, see `Terrain.bank` */
  banks?: number
}

/** A sharp cell is split into this many pieces along each side. */
export const SPLIT = 4
const SIDE = SPLIT + 1
/** Cell column, cell row, then SIDE x SIDE heights */
export const SHARP_SIZE = 2 + SIDE * SIDE

/**
 * Bare-earth heights in metres above sea level, bilinearly sampled.
 *
 * The grid is too coarse for walls: it turns them into ramps. Where that
 * matters, around tunnel mouths, single cells are replaced by finer ones.
 * Those follow the grid in the same array, `SHARP_SIZE` numbers each.
 *
 * Roads into a tunnel are cut flat into the ground. The ground as it was before
 * comes last, in the same format. It hangs over the road and is only for show.
 */
export class Terrain {
  readonly meta: HeightMeta
  /** See `packHeights` for how it is stored */
  readonly data: Int16Array
  /** Grid cell to the position of its first sharp height */
  private readonly sharp = new Map<number, number>()
  private readonly banks = new Map<number, number>()

  constructor(meta: HeightMeta, decimetres: Int16Array) {
    const cells = meta.w * meta.h, count = meta.sharp ?? 0, total = count + (meta.banks ?? 0)
    if (decimetres.length !== cells + total * SHARP_SIZE) throw new Error('Height grid does not match its metadata')
    this.meta = meta
    this.data = decimetres
    for (let k = 0; k < total; k++) {
      const o = cells + k * SHARP_SIZE
      ;(k < count ? this.sharp : this.banks).set(decimetres[o + 1]! * meta.w + decimetres[o]!, o + 2)
    }
  }

  /** The ground you drive on. */
  at(x: number, z: number): number {
    return this.look(this.sharp, x, z)
  }

  /** The ground before roads were cut into it, or null where that makes no difference. */
  bank(x: number, z: number): number | null {
    const { x0, z0, dx, dz, w } = this.meta
    return this.banks.has(Math.floor((z - z0) / dz) * w + Math.floor((x - x0) / dx)) ? this.look(this.banks, x, z) : null
  }

  /** Whether a grid cell keeps the ground from before. */
  hasBank(i: number, j: number): boolean {
    return i >= 0 && i < this.meta.w && this.banks.has(j * this.meta.w + i)
  }

  private look(cells: Map<number, number>, x: number, z: number): number {
    const { x0, z0, dx, dz, w, h } = this.meta
    const fx = Math.min(w - 1.001, Math.max(0, (x - x0) / dx))
    const fz = Math.min(h - 1.001, Math.max(0, (z - z0) / dz))
    const i = Math.floor(fx), j = Math.floor(fz)
    const first = cells.get(j * w + i)
    if (first === undefined) return this.mix(j * w + i, w, fx - i, fz - j) / 10
    const u = (fx - i) * SPLIT, v = (fz - j) * SPLIT
    const a = Math.min(SPLIT - 1, Math.floor(u)), b = Math.min(SPLIT - 1, Math.floor(v))
    return this.mix(first + b * SIDE + a, SIDE, u - a, v - b) / (this.meta.fine ?? 10)
  }

  /** Whether a square touches sharp cells, so it needs a finer mesh. */
  sharpIn(x: number, z: number, size: number): boolean {
    if (!this.sharp.size) return false
    const { x0, z0, dx, dz, w } = this.meta
    for (let j = Math.floor((z - z0) / dz); j <= (z + size - z0) / dz; j++)
      for (let i = Math.floor((x - x0) / dx); i <= (x + size - x0) / dx; i++)
        if (this.sharp.has(j * w + i)) return true
    return false
  }

  /** Bilinear mix of the four heights starting at `o`. */
  private mix(o: number, row: number, u: number, v: number): number {
    const d = this.data
    return (d[o]! * (1 - u) + d[o + 1]! * u) * (1 - v) + (d[o + row]! * (1 - u) + d[o + row + 1]! * u) * v
  }
}
