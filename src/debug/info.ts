import type { Drive } from '../core/drive.ts'
import type { DebugLocation } from './locations.ts'

/** What the camera shows, beyond the car itself */
export interface View {
  /** Direction of the camera in radians. It follows the car with a delay. */
  yaw: number
  /** Angle of the camera above the horizon in radians. Changes when the view is dragged. */
  tilt: number
  /** Distance of the camera compared to the normal one. Changes with the mouse wheel. */
  zoom: number
  /** 0 outside of a tunnel, 1 fully inside, in between while the view fades */
  inside: number
}

/** Everything needed to rebuild a screenshot. The first line has the same numbers as a saved location. */
export function debugInfo(at: Omit<DebugLocation, 'name'>, d: Drive, view: View, steer: number, screen: string, map: string): string {
  const e = d.edge, degrees = (Math.round((view.yaw * 180) / Math.PI) % 360 + 360) % 360
  const kind = e.tunnel ? ' tunnel' : e.bridge ? ' bridge' : ''
  return [
    `gps ${at.lat.toFixed(6)}, ${at.lon.toFixed(6)}  alt ${at.alt.toFixed(1)}  heading ${at.heading}`,
    `edge ${e.id}${kind} at ${d.along.toFixed(1)} of ${e.len.toFixed(1)} m  ${e.name ?? 'no name'}`,
    `x ${d.x.toFixed(1)}  z ${d.z.toFixed(1)}  speed ${Math.round(d.speed * 3.6)}  steer ${steer.toFixed(1)}  camera ${degrees}/${Math.round((view.tilt * 180) / Math.PI)}  zoom ${view.zoom.toFixed(2)}  inside ${view.inside.toFixed(2)}`,
    `screen ${screen}  map ${map}`,
  ].join('\n')
}
