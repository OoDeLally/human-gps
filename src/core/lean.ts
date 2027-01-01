import type { Edge, Graph } from './graph.ts'

/** From the middle of the car to its wheels, in metres */
const WHEELS = 0.9
/** Lanes never lean more than this to one side, as a slope */
const LANE = 0.05
/** Streets are never steeper than this, which a car feels sideways when it stands across one */
const HILL = 0.25

/**
 * How much the ground leans under a car, as a slope, towards (sx, sz) on its
 * right. The foot of a wall can start under the outer wheels, because the
 * heights have a point only every 2 m. A car on a lane does not lean from that.
 */
export function leanOf(g: Graph, e: Edge, along: number, x: number, z: number, sx: number, sz: number): number {
  const side = (o: number) => g.heightOn(e, along, x + sx * o, z + sz * o), { tx, tz } = g.pointAt(e, along)
  const most = LANE + (HILL - LANE) * Math.abs(sx * tx + sz * tz)
  return Math.max(-most, Math.min(most, (side(WHEELS) - side(-WHEELS)) / (2 * WHEELS)))
}
