import { type OpticLensFrame, opticFieldOfView, opticRendersWorld } from '@skelly/engine/pose';
import { MAX_RETICLE_PRIMITIVES, reticleScale } from '@skelly/thing-core/reticle';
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
import { OPTIC_BODY_LAYER } from './shadowFlags.ts';

export interface OpticLensTuning {
  readonly rimSoftness: number;
  readonly reticleAntiAliasWidth: number;
}

const OPTIC_LENS_SHADER = {
  name: 'OpticLensShader',
  uniforms: {
    tDiffuse: { value: null },
    uZoomTexture: { value: null },
    uZoomActive: { value: 0 },
    uHousingTexture: { value: null },
    uHousingActive: { value: 0 },
    uLensCenter: { value: new Vector2(0.5, 0.5) },
    uReticleCenter: { value: new Vector2(0.5, 0.5) },
    uLensRadius: { value: new Vector2(0.25, 0.4) },
    uLensShape: { value: new Vector2() },
    uRimSoftness: { value: 0 },
    uReticleAntiAliasWidth: { value: 0 },
    uReticleCount: { value: 0 },
    uReticleScale: { value: 1 },
    uReticleGeometry: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 4) },
    uReticleStyle: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 3) },
    uReticleColor: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 3) },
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
uniform sampler2D uHousingTexture;
uniform float uHousingActive;
uniform vec2 uLensCenter;
uniform vec2 uReticleCenter;
uniform vec2 uLensRadius;
uniform vec2 uLensShape;
uniform float uRimSoftness;
uniform float uReticleAntiAliasWidth;
uniform int uReticleCount;
uniform float uReticleScale;
uniform vec4 uReticleGeometry[${MAX_RETICLE_PRIMITIVES}];
uniform vec3 uReticleStyle[${MAX_RETICLE_PRIMITIVES}];
uniform vec3 uReticleColor[${MAX_RETICLE_PRIMITIVES}];
varying vec2 vUv;

vec3 reticle(vec2 p, vec3 color, float aperture) {
  p /= uReticleScale;
  float aa = max(length(fwidth(p)) * uReticleAntiAliasWidth, 0.0001);
  for (int i = 0; i < ${MAX_RETICLE_PRIMITIVES}; i++) {
    if (i >= uReticleCount) break;
    vec4 g = uReticleGeometry[i];
    vec3 s = uReticleStyle[i];
    float distance;
    if (s.x < 0.5) {
      distance = length(p - g.xy) - s.y;
    } else if (s.x < 1.5) {
      distance = abs(length(p - g.xy) - s.y) - s.z * 0.5;
    } else {
      vec2 segment = g.zw - g.xy;
      float t = clamp(dot(p - g.xy, segment) / dot(segment, segment), 0.0, 1.0);
      distance = length(p - g.xy - t * segment) - s.z * 0.5;
    }
    float mark = (1.0 - smoothstep(-aa, aa, distance)) * aperture;
    color = mix(color, uReticleColor[i], mark);
  }
  return color;
}

void main() {
  vec4 source = texture2D(tDiffuse, vUv);
  vec2 local = (vUv - uLensCenter) / uLensRadius;
  vec2 profile = abs(local) / vec2(uLensShape.x, 1.0);
  float radius = pow(pow(profile.x, uLensShape.y) + pow(profile.y, uLensShape.y), 1.0 / uLensShape.y);
  float housing = texture2D(uHousingTexture, vUv).r * uHousingActive;
  float aperture = (1.0 - smoothstep(1.0 - uRimSoftness, 1.0, radius)) * (1.0 - housing);
  vec3 lens = mix(source.rgb, texture2D(uZoomTexture, vUv).rgb, uZoomActive);
  vec3 color = mix(source.rgb, lens, aperture);
  color = reticle((vUv - uReticleCenter) / uLensRadius, color, aperture);
  gl_FragColor = vec4(color, source.a);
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

export const opticLensPass = (tuning: OpticLensTuning): ShaderPass => {
  const pass = new ShaderPass(OPTIC_LENS_SHADER);
  // Three's uniform clone shares typed arrays; each pass must own its writable reticle buffers.
  for (const name of ['uReticleGeometry', 'uReticleStyle', 'uReticleColor'] as const) {
    pass.uniforms[name]!.value = OPTIC_LENS_SHADER.uniforms[name].value.slice();
  }
  pass.uniforms.uRimSoftness!.value = tuning.rimSoftness;
  pass.uniforms.uReticleAntiAliasWidth!.value = tuning.reticleAntiAliasWidth;
  return pass;
};

export const setOpticLensUniforms = (pass: ShaderPass, frame: OpticLensFrame): void => {
  const { reticle, aperture } = frame;
  const { uniforms } = pass;
  uniforms.uZoomActive!.value = opticRendersWorld(frame) ? 1 : 0;
  uniforms.uReticleCenter!.value.set(...frame.reticleCenter);
  uniforms.uLensShape!.value.set(aperture.aspectRatio, aperture.exponent);
  uniforms.uReticleCount!.value = reticle?.primitives.length ?? 0;
  uniforms.uReticleScale!.value = reticle ? reticleScale(reticle, frame.magnification) : 1;
  reticle?.primitives.forEach((primitive, index) => {
    const geometry: Float32Array = uniforms.uReticleGeometry!.value;
    const style: Float32Array = uniforms.uReticleStyle!.value;
    const g = index * 4;
    const s = index * 3;
    if (primitive.kind === 'line') {
      geometry[g] = primitive.from[0];
      geometry[g + 1] = primitive.from[1];
      geometry[g + 2] = primitive.to[0];
      geometry[g + 3] = primitive.to[1];
      style[s] = 2;
      style[s + 1] = 0;
      style[s + 2] = primitive.width;
    } else {
      geometry[g] = primitive.center[0];
      geometry[g + 1] = primitive.center[1];
      geometry[g + 2] = 0;
      geometry[g + 3] = 0;
      style[s] = primitive.kind === 'dot' ? 0 : 1;
      style[s + 1] = primitive.radius;
      style[s + 2] = primitive.kind === 'ring' ? primitive.width : 0;
    }
    uniforms.uReticleColor!.value.set(primitive.color, s);
  });
};
