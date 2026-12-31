import * as THREE from 'three'

/** Around the car the outside view makes way this much sooner */
const SOONER = 3.5

/** Lays the view from outside a tunnel over the one from inside. */
export class Blend {
  private picture: THREE.FramebufferTexture | null = null
  private readonly material = new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { picture: { value: null as THREE.Texture | null }, gone: { value: 0 }, car: { value: new THREE.Vector2() }, wide: { value: 1 } },
    vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    // The colours are the ones on screen already, so they need no conversion.
    fragmentShader: `
      uniform sampler2D picture;
      uniform float gone;
      uniform vec2 car;
      uniform float wide;
      varying vec2 at;
      void main() {
        // Distance to the car, in heights of the screen
        float d = length((at - car) * vec2(wide, 1.0));
        float here = mix(min(1.0, gone * ${SOONER.toFixed(1)}), gone, smoothstep(0.08, 0.4, d));
        gl_FragColor = vec4(texture2D(picture, at).rgb, 1.0 - here);
      }`,
  })
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()

  constructor() {
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material)
    quad.frustumCulled = false
    this.scene.add(quad)
  }

  /** Copies what was just drawn. */
  keep(renderer: THREE.WebGLRenderer): void {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2())
    if (this.picture?.image.width !== size.x || this.picture.image.height !== size.y) {
      this.picture?.dispose()
      this.picture = new THREE.FramebufferTexture(size.x, size.y)
      this.material.uniforms.picture!.value = this.picture
    }
    renderer.copyFramebufferToTexture(this.picture)
  }

  /** `gone` is 0 where the kept picture hides everything and 1 where nothing is left of it. `car` is a spot on screen, from -1 to 1. */
  show(renderer: THREE.WebGLRenderer, gone: number, car: THREE.Vector3): void {
    const { uniforms } = this.material
    uniforms.gone!.value = gone
    uniforms.car!.value.set(car.x / 2 + 0.5, car.y / 2 + 0.5)
    uniforms.wide!.value = this.picture ? this.picture.image.width / this.picture.image.height : 1
    renderer.autoClear = false
    renderer.render(this.scene, this.camera)
    renderer.autoClear = true
  }
}
