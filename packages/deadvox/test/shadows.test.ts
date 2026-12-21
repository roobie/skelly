import { SECONDS_PER_DAY } from '@skelly/engine/internal/core/clock.ts';
import { clampShadowDistance, defaultShadows, graphicsTuningOf, nextShadowDistance } from '@skelly/engine/look';
import type { MeshData } from '@skelly/engine/mesh';
import { dayPhaseAt } from '@skelly/engine/sim';
import { skyAt as skyAtCycle, sunShadowStrength } from '@skelly/engine/sky';
import { CHUNK } from '@skelly/engine/world';
import {
  BackSide,
  Box3,
  type Camera,
  DirectionalLight,
  DoubleSide,
  Frustum,
  Group,
  type Light,
  Matrix4,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  type Side,
  SpotLight,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import { shadowReadoutText } from '../src/debug/index.ts';
import { startupContent } from './baseRegistry.ts';

const BUNDLED_CONTENT = startupContent();
const SUN_SHADOW = graphicsTuningOf(BUNDLED_CONTENT.registry).sunShadow;

import { FrameTimes } from '@skelly/presentation/internal/render/frameTimes.ts';
import { PLAYER_SELF_MASK_LAYER } from '@skelly/presentation/internal/render/shadowFlags.ts';
import {
  beamMapDue,
  inFrustum,
  needsMap,
  SUN_MAP_SIZE,
  snapToTexels,
  sunMapDue,
  sunShadowBias,
  sunShadowTexelSize,
  withinRange,
} from '@skelly/presentation/internal/render/shadows.ts';
import { ChunkMeshes, PLAYER_FIGURE_LAYER, Shadows } from '@skelly/presentation/render';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { CALIBRATED_BEAM_INTENSITY } from './flashlightFixture.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';

const skyAt = (hour: number) => skyAtCycle(hour, BASE_DAY_CYCLE);
const strengthAt = (hour: number): number => sunShadowStrength(skyAt(hour).lightIntensity);
const cycle = dayPhaseAt(BASE_DAY_CYCLE, 0);

describe('sun shadow strength', () => {
  it('lets no direct light past the map at any hour, low sun and night included (#562)', () => {
    const daylight = cycle.sunset - cycle.sunrise;
    const fullNight = (cycle.nightfall + SECONDS_PER_DAY + cycle.dawn) / 2;
    // Low sun after sunrise and before sunset, the dusk glow, and the dead of night.
    const times = [
      cycle.sunrise + daylight * 0.05,
      cycle.sunset - daylight * 0.05,
      (cycle.sunset + cycle.nightfall) / 2,
      fullNight % SECONDS_PER_DAY,
    ];
    const litTimes = times
      .map((time) => {
        const hour = time / 3600;
        return { hour, lightIntensity: skyAt(hour).lightIntensity };
      })
      .filter(({ lightIntensity }) => lightIntensity > 0);
    expect(litTimes.length).toBeGreaterThan(0);
    for (const { hour, lightIntensity } of litTimes) {
      // What a face the map blocks, such as a sealed room's wall, still gets of the light.
      expect(lightIntensity * (1 - strengthAt(hour))).toBe(0);
    }
  });
});

describe('shadow settings', () => {
  it('steps the distance through the allowed list and wraps', () => {
    const distances = [...SUN_SHADOW.debugReachMetres, SUN_SHADOW.debugReachMetres[0]!];
    expect(distances.slice(0, -1).map((distance) => nextShadowDistance(distance, SUN_SHADOW))).toEqual(
      distances.slice(1),
    );
    expect(nextShadowDistance(SUN_SHADOW.debugReachMetres.at(-1)!, SUN_SHADOW)).toBe(SUN_SHADOW.debugReachMetres[0]);
  });

  it('clamps a distance to whole metres and a non-number to the content default', () => {
    const values = [1, 16.4, 33.6, 96, 500].map((distance) => clampShadowDistance(distance, SUN_SHADOW));
    expect(values.every(Number.isInteger)).toBe(true);
    expect(values[0]).toBeGreaterThan(1);
    expect(values.at(-1)).toBeLessThan(500);
    expect(clampShadowDistance(Number.NaN, SUN_SHADOW)).toBe(SUN_SHADOW.defaultReachMetres);
    expect(defaultShadows(SUN_SHADOW)).toMatchObject({ sun: true, torch: true });
  });

  it('draws a casting beam map only while the beam is on and bright enough to show', () => {
    expect(beamMapDue(CALIBRATED_BEAM_INTENSITY)).toBe(true);
    expect(beamMapDue(0)).toBe(false);
    // Full daylight scales the beam to about 0.01 cd (flashlight.ts), not worth a depth pass.
    expect(beamMapDue(0.01)).toBe(false);
  });

  it('reads the settings and counts out for the debug readout', () => {
    expect(shadowReadoutText({ sun: true, torch: false, distance: 40 }, 0.834, { sun: 56, torch: 0 })).toBe(
      'shadows: sun ON ×0.83 · flashlight OFF · 40 m · chunk casters 56 / 0',
    );
    expect(shadowReadoutText({ sun: false, torch: true, distance: 24 }, 0, { sun: 0, torch: 3 })).toContain('sun OFF');
  });
});

describe('sun shadow biases', () => {
  it('derives bias from the texel footprint and scales it with distance and map resolution', () => {
    const footprint = sunShadowTexelSize(36, 1024);
    expect(sunShadowTexelSize(72, 1024)).toBeCloseTo(footprint * 2, 12);
    expect(sunShadowTexelSize(36, 2048)).toBeCloseTo(footprint / 2, 12);
    const near = sunShadowBias(40);
    expect(near.bias).toBeLessThan(0);
    // Texel 2 × 40 m / 2048 = 3.9 cm; the box's depth span is 3.5 × 40 m.
    expect(-near.bias * 3.5 * 40).toBeCloseTo((2 * 40) / SUN_MAP_SIZE, 6);
    expect(sunShadowBias(64).normalBias).toBeCloseTo(near.normalBias * (64 / 40), 6);
    expect(sunShadowBias(64).bias).toBeCloseTo(near.bias, 9);
  });
});

describe('snapping the sun box to the shadow texel grid', () => {
  const texel = 0.04;
  /** The ortho camera's own right and up axes, from three.js's lookAt. */
  const axes = (direction: Vector3) => {
    const m = new Matrix4().lookAt(direction, new Vector3(), new Vector3(0, 1, 0));
    return { x: new Vector3().setFromMatrixColumn(m, 0), y: new Vector3().setFromMatrixColumn(m, 1) };
  };
  const toSun = new Vector3(0.6, 0.7, -0.3).normalize();

  it('lands on the grid across the light, and leaves the distance along it alone', () => {
    const { x, y } = axes(toSun);
    for (const center of [new Vector3(3.14, 1.7, -8.2), new Vector3(-250.37, 3, 44.4)]) {
      const snapped = snapToTexels(center, toSun, texel);
      for (const axis of [x, y]) {
        const cells = snapped.dot(axis) / texel;
        expect(Math.abs(cells - Math.round(cells))).toBeLessThan(1e-6);
        expect(Math.abs(snapped.dot(axis) - center.dot(axis))).toBeLessThanOrEqual(texel / 2 + 1e-9);
      }
      expect(snapped.dot(toSun)).toBeCloseTo(center.dot(toSun), 9);
    }
  });

  it('holds still for movements smaller than a texel, so shadows do not crawl', () => {
    const { x } = axes(toSun);
    const base = snapToTexels(new Vector3(10, 2, 10), toSun, texel);
    const nudged = snapToTexels(base.clone().addScaledVector(x, texel * 0.4), toSun, texel);
    expect(nudged.distanceTo(base)).toBeLessThan(1e-9);
    const moved = snapToTexels(base.clone().addScaledVector(x, texel * 1.2), toSun, texel);
    expect(moved.distanceTo(base)).toBeCloseTo(texel, 6);
  });
});

describe('redrawing the sun map', () => {
  it('redraws at once when something it shows changed, and otherwise on the idle refresh', () => {
    const { idleFrames } = SUN_SHADOW_FIXTURE.redraw;
    expect(sunMapDue(true, 0, idleFrames)).toBe(true);
    expect(sunMapDue(false, idleFrames - 1, idleFrames)).toBe(false);
    expect(sunMapDue(false, idleFrames, idleFrames)).toBe(true);
  });
});

/** One upward face covering a chunk's bottom layer: a flat patch of ground. */
const floor: MeshData = {
  positions: new Float32Array([0, 1, 0, 0, 1, CHUNK, CHUNK, 1, CHUNK, CHUNK, 1, 0]),
  normals: new Int8Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
  cellOffsets: new Float32Array([0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0]),
  colors: new Uint8Array(12),
  patterns: new Uint8Array(4),
  weatherable: new Uint8Array(4),
  blend: new Uint8Array(16),
  occlusion: new Uint8Array(4).fill(255),
  weathering: new Float32Array(8),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};

describe('choosing shadow casters', () => {
  it('takes the boxes that meet a frustum, or lie within a range of a point', () => {
    const camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 20);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(
      new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const box = (x: number, z: number) => new Box3(new Vector3(x, 0, z), new Vector3(x + 1, 1, z + 1));
    expect(inFrustum(frustum)(box(0, 0))).toBe(true);
    expect(inFrustum(frustum)(box(8, 0))).toBe(false);
    expect(inFrustum(frustum)(box(0, -30))).toBe(false);
    const near = withinRange(new Vector3(0, 0, 0), 5);
    expect(near(box(3, 0))).toBe(true);
    expect(near(box(5.5, 0))).toBe(false);
  });

  it("makes only the selected chunks cast, leaves the camera's chunks to the main pass, and lets every chunk receive", () => {
    const meshes = new ChunkMeshes(0.5, BUNDLED_CONTENT.registry);
    const versionBefore = meshes.version;
    meshes.set('near', [0, 0, 0], floor);
    meshes.set('far', [400, 0, 0], floor); // 200 m away
    expect(meshes.version).toBeGreaterThan(versionBefore);
    expect(meshes.batch.receiveShadow).toBe(true);
    expect(meshes.origins('main')).toHaveLength(2);

    // The camera culled both (nothing in view); the shadow pass still gets the one in range.
    meshes.cull(new PerspectiveCamera(75, 1, 0.05, 1));
    const cast = meshes.selectShadowCasters(withinRange(new Vector3(0, 1, 0), 40), BackSide);
    expect(cast).toBe(1);
    expect(meshes.origins('shadow')).toEqual([[0, 0, 0]]);
    expect(meshes.origins('main')).toEqual([]);

    const before = meshes.version;
    meshes.remove('far');
    expect(meshes.version).toBeGreaterThan(before);
  });
});

describe('Shadows', () => {
  const setup = (redraw = SUN_SHADOW_FIXTURE.redraw) => {
    const draws: { light: Light; seesFigure: boolean; chunkSide: Side | null }[] = [];
    const figure = new Object3D();
    figure.layers.set(PLAYER_FIGURE_LAYER);
    const head = new Object3D();
    head.layers.set(PLAYER_SELF_MASK_LAYER);
    // Stands in for three.js's own shadow map renderer, which `Shadows` takes over.
    const renderer = {
      getContext: () => ({ getExtension: () => null }),
      shadowMap: {
        enabled: false,
        type: 0,
        render(lights: Light[], _scene: Scene, view: Camera) {
          for (const light of lights) {
            // three.js allocates a casting light's map inside this call.
            const { shadow } = light as DirectionalLight | SpotLight;
            shadow.map ??= {} as never;
            draws.push({
              light,
              seesFigure: figure.layers.test(view.layers) && head.layers.test(view.layers),
              chunkSide: meshes.material.shadowSide,
            });
          }
        },
      },
    } as unknown as WebGLRenderer;
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    camera.layers.enable(PLAYER_FIGURE_LAYER);
    const light = new DirectionalLight();
    light.position.set(...skyAt(12).light);
    const rig = new Group();
    rig.add(light, light.target);
    scene.add(rig);
    const meshes = new ChunkMeshes(0.5, BUNDLED_CONTENT.registry);
    scene.add(meshes.batch);
    meshes.set('under', [-4, 0, -4], floor);
    meshes.set('behind', [-4, 0, 60], floor); // 30 m away, behind a player looking down -z
    meshes.set('far', [-4, 0, 600], floor); // 300 m away
    const torch = new SpotLight();
    torch.distance = 20;
    scene.add(torch);
    const shadows = new Shadows(renderer, scene, { light, rig, redraw }, meshes);
    shadows.attachTorches([torch]);
    shadows.restore({ sun: true, torch: true, distance: 40 });
    const player = new Vector3(0, 1.6, 0);
    /** One frame as play.ts runs it: update, then the renderer asks for the shadow maps. */
    const frame = (strength: number, at = player): Light[] => {
      const before = draws.length;
      shadows.update(strength, at);
      renderer.shadowMap.render([], scene, camera);
      return draws.slice(before).map((draw) => draw.light);
    };
    return { shadows, draws, frame, light, torch, meshes, renderer, scene, camera };
  };

  it('starts with no shadows, takes the renderer over for good and draws maps at 2048 texels', () => {
    const { renderer, light } = setup();
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(light.shadow.mapSize.x).toBe(SUN_MAP_SIZE);
    expect(light.shadow.radius).toBeGreaterThan(1);
    const idle = new Shadows(
      renderer,
      new Scene(),
      { light: new DirectionalLight(), rig: new Group(), redraw: SUN_SHADOW_FIXTURE.redraw },
      new ChunkMeshes(0.5, BUNDLED_CONTENT.registry),
    ).settings;
    expect(idle.sun).toBe(false);
    expect(idle.torch).toBe(false);
  });

  it('sizes the shadow setup from the content-owned default reach', () => {
    const { shadows, light } = setup();
    const camera = light.shadow.camera as OrthographicCamera;
    expect([camera.left, camera.right, camera.top, camera.bottom]).toEqual([-40, 40, 40, -40]);
    expect(camera.near).toBeLessThan(0);
    shadows.setDistance(64);
    expect(camera.right).toBe(64);
    expect(light.shadow.bias).toBeCloseTo(sunShadowBias(64).bias, 9);
    shadows.restore(defaultShadows(SUN_SHADOW));
    expect(shadows.distance).toBe(SUN_SHADOW.defaultReachMetres);
    expect(camera.right).toBe(SUN_SHADOW.defaultReachMetres);
  });

  it('keeps the light casting with its light out, and drops the shadow strength instead of switching it', () => {
    const { frame, light, shadows } = setup();
    frame(1);
    expect(light.castShadow).toBe(true);
    expect(light.shadow.intensity).toBe(1);
    frame(0);
    expect(light.castShadow).toBe(true);
    expect(light.shadow.intensity).toBe(0);
    expect(shadows.sunStrength).toBe(0);
  });

  it('draws the sun map on the first frame, then on the idle refresh, and straight away when it goes stale', () => {
    const { frame, light, shadows } = setup();
    expect(frame(1)).toEqual([light]);
    for (let elapsed = 1; elapsed < SUN_SHADOW_FIXTURE.redraw.idleFrames; elapsed += 1) {
      expect(frame(1)).not.toContain(light);
    }
    expect(frame(1)).toEqual([light]);
    shadows.setDistance(shadows.distance + 1);
    expect(frame(1)).toEqual([light]);
    const step = sunShadowTexelSize(shadows.distance) * SUN_SHADOW_FIXTURE.redraw.positionTexels * 2;
    expect(frame(1, new Vector3(step, 1.6, 0))).toEqual([light]);
  });

  it.each(['lone', 'consecutive', 'continuous'] as const)(
    'coalesces %s mesh changes without losing or postponing the first pending change',
    (changes) => {
      const redraw = { ...SUN_SHADOW_FIXTURE.redraw, meshFrames: 4, idleFrames: 100 };
      const { frame, light, meshes } = setup(redraw);
      expect(frame(1)).toContain(light);
      // Even after a long quiet spell, the first dirty frame opens a coalescing window.
      for (let i = 0; i < redraw.meshFrames * 2; i += 1) {
        expect(frame(1)).not.toContain(light);
      }
      for (let window = 0; window < 2; window += 1) {
        for (let elapsed = 1; elapsed <= redraw.meshFrames; elapsed += 1) {
          if (elapsed === 1 || changes === 'continuous' || (changes === 'consecutive' && elapsed === 2)) {
            meshes.set('edited', [20, 0, 20], floor);
          }
          expect(frame(1).includes(light)).toBe(elapsed === redraw.meshFrames);
        }
      }
      // The draw acknowledged the latest version, not just the first one in the window.
      for (let i = 0; i < redraw.meshFrames; i += 1) {
        expect(frame(1)).not.toContain(light);
      }
    },
  );

  it('acknowledges pending meshes when another trigger refreshes the sun map early', () => {
    const redraw = { ...SUN_SHADOW_FIXTURE.redraw, meshFrames: 4, idleFrames: 100 };
    const { frame, light, meshes, shadows } = setup(redraw);
    frame(1);
    meshes.set('edited', [20, 0, 20], floor);
    expect(frame(1)).not.toContain(light);
    shadows.setDistance(shadows.distance + 1);
    expect(frame(1)).toContain(light);
    for (let i = 0; i < redraw.meshFrames; i += 1) {
      expect(frame(1)).not.toContain(light);
    }
  });

  it('waits for the idle refresh while the sun turns too little to count and the player stands still', () => {
    const { frame, light } = setup();
    const axis = new Vector3(0, 0, 1);
    // A day clock's turn per frame: under the turn that redraws at once, yet it moves the snapping grid.
    const turn = () => {
      light.position.applyAxisAngle(axis, 2e-5);
      return frame(1).length;
    };
    frame(1);
    expect([turn(), turn(), turn(), turn()]).toEqual([0, 1, 0, 1]);
  });

  it('draws no sun map with its light out, and draws it again as soon as the light is back', () => {
    const { frame } = setup();
    frame(1);
    expect([frame(0), frame(0), frame(0)]).toEqual([[], [], []]);
    expect(frame(1)).toHaveLength(1);
  });

  it("has three.js allocate a casting light's map before the first main pass, even with its light out, with no casters", () => {
    const { frame, light, shadows, torch } = setup();
    expect(needsMap(light)).toBe(true);
    // Light out from the first frame: no real draw is due, but the map must exist or the programs bind a placeholder.
    expect(frame(0)).toEqual([light]);
    expect(light.shadow.map).not.toBeNull();
    expect(shadows.casters.sun).toBe(0);
    expect(needsMap(light)).toBe(false);
    expect([frame(0), frame(0)]).toEqual([[], []]);
    // The light comes on: the real draw follows, with casters.
    expect(frame(1)).toEqual([light]);
    expect(shadows.casters.sun).toBe(2);
    // The flashlight's map is allocated through the same pass the first frame it casts.
    torch.castShadow = true;
    expect(frame(1)).toContain(torch);
    expect(torch.shadow.map).not.toBeNull();
  });

  it('draws no sun map with sun shadows off, however bright the sun, and allocates one when they come on', () => {
    const { shadows, frame, light } = setup();
    shadows.setSun(false);
    expect(light.castShadow).toBe(false);
    expect([frame(1), frame(1), frame(1)]).toEqual([[], [], []]);
    shadows.setSun(true);
    expect(light.castShadow).toBe(true);
    expect(frame(1)).toHaveLength(1);
    // Switched off and on again with the light out: the map exists already, so nothing is drawn.
    shadows.setSun(false);
    shadows.setSun(true);
    expect(frame(0)).toEqual([]);
  });

  it('picks sun casters by the box around the player, including chunks behind them, and drops far ones', () => {
    const { frame, shadows, meshes } = setup();
    frame(1);
    expect(shadows.casters.sun).toBe(2);
    const casting = meshes.origins('shadow').map(([, , z]) => z);
    expect(casting.sort((a, b) => a - b)).toEqual([-4, 60]);
  });

  it('draws each casting beam map through a camera that leaves out the player figure', () => {
    const { frame, torch, draws, shadows, scene } = setup();
    const worn = new SpotLight();
    worn.distance = torch.distance;
    scene.add(worn);
    shadows.attachTorches([torch, worn]);
    torch.position.set(0, 1.6, 0);
    torch.castShadow = false;
    frame(0); // the sun's map is allocated here, empty
    draws.length = 0;
    frame(0);
    expect(draws).toHaveLength(0);
    torch.castShadow = true;
    const lights = frame(0);
    expect(lights).toEqual([torch]);
    expect(draws.at(-1)?.seesFigure).toBe(false);
    expect(shadows.casters.torch).toBe(1);
    worn.castShadow = true;
    expect(frame(0)).toEqual([torch, worn]);
    expect(draws.at(-1)?.seesFigure).toBe(false);
    expect(shadows.casters.torch).toBe(2);
    // The sun's pass, by contrast, sees it.
    frame(1);
    expect(draws.some((draw) => draw.light !== torch && draw.seesFigure)).toBe(true);
  });

  it('keeps both sun caster orientations while beams retain exit faces', () => {
    // A map of the faces light leaves lit a band along the inside joint of a sealed room (#562).
    const { frame, draws, light, torch } = setup();
    torch.castShadow = true;
    frame(1);
    const sideFor = (drawn: Light) => draws.filter((draw) => draw.light === drawn).at(-1)?.chunkSide;
    expect(sideFor(light)).toBe(DoubleSide);
    expect(sideFor(torch)).toBe(BackSide);
  });

  it("offsets the sun's lookups along the normal past the PCF disk, so a lit face never shades itself", () => {
    const { light } = setup();
    // The disk's radius plus the texel the hardware compare blends in.
    expect(light.shadow.normalBias).toBeGreaterThanOrEqual((light.shadow.radius + 1) * sunShadowTexelSize(40));
  });

  it('leaves every other scene alone, such as the held items', () => {
    const { renderer, camera, draws, frame } = setup();
    frame(1);
    const before = draws.length;
    renderer.shadowMap.render([], new Scene(), camera);
    expect(draws).toHaveLength(before);
  });

  it('keeps an off beam casting, allocates its map once with no casters and skips its pass until it is on', () => {
    const { frame, torch, shadows } = setup();
    torch.castShadow = true;
    torch.intensity = 0;
    frame(0); // the sun's map is allocated here too
    expect(torch.shadow.map).not.toBeNull();
    expect(shadows.casters.torch).toBe(0);
    expect(frame(0)).toEqual([]);
    torch.intensity = CALIBRATED_BEAM_INTENSITY;
    expect(frame(0)).toEqual([torch]);
    expect(shadows.casters.torch).toBe(1);
  });

  it('shades nothing with the map of a beam gone faint, and redraws it from where the beam is once bright again', () => {
    const { frame, torch, shadows } = setup();
    torch.castShadow = true;
    torch.intensity = CALIBRATED_BEAM_INTENSITY;
    torch.position.set(0, 1.6, 0);
    expect(frame(0)).toContain(torch);
    expect(shadows.casters.torch).toBe(1);
    expect(torch.shadow.intensity).toBe(1);
    // Faint but still lighting receivers, which sample the map drawn at the old spot.
    torch.intensity = 0.01;
    torch.position.set(0, 1.6, 100);
    expect(frame(0)).not.toContain(torch);
    expect(torch.shadow.intensity).toBe(0);
    torch.intensity = CALIBRATED_BEAM_INTENSITY;
    expect(frame(0)).toContain(torch);
    expect(shadows.casters.torch).toBe(0);
    expect(torch.shadow.intensity).toBe(1);
  });

  it('warms the shaders with every beam in the casting state the setting gives', () => {
    const { shadows, torch } = setup();
    const worn = new SpotLight();
    shadows.attachTorches([torch, worn]);
    const seen: boolean[][] = [];
    const mood = {
      warmUp() {
        seen.push([torch.castShadow, worn.castShadow]);
        return Promise.resolve();
      },
    };
    shadows.warmUp(mood, []);
    shadows.setTorch(false);
    shadows.warmUp(mood, []);
    expect(seen).toEqual([
      [true, true],
      [false, false],
    ]);
  });
});

describe('frame time window', () => {
  it('gives the median and 95th percentile of what is in the window', () => {
    const times = new FrameTimes(2000);
    expect(times.summary().p50).toBeNaN();
    for (let i = 1; i <= 100; i++) {
      times.record(i * 10, i);
    }
    expect(times.summary()).toEqual({ p50: 50, p95: 95 });
  });

  it('forgets frames older than the window', () => {
    const times = new FrameTimes(2000);
    for (let i = 1; i <= 100; i++) {
      times.record(i * 10, 100);
    }
    // 3 s on: only this frame, and the one exactly 2 s before it, remain.
    times.record(3000, 10);
    expect(times.summary()).toEqual({ p50: 10, p95: 100 });
    times.record(3001, 12);
    times.record(5001, 14);
    expect(times.summary()).toEqual({ p50: 12, p95: 14 });
  });
});
