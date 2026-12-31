/**
 * Turns whatever hides the car a little see-through. Needs the uniform `car` in
 * the shader, and lowers `alpha` for the spot `pos`.
 */
export const halo = (pos: string, alpha: string): string => `
  if (${pos}.y > car.y + 2.0) {
    ${alpha} *= mix(0.8, 1.0, smoothstep(4.0, 9.0, ${toView(pos)}));
  }`

/** The same for bridges, which can be low and wide. `least` is what stays right in front of the car. */
export const hole = (pos: string, alpha: string, least: string): string =>
  `${alpha} *= mix(${least}, 1.0, smoothstep(6.0, 13.0, ${toView(pos)}));`

/** Distance to the line between the car and the camera */
const toView = (pos: string): string =>
  `distance(${pos}, car + (cameraPosition - car) * clamp(dot(${pos} - car, cameraPosition - car) / dot(cameraPosition - car, cameraPosition - car), 0.0, 1.0))`
