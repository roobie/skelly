import { type OpticLensFrame, opticFieldOfView, opticRendersWorld } from '@skelly/engine/pose';
import {
  type Camera,
  HalfFloatType,
  PerspectiveCamera,
  type Scene,
  Vector2,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OpticHousingMask } from './opticHousingMask.ts';
import { OPTIC_APERTURE_GLSL, type OpticApertureUniforms } from './opticSight.ts';
import { OPTIC_BODY_LAYER } from './shadowFlags.ts';

// The zoom image joins the scene before bloom, so it glows like the world it shows. The reticle is drawn later, at
// display resolution, by the output pass (`opticSight.ts`, `OPTIC_RETICLE_GLSL`).
const OPTIC_LENS_SHADER = {
  name: 'OpticLensShader',
  uniforms: {
    tDiffuse: { value: null },
    uZoomTexture: { value: null },
    uZoomActive: { value: 0 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform sampler2D uZoomTexture;
uniform float uZoomActive;
varying vec2 vUv;
${OPTIC_APERTURE_GLSL}
void main() {
  vec4 source = texture2D(tDiffuse, vUv);
  vec3 lens = mix(source.rgb, texture2D(uZoomTexture, vUv).rgb, uZoomActive);
  gl_FragColor = vec4(mix(source.rgb, lens, opticAperture(vUv)), source.a);
}`,
};

export class OpticLensRenderer {
  private readonly zoomCamera = new PerspectiveCamera();
  private readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
  private readonly housing = new OpticHousingMask();
  private housingPrepared = false;

  get texture() {
    return this.target.texture;
  }

  get housingTexture() {
    return this.housing.texture;
  }

  get housingActive(): boolean {
    return this.housingPrepared;
  }

  /** The layers the zoom image draws, for browser stages that check what the lens shows. */
  get zoomLayerMask(): number {
    return this.zoomCamera.layers.mask;
  }

  /** Whether `camera` draws the zoom image, for browser stages that tell its draws from the world's. */
  isZoomCamera(camera: Camera): boolean {
    return camera === this.zoomCamera;
  }

  prepare(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, frame: OpticLensFrame): void {
    const pass = renderer.getDrawingBufferSize(new Vector2());
    if (this.target.width !== pass.x || this.target.height !== pass.y) {
      this.target.setSize(pass.x, pass.y);
    }
    this.housingPrepared = false;
    if (!opticRendersWorld(frame)) {
      return;
    }
    // Fixed-sight frame masks restore a scope's inner tube, even when that scope is dialled down to unity.
    this.housingPrepared = !frame.magnifying && this.housing.prepare(renderer, scene, camera);
    const previous = renderer.getRenderTarget();
    this.zoomCamera.copy(camera);
    if (frame.magnification > 1) {
      this.zoomCamera.layers.set(0);
    } else {
      this.zoomCamera.layers.disable(OPTIC_BODY_LAYER);
    }
    this.zoomCamera.fov = opticFieldOfView(camera.fov, frame.magnification);
    this.zoomCamera.updateProjectionMatrix();
    try {
      renderer.setRenderTarget(this.target);
      renderer.render(scene, this.zoomCamera);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  dispose(): void {
    this.target.dispose();
    this.housing.dispose();
  }
}

/** The lens pass, reading the aperture through `aperture`'s own uniform objects. */
export const opticLensPass = (aperture: OpticApertureUniforms): ShaderPass => {
  const pass = new ShaderPass(OPTIC_LENS_SHADER);
  Object.assign(pass.uniforms, aperture);
  return pass;
};

export const setOpticLensUniforms = (pass: ShaderPass, frame: OpticLensFrame): void => {
  pass.uniforms.uZoomActive!.value = opticRendersWorld(frame) ? 1 : 0;
};
