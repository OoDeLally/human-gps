import type { Footbridge } from './format.ts'

/** Width of a footbridge if nothing better is known */
export const FOOT_HALF = 1.5

type Point = readonly [number, number]

/** `n + 1` points at even steps on a soft curve through the given points. */
export function curveThrough(points: readonly Point[], n: number): Point[] {
  const at = (i: number) => points[Math.min(points.length - 1, Math.max(0, i))]!
  const dense: Point[] = []
  for (let i = 0; i < points.length - 1; i++) for (let k = 0; k < 8; k++) {
    const t = k / 8, [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const mix = (j: 0 | 1) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3)
    dense.push([mix(0), mix(1)])
  }
  dense.push(at(points.length - 1))
  const far = [0]
  for (let i = 1; i < dense.length; i++) far.push(far[i - 1]! + Math.hypot(dense[i]![0] - dense[i - 1]![0], dense[i]![1] - dense[i - 1]![1]))
  let i = 0
  return Array.from({ length: n + 1 }, (_, k) => {
    const s = (k / n) * far[far.length - 1]!
    while (i < dense.length - 2 && far[i + 1]! < s) i++
    const a = dense[i]!, b = dense[i + 1]!, u = Math.min(1, (s - far[i]!) / (far[i + 1]! - far[i]! || 1))
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
  })
}

/** Points beside a line, given as metres along it and metres to its right. Runs on straight past the ends. */
export function beside(line: readonly Point[], spots: readonly Point[]): Point[] {
  return spots.map(([s, o]) => {
    let i = 0, left = s
    for (; i < line.length - 2; i++) {
      const d = Math.hypot(line[i + 1]![0] - line[i]![0], line[i + 1]![1] - line[i]![1])
      if (left <= d) break
      left -= d
    }
    const a = line[i]!, b = line[i + 1]!, d = Math.hypot(b[0] - a[0], b[1] - a[1]), tx = (b[0] - a[0]) / d, tz = (b[1] - a[1]) / d
    return [a[0] + tx * left - tz * o, a[1] + tz * left + tx * o]
  })
}

/** One cut across the deck, in metres. */
export interface Rib {
  left: Point
  right: Point
  y: number
}

export function ribs(f: Footbridge): Rib[] {
  const n = f.left.length / 2 - 1
  return Array.from({ length: n + 1 }, (_, i) => ({
    left: [f.left[i * 2]! / 10, f.left[i * 2 + 1]! / 10],
    right: [f.right[i * 2]! / 10, f.right[i * 2 + 1]! / 10],
    y: (f.ends[0] + (f.ends[1] - f.ends[0]) * (i / n)) / 10,
  }))
}
