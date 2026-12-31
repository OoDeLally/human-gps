/**
 * Distances to the real kerbs, measured by the build (`scripts/measure-kerbs.ts`).
 * Every road has a sample every few metres on both sides, and every junction has
 * one in every direction. One byte each, in dm. 0 means unknown.
 */
export const KERB_STEP = 2
/** Directions around a node, clockwise from east */
export const AROUND = 32

/** Values per sample: how far the kerb is, and how far the middle of the car can go */
const KINDS = 2

export const samplesOn = (len: number) => Math.max(2, Math.ceil(len / KERB_STEP) + 1)

export class Kerbs {
  readonly data: Uint8Array
  private readonly start: Uint32Array
  private readonly count: Uint32Array
  private readonly nodes: number

  /** `data` is empty when the build still has to fill it. */
  constructor(lengths: number[], nodes: number, data?: Uint8Array) {
    this.count = Uint32Array.from(lengths, samplesOn)
    this.start = new Uint32Array(lengths.length)
    let at = 0
    this.count.forEach((n, i) => { this.start[i] = at; at += n * 2 * KINDS })
    this.nodes = at
    const size = at + nodes * AROUND * KINDS
    if (data && data.length !== size) throw new Error('The kerbs do not belong to this road map. Run "npm run city".')
    this.data = data ?? new Uint8Array(size)
  }

  /** Whether somebody measured this road at its start. Bridges are measured as a whole or not at all. */
  has(edge: number): boolean {
    return !!this.data[this.slot(edge, 0, 1)]
  }

  samples(edge: number): number {
    return this.count[edge]!
  }

  slot(edge: number, sample: number, side: number): number {
    return this.start[edge]! + (sample * 2 + (side < 0 ? 0 : 1)) * KINDS
  }

  nodeSlot(node: number, direction: number): number {
    return this.nodes + (node * AROUND + (direction % AROUND)) * KINDS
  }

  /** Metres to the kerb, or for the car. Null where nobody measured. */
  beside(edge: number, t: number, side: number, car: boolean): number | null {
    const n = this.count[edge]! - 1, f = Math.min(1, Math.max(0, t)) * n, i = Math.min(n - 1, Math.floor(f))
    return this.mix(this.slot(edge, i, side), this.slot(edge, i + 1, side), f - i, car)
  }

  around(node: number, dx: number, dz: number, car: boolean): number | null {
    const f = ((Math.atan2(dz, dx) / (2 * Math.PI) + 1) % 1) * AROUND, i = Math.floor(f)
    const k = car ? 1 : 0, t = f - i, u = this.data[this.nodeSlot(node, i) + k]!, v = this.data[this.nodeSlot(node, i + 1) + k]!
    // The kerb runs straight from one to the next. Mixing the distances would bulge out where one direction just misses it.
    return u && v ? (u * v) / (v + (u - v) * t) / 10 : null
  }

  widest(edge: number, a: number, b: number): number {
    let most = 0
    for (let i = this.start[edge]!; i < this.slot(edge, this.count[edge]!, -1); i++) most = Math.max(most, this.data[i]!)
    for (const n of [a, b]) for (let i = 0; i < AROUND; i++) most = Math.max(most, this.data[this.nodeSlot(n, i)]!)
    return most / 10
  }

  private mix(a: number, b: number, t: number, car: boolean): number | null {
    const k = car ? 1 : 0, u = this.data[a + k]!, v = this.data[b + k]!
    return u && v ? (u + (v - u) * t) / 10 : null
  }
}
