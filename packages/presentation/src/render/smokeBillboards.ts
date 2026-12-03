import type { GraphicsTuningDef } from '@skelly/engine/content';
import type { World } from '@skelly/engine/world';
import {
  type Camera,
  type DataTexture,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshLambertMaterial,
  PlaneGeometry,
} from 'three';
import { SmokeSprites } from './smokeSprites.ts';

/** One transparent draw with fixed instance buffers, lit by the scene's ordinary material lights. */
export class SmokeBillboards {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshLambertMaterial>;
  private readonly sprites: SmokeSprites;
  private readonly tuning: GraphicsTuningDef['smoke'];
  private readonly clock = { value: 0 };
  private readonly centre: InstancedBufferAttribute;
  private readonly size: InstancedBufferAttribute;
  private readonly opacity: InstancedBufferAttribute;
  private readonly phase: InstancedBufferAttribute;
  private readonly uploads: { attribute: InstancedBufferAttribute; range: { start: number; count: number } }[];

  constructor(tuning: GraphicsTuningDef['smoke'], atlas: DataTexture) {
    this.tuning = tuning;
    this.sprites = new SmokeSprites(tuning.billboards);
    const plane = new PlaneGeometry(1, 1);
    const geometry = new InstancedBufferGeometry();
    geometry.index = plane.index;
    geometry.setAttribute('position', plane.attributes.position!);
    geometry.setAttribute('normal', plane.attributes.normal!);
    geometry.setAttribute('uv', plane.attributes.uv!);
    this.centre = new InstancedBufferAttribute(this.sprites.centres, 3).setUsage(DynamicDrawUsage);
    this.size = new InstancedBufferAttribute(this.sprites.sizes, 1).setUsage(DynamicDrawUsage);
    this.opacity = new InstancedBufferAttribute(this.sprites.opacities, 1).setUsage(DynamicDrawUsage);
    this.phase = new InstancedBufferAttribute(this.sprites.phases, 1).setUsage(DynamicDrawUsage);
    this.uploads = [this.centre, this.size, this.opacity, this.phase].map((attribute) => ({
      attribute,
      range: { start: 0, count: 0 },
    }));
    geometry.setAttribute('smokeCentre', this.centre);
    geometry.setAttribute('smokeSize', this.size);
    geometry.setAttribute('smokeOpacity', this.opacity);
    geometry.setAttribute('smokePhase', this.phase);
    geometry.instanceCount = 0;
    const material = new MeshLambertMaterial({
      color: tuning.billboards.grey,
      map: atlas,
      transparent: true,
      depthWrite: false,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uSmokeCalendarGameSeconds = this.clock;
      shader.uniforms.uSmokeLoopGameSeconds = { value: tuning.frames.loopGameSeconds };
      shader.uniforms.uSmokeNearFade = {
        value: [tuning.billboards.nearFadeStartMetres, tuning.billboards.nearFadeEndMetres],
      };
      shader.vertexShader = `uniform vec2 uSmokeNearFade;
attribute vec3 smokeCentre;
attribute float smokeSize;
attribute float smokeOpacity;
attribute float smokePhase;
varying float vSmokeOpacity;
varying float vSmokePhase;\n${shader.vertexShader}`
        .replace(
          '#include <defaultnormal_vertex>',
          '#include <defaultnormal_vertex>\ntransformedNormal = vec3(0.0, 0.0, 1.0);',
        )
        .replace(
          '#include <begin_vertex>',
          'vec3 transformed = smokeCentre; vSmokeOpacity = smokeOpacity; vSmokePhase = smokePhase;',
        )
        .replace(
          '#include <project_vertex>',
          `vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
vSmokeOpacity *= smoothstep(uSmokeNearFade.x, uSmokeNearFade.y, length(mvPosition.xyz));
mvPosition.xy += position.xy * smokeSize;
gl_Position = projectionMatrix * mvPosition;`,
        );
      shader.fragmentShader = `uniform float uSmokeCalendarGameSeconds;
uniform float uSmokeLoopGameSeconds;
varying float vSmokeOpacity;
varying float vSmokePhase;\n${shader.fragmentShader}`.replace(
        '#include <map_fragment>',
        `
float smokeFrame = fract(uSmokeCalendarGameSeconds / uSmokeLoopGameSeconds + vSmokePhase) * ${tuning.frames.frameCount}.0;
float smokeCurrent = floor(smokeFrame);
float smokeNext = mod(smokeCurrent + 1.0, ${tuning.frames.frameCount}.0);
vec2 smokeUv = (vMapUv * ${tuning.frames.frameSize - 1}.0 + 0.5) / vec2(${tuning.frames.frameSize}.0, ${tuning.frames.frameSize}.0);
vec4 smokeA = texture2D(map, vec2((smokeCurrent + smokeUv.x) / ${tuning.frames.frameCount}.0, smokeUv.y));
vec4 smokeB = texture2D(map, vec2((smokeNext + smokeUv.x) / ${tuning.frames.frameCount}.0, smokeUv.y));
diffuseColor *= mix(smokeA, smokeB, fract(smokeFrame));
diffuseColor.a *= vSmokeOpacity;`,
      );
    };
    const programKey = `smoke-billboards:${JSON.stringify(tuning.frames)}`;
    material.customProgramCacheKey = () => programKey;
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'smoke-billboards';
    // Composite the medium after ordinary transparent surfaces, not at the batch's world-origin depth.
    this.mesh.renderOrder = 1;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }

  sync(field: World['smoke'], blockSize: number, calendarGameSeconds: number): void {
    this.clock.value = calendarGameSeconds % this.tuning.frames.loopGameSeconds;
    this.sprites.sync(field, blockSize);
    this.mesh.geometry.instanceCount = this.sprites.count;
    this.mesh.visible = this.sprites.count > 0;
  }

  set measuring(value: boolean) {
    this.sprites.measuring = value;
  }

  get bufferBytes(): number {
    return this.sprites.bufferBytes;
  }

  measurement() {
    return {
      sprites: this.sprites.count,
      spritesRequested: this.sprites.requested,
      spritesRefused: this.sprites.refused,
      spriteUploadBytes: this.sprites.count * 6 * Float32Array.BYTES_PER_ELEMENT,
    };
  }

  /** Prepare before renderer.render collects/uploads geometry, not in an object's late draw hook. */
  prepare(camera: Camera): void {
    if (this.sprites.count === 0) {
      return;
    }
    camera.updateWorldMatrix(true, false);
    this.sprites.update(
      camera.matrixWorldInverse.elements,
      this.clock.value,
      this.tuning.frames.loopGameSeconds,
      Math.max(camera.projectionMatrix.elements[0]!, camera.projectionMatrix.elements[5]!),
    );
    for (const { attribute, range } of this.uploads) {
      range.count = this.sprites.count * attribute.itemSize;
      attribute.clearUpdateRanges();
      attribute.updateRanges.push(range);
      attribute.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
