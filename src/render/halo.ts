/**
 * Turns whatever hides the car a little see-through. Needs the uniform `car` in
 * the shader, and lowers `alpha` for the spot `pos`.
 */
export const halo = (pos: string, alpha: string): string => `
  if (${pos}.y > car.y + 2.0) {
    vec3 view = cameraPosition - car;
    float t = clamp(dot(${pos} - car, view) / dot(view, view), 0.0, 1.0);
    ${alpha} *= mix(0.8, 1.0, smoothstep(4.0, 9.0, distance(${pos}, car + view * t)));
  }`
