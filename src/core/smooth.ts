/**
 * The smooth curve that fits evenly spaced values best. Waves shorter than `wave`
 * steps go, longer ones stay. Values far off the curve (more than `outlier`) count
 * less and less, so a single dent doesn't pull it over.
 * `hold` makes single values count more, so the curve stays there.
 */
export function smoothCurve(rows: number[][], wave: number, outlier: number, closed = false, hold?: number[]): number[][] {
  const n = rows.length
  if (n < 5) return rows
  if (closed) {
    // Go around a bit further on both sides, so the ends meet.
    const pad = Math.min(n, Math.ceil(wave * 1.5))
    const round = Array.from({ length: n + pad * 2 }, (_, i) => rows[(i - pad + n * 2) % n]!)
    const held = hold && Array.from({ length: n + pad * 2 }, (_, i) => hold[(i - pad + n * 2) % n]!)
    return smoothCurve(round, wave, outlier, false, held).slice(pad, pad + n)
  }
  const stiff = (wave / (2 * Math.PI)) ** 4
  const weight = Float64Array.from({ length: n }, (_, i) => hold?.[i] ?? 1)
  let out = rows
  for (let round = 0; round < 6; round++) {
    // The ends stay where they are.
    weight[0] = weight[n - 1] = 1000
    out = fit(rows, weight, stiff)
    for (let i = 0; i < n; i++) {
      const off = Math.hypot(...rows[i]!.map((v, k) => v - out[i]![k]!))
      weight[i] = Math.min(1, outlier / (off + 1e-9)) * (hold?.[i] ?? 1)
    }
  }
  return out
}

/** Weighted least squares with a penalty on bending. The matrix has five diagonals, so it solves in one sweep. */
function fit(rows: number[][], weight: Float64Array, stiff: number): number[][] {
  const n = rows.length, d0 = Float64Array.from(weight), d1 = new Float64Array(n), d2 = new Float64Array(n)
  for (let i = 1; i < n - 1; i++) {
    d0[i - 1]! += stiff; d0[i]! += 4 * stiff; d0[i + 1]! += stiff
    d1[i - 1]! -= 2 * stiff; d1[i]! -= 2 * stiff
    d2[i - 1]! += stiff
  }
  const d = new Float64Array(n), a = new Float64Array(n), b = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const d_1 = i > 0 ? d[i - 1]! : 0, d_2 = i > 1 ? d[i - 2]! : 0
    const a_1 = i > 0 ? a[i - 1]! : 0, b_1 = i > 0 ? b[i - 1]! : 0, b_2 = i > 1 ? b[i - 2]! : 0
    d[i] = d0[i]! - d_1 * a_1 * a_1 - d_2 * b_2 * b_2
    a[i] = (d1[i]! - d_1 * a_1 * b_1) / d[i]!
    b[i] = d2[i]! / d[i]!
  }
  const out = rows.map((r) => r.slice())
  for (let k = 0; k < rows[0]!.length; k++) {
    const v = new Float64Array(n)
    for (let i = 0; i < n; i++)
      v[i] = weight[i]! * rows[i]![k]! - (i > 0 ? a[i - 1]! * v[i - 1]! : 0) - (i > 1 ? b[i - 2]! * v[i - 2]! : 0)
    for (let i = 0; i < n; i++) v[i]! /= d[i]!
    for (let i = n - 1; i >= 0; i--) {
      v[i] = v[i]! - (i < n - 1 ? a[i]! * v[i + 1]! : 0) - (i < n - 2 ? b[i]! * v[i + 2]! : 0)
      out[i]![k] = v[i]!
    }
  }
  return out
}
