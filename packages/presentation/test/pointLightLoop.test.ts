import {
  BoxGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PointLight,
  Scene,
  ShaderChunk,
  WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import { POINT_SLOT, rollPointLights, withPointSlotTerm } from '../src/render/pointLightLoop.ts';

const GL_CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const UNROLL_LEFTOVER = /UNROLLED_LOOP_INDEX|#pragma unroll_loop/;
const SHADOW_SAMPLER_INDEX = /getPointShadow\(\s*pointShadowMap\[([^\]]*)\]/g;

/** A WebGL2 context that accepts everything and keeps the shader sources three hands it. */
const recordingContext = (sources: string[]): WebGL2RenderingContext => {
  const constants = new Map<string, number>();
  const constant = (name: string): number => {
    const known = constants.get(name);
    if (known !== undefined) {
      return known;
    }
    const value = 0x1_00_00 + constants.size;
    constants.set(name, value);
    return value;
  };
  const handle = () => ({});
  const methods: Record<string, unknown> = {
    getParameter: (name: number) => {
      if (name === constant('VERSION')) {
        return 'WebGL 2.0';
      }
      if (name === constant('SHADING_LANGUAGE_VERSION')) {
        return 'WebGL GLSL ES 3.00';
      }
      if (name === constant('VIEWPORT') || name === constant('SCISSOR_BOX')) {
        return new Int32Array(4);
      }
      return 16;
    },
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getContextAttributes: () => ({ alpha: true, depth: true, stencil: false, antialias: false }),
    getExtension: () => null,
    getSupportedExtensions: () => [],
    isContextLost: () => false,
    createShader: handle,
    createProgram: handle,
    createTexture: handle,
    createBuffer: handle,
    createFramebuffer: handle,
    createRenderbuffer: handle,
    createVertexArray: handle,
    shaderSource: (_shader: unknown, source: string) => sources.push(source),
    getShaderParameter: () => true,
    getProgramParameter: (_program: unknown, name: number) =>
      name === constant('ACTIVE_UNIFORMS') || name === constant('ACTIVE_ATTRIBUTES') ? 0 : true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
  };
  return new Proxy(methods, {
    get: (target, name) => {
      if (typeof name === 'string' && GL_CONSTANT.test(name)) {
        return constant(name);
      }
      return Reflect.get(target, name) ?? (() => undefined);
    },
  }) as unknown as WebGL2RenderingContext;
};

describe('the rolled point-light loop', () => {
  it('refuses a three chunk whose point-light section differs from the one it owns', () => {
    const changed = ShaderChunk.lights_fragment_begin.replace('getPointLightInfo(', 'getPointLightInfoV2(');
    expect(() => rollPointLights(ShaderChunk.lights_fragment_begin)).not.toThrow();
    expect(() => rollPointLights(changed)).toThrow();
  });

  it("refuses a slot term that reads three's unrolled index", () => {
    expect(() => withPointSlotTerm('#include <lights_fragment_begin>', 'x[UNROLLED_LOOP_INDEX];')).toThrow(POINT_SLOT);
  });

  // The chunk guard cannot see three's unroller; a change there would leave a dynamic sampler index.
  it("leaves literal cube-shadow samplers and a runtime slot loop after three's own program build", () => {
    const sources: string[] = [];
    const renderer = new WebGLRenderer({
      canvas: { addEventListener: () => undefined, removeEventListener: () => undefined, style: {} } as never,
      context: recordingContext(sources),
    });
    renderer.shadowMap.enabled = true;
    const scene = new Scene();
    const lights = [true, true, false].map((castShadow) => Object.assign(new PointLight(), { castShadow }));
    scene.add(...lights);
    const material = new MeshStandardMaterial();
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = withPointSlotTerm(
        shader.fragmentShader,
        `directLight.color *= float(${POINT_SLOT} + 1);`,
      );
    };
    scene.add(Object.assign(new Mesh(new BoxGeometry(), material), { receiveShadow: true }));
    renderer.compile(scene, new PerspectiveCamera());

    const fragment = sources.find((source) => source.includes(POINT_SLOT));
    expect(fragment).toBeDefined();
    expect(fragment).not.toMatch(UNROLL_LEFTOVER);
    const samplerIndices = [...(fragment ?? '').matchAll(SHADOW_SAMPLER_INDEX)].map((call) => call[1]?.trim());
    const shadowSlots = lights.filter((light) => light.castShadow).map((_light, slot) => String(slot));
    expect(samplerIndices).toEqual(shadowSlots);
    expect(fragment).toMatch(
      new RegExp(`for \\(\\s*int ${POINT_SLOT}\\s*=\\s*0;\\s*${POINT_SLOT}\\s*<\\s*${lights.length};`),
    );
  });
});
