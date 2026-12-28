import { runInNewContext } from 'node:vm';
import { MapEntityStore } from '@skelly/engine/internal/core/entities.ts';
import { inventoryLightSources } from '@skelly/engine/internal/core/lights.ts';
import type { SkyBounds } from '@skelly/engine/internal/core/skylight.ts';
import type { SkySnapshot } from '@skelly/engine/internal/core/skySnapshot.ts';
import { claimed, Inventory, toggleLight } from '@skelly/engine/inventory';
import { graphicsTuningOf } from '@skelly/engine/look';
import { type Actor, realSeconds, realTimestamp } from '@skelly/engine/sim';
import { buildSkyResult, SkyFields, type SkyResult, skyAt } from '@skelly/engine/sky';
import { VehicleOccupancy } from '@skelly/engine/vehicles';
import {
  BlockEntities,
  type Body,
  type PoweredLight,
  raycast,
  type SolidAt,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { showInstrumentHousing } from '@skelly/presentation/internal/presentation/instrumentHousing.ts';
import { ThirdPersonOrbit } from '@skelly/presentation/internal/presentation/thirdPersonOrbit.ts';
import { itemLightSlots } from '@skelly/presentation/internal/render/lightPool.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import { createPlayView } from '@skelly/presentation/internal/render/playView.ts';
import { POINT_SLOT } from '@skelly/presentation/internal/render/pointLightLoop.ts';
import type { SkyEnvironment } from '@skelly/presentation/internal/render/skyEnvironment.ts';
import type { Engine } from '@skelly/presentation/play';
import { flashlightDaylightScale, Skylight } from '@skelly/presentation/render';
import {
  BoxGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  Light,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  PointLight,
  Quaternion,
  Scene,
  ShaderLib,
  Vector3,
  type WebGLRenderer,
} from 'three';
import type { WebGLExtensions } from 'three/src/renderers/webgl/WebGLExtensions.js';
import { WebGLLights } from 'three/src/renderers/webgl/WebGLLights.js';
import { describe, expect, it, vi } from 'vitest';
import graphicsFile from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import { productAssets } from '../src/product/assets.ts';
import { ragdollConfig } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { skyWorldFixture } from './fixtures/skyWorld.ts';
import { makeConfig } from './fixtures/startupContent.ts';

const FAR_PLANE_SCALE = graphicsFile.graphics[0]!.fogFarPlaneScale;
const FOG_CURVE_EXPONENT = graphicsFile.graphics[0]!.fogCurveExponent;

const registry = baseRegistry();
const actorFigureFiles = stackActorFigureFiles(registry);
/** Only the figure's model rows, which the drawn body needs to lay out; held items draw their fallbacks. */
const figureModels = new Set(
  [...registry.figures.values()].flatMap(({ body, limbs }) => [
    body.model,
    ...Object.values(limbs).map(({ model }) => model),
  ]),
);
const withoutItemModels = {
  ...registry,
  models: new Map([...registry.models].filter(([id]) => figureModels.has(id))),
};
// Node has no page to fetch model files from, so the library gets an empty pack and reports each model as missing.
vi.mock('@skelly/presentation/internal/render/models.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@skelly/presentation/internal/render/models.ts')>();
  class EmptyPackLibrary extends actual.ModelLibrary {
    constructor(...[content, report]: ConstructorParameters<typeof actual.ModelLibrary>) {
      super(content, report, {}, { modelLoadConcurrency: 1, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } });
    }
  }
  // biome-ignore lint/style/useNamingConvention: the mock replaces the class export by its name.
  return { ...actual, ModelLibrary: EmptyPackLibrary };
});
// The fake renderer has no GPU to bake the sky's reflection on, so the play view gets an environment that never bakes.
vi.mock('@skelly/presentation/internal/render/skyEnvironment.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@skelly/presentation/internal/render/skyEnvironment.ts')>()),
  createSkyEnvironment: () =>
    ({
      refresh: () => false,
      light: () => undefined,
      dispose: () => undefined,
    }) satisfies SkyEnvironment,
}));

const meshFixture = () => ({
  setLinearColors: vi.fn(),
  setPatterns: vi.fn(),
  setOcclusion: vi.fn(),
  revealVersion: 0,
  isRevealed: () => true,
  dispose: vi.fn(),
});

const syncActor = (view: ReturnType<typeof createPlayView>, camera: PerspectiveCamera) => {
  const eye = camera.position.toArray().map((axis) => axis / 0.5) as Vec3;
  view.updateCamera(
    {
      dt: 0,
      body: { pos: [eye[0], eye[1] - 3.24, eye[2]], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true },
      paused: false,
      noclip: false,
      yaw: camera.rotation.y,
      pitch: camera.rotation.x,
      stridePhase: 0,
      stance: 'standing',
      eye,
      sightImpaired: false,
    },
    { style: { opacity: '' } } as unknown as HTMLElement,
  );
};

const fixture = (physicalSolid: SolidAt = () => false) => {
  const inventory = new Inventory(withoutItemModels);
  const page = new EventTarget();
  const renderer = { toneMapping: 0, toneMappingExposure: 1 };
  const mood = {
    post: false,
    restore: vi.fn(),
    render: vi.fn((draw: () => void) => draw()),
    setPainDesaturation: vi.fn(),
    setDrugVignette: vi.fn(),
    setNightVision: vi.fn(),
    setNightVisionFlare: vi.fn(),
    setSky: vi.fn(),
  };
  const shadows = {
    restore: vi.fn(),
    attachTorches: vi.fn(),
    attachItems: vi.fn(),
    attachCrowd: vi.fn(),
    warmUp: vi.fn(() => Promise.resolve()),
  };
  const engine = {
    config: { ...makeConfig(73, 64, 0.5), actors: 'boxes' },
    registry: inventory.registry,
    renderer,
    materialPatches: new MaterialPatches(),
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    meshes: meshFixture(),
    mood,
    shadows,
    sky: {
      scene: new Scene(),
      light: new DirectionalLight(),
      ambient: new HemisphereLight(),
      camera: new PerspectiveCamera(),
      radiusM: 64,
      farPlaneScale: FAR_PLANE_SCALE,
      fogCurveExponent: FOG_CURVE_EXPONENT,
    },
    isOpaque: physicalSolid,
    entities: inventory.entities,
    simulationWorld: new World(),
    streamer: { maskLanded: vi.fn(), unmaskLanded: vi.fn() },
  } as unknown as Engine;
  const view = createPlayView(engine, inventory, vi.fn(), {
    models: productAssets.models,
    actorFigureFiles,
    ragdoll: ragdollConfig,
    page,
    physicalSolid,
    pointSolids: { isSolid: physicalSolid },
  });
  syncActor(view, engine.camera);
  return {
    engine,
    inventory,
    view,
    page,
    mood,
    shadows,
  };
};

const restingHands = {
  right: { offset: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 },
  left: { offset: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 },
};

const litBounds: Record<'doorway' | 'near-wall', SkyBounds> = {
  doorway: { min: [8, 1, 8], max: [23, 7, 25] },
  'near-wall': { min: [-10, 1, -10], max: [11, 7, 13] },
};

function populateDoorway(owner: ReturnType<typeof skyWorldFixture>): void {
  for (let y = 2; y < 6; y++) {
    for (let z = 15; z <= 17; z++) {
      owner.world.setBlock(8, y, z, 0);
    }
  }
  for (let x = -2; x <= 2; x++) {
    for (let z = 14; z <= 18; z++) {
      owner.world.setBlock(x, 0, z, owner.wall);
    }
  }
}

function populateNearWall(owner: ReturnType<typeof skyWorldFixture>): void {
  for (let x = -10; x <= 10; x++) {
    for (let y = 1; y < 7; y++) {
      for (let z = -10; z < 13; z++) {
        owner.world.setBlock(x, y, z, 0);
      }
    }
    for (let z = -10; z < 13; z++) {
      owner.world.setBlock(x, 0, z, owner.wall);
    }
    for (let z = 0; z < 13; z++) {
      owner.world.setBlock(x, 6, z, owner.wall);
    }
    for (let y = 1; y < 6; y++) {
      for (let z = -6; z <= -4; z++) {
        owner.world.setBlock(x, y, z, owner.wall);
      }
    }
  }
}

function litWorld(geometry: 'doorway' | 'near-wall', poweredLights: () => readonly PoweredLight[] = () => []) {
  const box = litBounds[geometry];
  const owner = skyWorldFixture([box]);
  if (geometry === 'doorway') {
    populateDoorway(owner);
  } else {
    populateNearWall(owner);
  }
  const pending: { input: SkySnapshot; receive: (result: SkyResult, ms: number) => void }[] = [];
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const cameraPosition: Vec3 = geometry === 'doorway' ? [0.25, 2.12, 8.25] : [0.25, 2.12, 0.25];
  const aim: Vec3 = geometry === 'doorway' ? [1, 0, 0] : [0, 0, -1];
  camera.position.set(...cameraPosition);
  camera.lookAt(camera.position.clone().add(new Vector3(...aim)));
  const materialPatches = new MaterialPatches();
  const sky = new Skylight(
    new SkyFields(owner, { bottom: 0, top: 31 }, [box]),
    {
      itemLights: itemLightSlots(claimed(registry.senses, 'player')!.light),
      blockSize: 0.5,
      viewRadiusM: 64,
      buildRadiusM: 64,
      unbuiltCap: graphicsTuningOf(owner.registry).unbuiltSkyCap,
      skyJobsInFlight: graphicsTuningOf(owner.registry).skyJobsInFlight,
    },
    {
      clock: () => 0,
      patches: materialPatches,
      submit: (input, receive) => {
        pending.push({ input, receive });
        return true;
      },
    },
  );
  const position = camera.position.toArray().map((axis) => axis / 0.5) as Vec3;
  sky.update(position);
  materialPatches.apply(scene);
  const job = pending.shift()!;
  job.receive(buildSkyResult(job.input), 0);
  sky.update(position);
  materialPatches.apply(scene);
  if (!(sky.inspect()[0]?.complete && sky.inspect()[0]?.current && sky.inspect()[0]?.resident)) {
    throw new Error('test skylight fixture did not become current and resident');
  }
  const inventory = new Inventory(withoutItemModels);
  const flashlight = inventory.create('flashlight');
  if (!inventory.add(flashlight, { kind: 'hand', side: 'left' })) {
    throw new Error('test flashlight could not be placed in the hand');
  }
  if (toggleLight(inventory.registry, flashlight, 0) !== undefined) {
    throw new Error('test flashlight could not be switched on');
  }
  const engine = {
    config: { ...makeConfig(73, 64, 0.5), actors: 'boxes' },
    registry: inventory.registry,
    scene,
    camera,
    sky: {
      scene,
      light: new DirectionalLight(),
      ambient: new HemisphereLight(),
      camera,
      radiusM: 64,
      farPlaneScale: FAR_PLANE_SCALE,
      fogCurveExponent: FOG_CURVE_EXPONENT,
    },
    skylight: sky,
    entities: inventory.entities,
    simulationWorld: new World(),
    streamer: { maskLanded: vi.fn(), unmaskLanded: vi.fn() },
    materialPatches,
    renderer: { toneMapping: 0, toneMappingExposure: 1 },
    meshes: meshFixture(),
    mood: {
      post: false,
      restore: vi.fn(),
      render: vi.fn((draw: () => void) => draw()),
      setPainDesaturation: vi.fn(),
      setDrugVignette: vi.fn(),
      setNightVision: vi.fn(),
      setNightVisionFlare: vi.fn(),
      setSky: vi.fn(),
    },
    shadows: {
      torchOn: true,
      restore: vi.fn(),
      attachTorches: vi.fn(),
      attachItems: vi.fn(),
      attachCrowd: vi.fn(),
      warmUp: vi.fn(() => Promise.resolve()),
    },
  } as unknown as Engine;
  const view = createPlayView(engine, inventory, vi.fn(), {
    models: productAssets.models,
    actorFigureFiles,
    ragdoll: ragdollConfig,
    page: new EventTarget(),
    poweredLights,
    physicalSolid: owner.knownOpaque,
    pointSolids: { isSolid: owner.knownOpaque },
  });
  const daylight = skyAt(12, BASE_DAY_CYCLE);
  const updateFrame = () => {
    syncActor(view, camera);
    view.updateHeld(0, restingHands, flashlight);
    view.prepareLighting(daylight, realTimestamp(0));
    view.updateHeld(0, restingHands, flashlight);
  };
  updateFrame();
  if (!view.playerMeshes.lensOf(flashlight, new Vector3()) || view.flashlight.light.intensity <= 0) {
    throw new Error('test flashlight did not emit a held beam');
  }
  return {
    owner,
    engine,
    inventory,
    flashlight,
    view,
    sky,
    daylight,
    updateFrame,
    cleanup: () => {
      view.dispose();
      sky.dispose();
    },
  };
}

it('renders a hand beam and a worn beam together while both contribute to actor sight', () => {
  const { inventory, view, engine } = fixture();
  const hand = inventory.create('flashlight');
  const worn = inventory.create('headlamp');
  expect(inventory.add(hand, { kind: 'hand', side: 'left' })).toBe(true);
  expect(inventory.add(worn, { kind: 'worn' })).toBe(true);
  expect(toggleLight(inventory.registry, hand)).toBeUndefined();
  expect(toggleLight(inventory.registry, worn)).toBeUndefined();

  view.updateHeld(0, restingHands, hand);
  const sources = inventoryLightSources(inventory, [0, 0, 0], 1.6);
  expect(sources.map((source) => source.seenFrom).sort((a, b) => a - b)).toEqual(
    [hand, worn].map((item) => inventory.registry.items.get(item.type)!.light!.seenFrom).sort((a, b) => a - b),
  );
  expect(sources.every((source) => source.carried)).toBe(true);
  const beams = engine.scene.children.filter((child) => child.type === 'SpotLight') as import('three').SpotLight[];
  expect(beams.filter((light) => light.intensity > 0)).toHaveLength(2);

  expect(toggleLight(inventory.registry, hand)).toBeUndefined();
  view.updateHeld(0, restingHands, hand);
  expect(inventoryLightSources(inventory, [0, 0, 0], 1.6)).toHaveLength(1);
  expect(beams.filter((light) => light.intensity > 0)).toHaveLength(1);
  view.dispose();
});

/** Records nothing: the hand scene's own draw sets its lights and patches before it reaches the renderer. */
const STUB_RENDERER = { autoClear: true, render: () => undefined } as unknown as WebGLRenderer;

const RECEIVER_SCALE = /getSpotLightInfo\([^;]+\);\s*directLight.color \*= ([^;]+);/;
// Other point-light patches can insert code before the fixture-only attenuation block.
const FIXTURE_RECEIVER_SCALE = new RegExp(
  String.raw`if \(${POINT_SLOT} >= \d+\) \{\s*directLight.color \*= ([^;]*\breceiverSkyFade\b[^;]*);`,
);

/** A spot just off the surface the camera looks at, which sees less sky than the camera does. */
function shadedSpot(f: ReturnType<typeof litWorld>): Vec3 {
  const sunlit = f.engine.camera.position.toArray() as Vec3;
  const direction = f.engine.camera.getWorldDirection(new Vector3()).toArray() as Vec3;
  const hit = raycast(
    sunlit.map((axis) => axis / 0.5) as Vec3,
    direction,
    f.view.flashlight.light.distance / 0.5,
    f.owner.knownOpaque,
  );
  if (!hit) {
    throw new Error('test camera does not face a surface');
  }
  return new Vector3(...sunlit)
    .addScaledVector(new Vector3(...direction), hit.distance * 0.5)
    .addScaledVector(new Vector3(...hit.normal), 0.25)
    .toArray() as Vec3;
}

function receiverLighting(f: ReturnType<typeof litWorld>, target: Vec3, patched = RECEIVER_SCALE) {
  const material = new MeshLambertMaterial();
  const geometry = new BoxGeometry();
  const mesh = new Mesh(geometry, material);
  f.engine.scene.add(mesh);
  f.sky.update(f.engine.camera.position.toArray().map((axis) => axis / 0.5) as Vec3);
  f.engine.materialPatches.apply(f.engine.scene);
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
  };
  material.onBeforeCompile(shader as never, null as never);
  try {
    const expression = patched.exec(shader.fragmentShader)?.[1];
    if (!expression) {
      throw new Error('Skylight did not patch receiver attenuation');
    }
    // Execute the emitted scalar GLSL with the CPU sample of the same published field.
    const scale = Number(
      runInNewContext(expression.replaceAll('float(', 'Number(').replaceAll('pow(', 'Math.pow('), {
        uSkyDaylight: shader.uniforms.uSkyDaylight!.value,
        receiverSkyVisibility: f.sky.at(target),
        receiverSkyFade: f.sky.at(target, 'unfurnished'),
      }),
    );
    return { scale, shader: shader.fragmentShader };
  } finally {
    f.engine.scene.remove(mesh);
    geometry.dispose();
    material.dispose();
  }
}

describe('play presentation ownership', () => {
  it('routes one held draw through Mood with renderer, camera, and sky', async () => {
    const { engine, view, mood, shadows } = fixture();
    const draw = vi.spyOn(view.held, 'render').mockImplementation(() => undefined);
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(20).mockReturnValueOnce(25);
    expect(view.render()).toBe(5);
    expect(mood.render).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledExactlyOnceWith(engine.renderer, engine.camera, engine.sky);
    clock.mockRestore();
    await view.warmUp();
    expect(shadows.warmUp).toHaveBeenCalledExactlyOnceWith(engine.mood, [
      { scene: engine.scene, camera: engine.camera },
      view.held.warmUpTarget,
    ]);
    view.dispose();
  });

  it('does not revive an expired hit recoil when a disabled block follows', () => {
    const { view } = fixture();
    const update = vi.spyOn(view.held, 'update').mockImplementation(() => undefined);
    const recoilNow = (dt: number) => {
      view.updateHeld(dt, restingHands, undefined);
      return update.mock.lastCall![2];
    };
    view.recoil(12);
    expect(recoilNow(0)).toBeGreaterThan(0);
    expect(recoilNow(10)).toBe(0);
    view.block({ strength: 0, realSeconds: 0.5, rise: 0, riseRealSeconds: 0.5 });
    expect(recoilNow(0)).toBe(0);
    view.block({ strength: 0.1, realSeconds: 0.5, rise: 0, riseRealSeconds: 0.5 });
    expect(recoilNow(0)).toBeLessThanOrEqual(0.1);
    view.dispose();
  });

  it('raises the arms when a block deflects a hit and lets them settle once the rise ends', () => {
    const { view } = fixture();
    const update = vi.spyOn(view.held, 'update').mockImplementation(() => undefined);
    const liftNow = (dt: number) => {
      view.updateHeld(dt, restingHands, undefined);
      return update.mock.lastCall![3]?.lift;
    };
    expect(liftNow(0)).toBe(0);
    view.block({ strength: 0.5, realSeconds: 0.05, rise: 0.02, riseRealSeconds: 0.4 });
    expect(liftNow(0.1)).toBeGreaterThan(0);
    expect(liftNow(10)).toBe(0);
    expect(liftNow(0.1)).toBe(0);
    view.dispose();
  });

  it('warms the main and hand scenes up with every patch a frame installs, so the first frame recompiles nothing', async () => {
    const f = litWorld('doorway');
    try {
      const world = new MeshLambertMaterial();
      const held = new MeshLambertMaterial();
      f.engine.scene.add(new Mesh(new BoxGeometry(), world));
      f.view.held.attach(new Mesh(new BoxGeometry(), held));
      await f.view.warmUp();
      const programs = () => [world, held].map((material) => [material.customProgramCacheKey(), material.version]);
      const warmed = programs();
      f.engine.materialPatches.apply(f.engine.scene);
      f.view.held.render(STUB_RENDERER, f.engine.camera, f.engine.sky);
      expect(programs()).toEqual(warmed);
    } finally {
      f.cleanup();
    }
  });

  it("keys the hand scene's lit programs as the world's, so held pieces compile none of their own", () => {
    const f = litWorld('doorway');
    try {
      const { scene, sky, camera } = f.engine;
      // As `createEngine` places them; the fixture's world scene holds only the play view's own lights.
      scene.add(sky.light, sky.ambient);
      // three's own light state, which with the scene's fog keys every lit program's lighting.
      const programLayout = (of: Scene) => {
        const lights: Light[] = [];
        of.traverseVisible((object) => {
          if (object instanceof Light) {
            lights.push(object);
          }
        });
        const state = new WebGLLights({ has: () => false } as unknown as WebGLExtensions);
        state.setup(lights);
        return { ...state.state.hash, fog: of.fog && ('isFogExp2' in of.fog ? 'exp2' : 'linear') };
      };
      const { flashlight, lightPool, held } = f.view;
      for (const casting of [false, true]) {
        // As `Shadows` sets them: the sun and the beams follow their settings, and item lamps always cast.
        sky.light.castShadow = casting;
        for (const beam of flashlight.lights) {
          beam.castShadow = casting;
        }
        for (const lamp of lightPool.lights.slice(0, lightPool.itemSlots)) {
          lamp.castShadow = true;
        }
        lightPool.shareItemShadows();
        held.render(STUB_RENDERER, camera, sky);
        expect(programLayout(held.warmUpTarget.scene)).toEqual(programLayout(scene));
      }
    } finally {
      f.cleanup();
    }
  });

  it("lights a held piece by the world's per-surface sky exposure alone, as the same piece in the world", () => {
    let fixtureBlock: Vec3 = [0, 0, 0];
    const f = litWorld('doorway', () => [{ pos: fixtureBlock, color: '#ffffff', intensity: 10, radius: 8 }]);
    try {
      const sunlit = f.engine.camera.position.toArray() as Vec3;
      const shaded = shadedSpot(f);
      fixtureBlock = shaded.map((axis, i) => axis / 0.5 + (i === 1 ? 1 : 0)) as Vec3;
      // The camera's sky exposure scales the ambient light where it is below 1, and its daylight scale the fixture
      // light where that is below 1; without both the test would pass vacuously.
      expect(f.sky.at(shaded)).toBeLessThan(1);
      expect(flashlightDaylightScale(f.daylight, f.sky.at(sunlit))).toBeLessThan(1);
      const world = new MeshLambertMaterial();
      const held = new MeshLambertMaterial();
      f.engine.scene.add(new Mesh(new BoxGeometry(), world));
      f.view.held.attach(new Mesh(new BoxGeometry(), held));
      const { scene: hand } = f.view.held.warmUpTarget;
      const handAmbient = hand.children.find((child) => child instanceof HemisphereLight)!;
      const fixtures = (lights: readonly PointLight[]) =>
        lights.slice(f.view.lightPool.itemSlots).map((light) => light.intensity);
      for (const at of [sunlit, shaded]) {
        f.engine.camera.position.set(...at);
        f.updateFrame();
        f.engine.materialPatches.apply(f.engine.scene);
        f.view.held.render(STUB_RENDERER, f.engine.camera, f.engine.sky);

        expect(held.customProgramCacheKey()).toBe(world.customProgramCacheKey());
        expect(handAmbient.intensity).toBe(f.engine.sky.ambient.intensity);
        const worldFixtures = fixtures(f.view.lightPool.lights);
        expect(worldFixtures.some((intensity) => intensity > 0)).toBe(true);
        expect(fixtures(hand.children.filter((child) => child instanceof PointLight))).toEqual(worldFixtures);
      }
    } finally {
      f.cleanup();
    }
  });

  it('gives a dark receiver useful beam strength even with a sunlit camera', () => {
    const f = litWorld('doorway');
    try {
      const cameraPosition = f.engine.camera.position.toArray() as Vec3;
      const direction = f.engine.camera.getWorldDirection(new Vector3()).toArray() as Vec3;
      const hit = raycast(
        cameraPosition.map((axis) => axis / 0.5) as Vec3,
        direction,
        f.view.flashlight.light.distance / 0.5,
        f.owner.knownOpaque,
      );
      expect(hit).toBeDefined();
      expect(hit!.distance * 0.5).toBeLessThan(f.view.flashlight.light.distance);
      const face = new Vector3(...cameraPosition).addScaledVector(new Vector3(...direction), hit!.distance * 0.5);
      const target = face.addScaledVector(new Vector3(...hit!.normal), 0.25).toArray() as Vec3;
      expect(f.sky.at(cameraPosition)).toBe(1);
      expect(f.owner.knownOpaque(...(target.map((axis) => Math.floor(axis / 0.5)) as Vec3))).toBe(false);
      expect(f.sky.at(target)).toBeLessThan(f.sky.at(cameraPosition));
      const receiver = receiverLighting(f, target);
      expect(receiver.shader).toContain('vec2 receiverSky = skyVisibility(receiverSkyUnbuilt);');
      expect(receiver.shader).toContain('float receiverSkyVisibility = receiverSky.x;');
      expect(receiver.shader).toContain('float receiverSkyFade = receiverSky.y;');
      expect(receiver.shader).toContain('irradiance *= receiverSkyVisibility;');
      expect(f.view.flashlight.daylightScale * receiver.scale).toBeGreaterThan(
        flashlightDaylightScale(f.daylight) * 10,
      );
    } finally {
      f.cleanup();
    }
  });

  it('keeps beam output stable when aim crosses a sunlit doorway edge', () => {
    const f = litWorld('doorway');
    try {
      const glowstick = f.inventory.create('glowstick');
      expect(f.inventory.add(glowstick, { kind: 'hand', side: 'right' })).toBe(true);
      expect(toggleLight(f.inventory.registry, glowstick, 0)).toBeUndefined();
      f.engine.camera.position.set(0.25, 2.12, 8.25);
      expect(
        f.owner.knownOpaque(...(f.engine.camera.position.toArray().map((axis) => Math.floor(axis / 0.5)) as Vec3)),
      ).toBe(false);
      f.engine.camera.lookAt(f.engine.camera.position.clone().add(new Vector3(1, 0, 0)));
      f.updateFrame();
      const aimAt = (targetPoint: Vec3) => {
        f.engine.camera.lookAt(new Vector3(...targetPoint));
        f.updateFrame();
        const direction = f.engine.camera.getWorldDirection(new Vector3()).toArray() as Vec3;
        const hit = raycast(
          f.view.flashlight.light.position.toArray().map((axis) => axis / 0.5) as Vec3,
          direction,
          f.view.flashlight.light.distance / 0.5,
          f.owner.knownOpaque,
        );
        expect(hit).toBeDefined();
        const target = f.view.flashlight.light.position
          .clone()
          .addScaledVector(new Vector3(...direction), hit!.distance * 0.5)
          .addScaledVector(new Vector3(...hit!.normal), 0.005)
          .toArray() as Vec3;
        return {
          scale: f.view.flashlight.daylightScale,
          targetVisibility: f.sky.at(target),
          pointLights: f.view.lightPool.lights.filter((light) => light.intensity > 0).map((light) => light.intensity),
        };
      };
      const first = aimAt([11, 2.12, 8.25]);
      const second = aimAt([11, 2.12, 11]);
      expect(first.targetVisibility).not.toBe(second.targetVisibility);
      expect(second.scale).toBeCloseTo(first.scale);

      expect(first.pointLights).toHaveLength(1);
      expect(second.pointLights).toEqual(first.pointLights);
    } finally {
      f.cleanup();
    }
  });

  it("keeps a ceiling fixture's light on a fixed surface unchanged when only the camera moves", () => {
    let fixtureBlock: Vec3 = [0, 0, 0];
    const f = litWorld('doorway', () => [{ pos: fixtureBlock, color: '#ffffff', intensity: 10, radius: 8 }]);
    try {
      const sunlit = f.engine.camera.position.toArray() as Vec3;
      const shaded = shadedSpot(f);
      // The fixture hangs just above the receiving spot, which is also where the camera moves to.
      fixtureBlock = shaded.map((axis, i) => axis / 0.5 + (i === 1 ? 1 : 0)) as Vec3;
      const target = shaded;
      // Without a daylight difference between the two camera spots, the test would pass vacuously.
      const cameraScale = (at: Vec3) => flashlightDaylightScale(f.daylight, f.sky.at(at));
      expect(cameraScale(shaded) / cameraScale(sunlit)).toBeGreaterThan(2);
      const fixtureOnTarget = () => {
        f.updateFrame();
        const slots = f.view.lightPool.lights.slice(f.view.lightPool.itemSlots).filter((light) => light.intensity > 0);
        expect(slots).toHaveLength(1);
        return slots[0]!.intensity * receiverLighting(f, target, FIXTURE_RECEIVER_SCALE).scale;
      };
      const fromSunlit = fixtureOnTarget();
      f.engine.camera.position.set(...shaded);
      const fromShaded = fixtureOnTarget();
      expect(fromSunlit).toBeGreaterThan(0);
      expect(fromShaded / fromSunlit).toBeCloseTo(1);
    } finally {
      f.cleanup();
    }
  });

  it('does not suppress an oil lamp at the source when its holder sees daylight', () => {
    const f = litWorld('doorway');
    try {
      const lamp = f.inventory.create('oil_lamp');
      expect(f.inventory.add(lamp, { kind: 'hand', side: 'right' })).toBe(true);
      expect(toggleLight(f.inventory.registry, lamp, 0)).toBeUndefined();
      f.updateFrame();
      const [light] = f.view.lightPool.lights.filter((source) => source.intensity > 0);
      expect(f.sky.at(f.engine.camera.position.toArray() as Vec3)).toBe(1);
      expect(light!.intensity).toBe(f.inventory.registry.items.get(lamp.type)!.light!.intensity);
    } finally {
      f.cleanup();
    }
  });

  it('suppresses beam strength on a sunlit receiver even with a shaded camera', () => {
    const f = litWorld('near-wall');
    try {
      const cameraPosition = f.engine.camera.position.toArray() as Vec3;
      const direction = f.engine.camera.getWorldDirection(new Vector3()).toArray() as Vec3;
      const hit = raycast(
        cameraPosition.map((axis) => axis / 0.5) as Vec3,
        direction,
        f.view.flashlight.light.distance / 0.5,
        f.owner.knownOpaque,
      );
      expect(hit).toBeDefined();
      expect(hit!.distance * 0.5).toBeLessThan(f.view.flashlight.light.distance);
      const face = new Vector3(...cameraPosition).addScaledVector(new Vector3(...direction), hit!.distance * 0.5);
      const target = face.addScaledVector(new Vector3(...hit!.normal), 0.25).toArray() as Vec3;
      expect(f.sky.at(cameraPosition)).toBeLessThan(1);
      expect(f.owner.knownOpaque(...(target.map((axis) => Math.floor(axis / 0.5)) as Vec3))).toBe(false);
      expect(f.sky.at(target)).toBe(1);
      expect(f.view.flashlight.daylightScale * receiverLighting(f, target).scale).toBeLessThan(
        flashlightDaylightScale(f.daylight, f.sky.at(cameraPosition)),
      );
    } finally {
      f.cleanup();
    }
  });

  it('skips drawing and shadow warmup without renderer resources', async () => {
    const inventory = new Inventory(withoutItemModels);
    const engine = {
      config: { ...makeConfig(73, 64, 0.5), actors: 'boxes' },
      registry: inventory.registry,
      materialPatches: new MaterialPatches(),
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      meshes: meshFixture(),
      entities: inventory.entities,
      simulationWorld: new World(),
      streamer: { maskLanded: vi.fn(), unmaskLanded: vi.fn() },
      sky: {},
    } as unknown as Engine;
    const view = createPlayView(engine, inventory, vi.fn(), {
      models: productAssets.models,
      actorFigureFiles,
      ragdoll: ragdollConfig,
      page: new EventTarget(),
      physicalSolid: () => false,
      pointSolids: { isSolid: () => false },
    });

    expect(view.pictures).toBeUndefined();
    expect(view.render()).toBeNull();
    await expect(view.warmUp()).resolves.toBeUndefined();
    view.dispose();
  });

  it('releases owned pictures, pile and case instances on pagehide and keeps the terrain the page plays on with', () => {
    const { page, view, engine } = fixture();
    const pictures = vi.spyOn(view.pictures!, 'dispose');
    const piles = vi.spyOn(view.piles, 'dispose');
    const cases = vi.spyOn(view.caseEffects, 'dispose');
    expect(piles).not.toHaveBeenCalled();
    expect(cases).not.toHaveBeenCalled();
    page.dispatchEvent(new Event('pagehide'));
    expect(pictures).toHaveBeenCalledTimes(1);
    expect(piles).toHaveBeenCalledTimes(1);
    expect(cases).toHaveBeenCalledTimes(1);
    expect(engine.meshes.dispose).not.toHaveBeenCalled();
  });

  it('passes stride, stance and ADS posture to the body without rolling the camera', () => {
    const { view, engine } = fixture();
    const ads = { side: 'right' as const, model: registry.models.get(registry.items.get('rifle_assault')!.model!)! };
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, -1], halfWidth: 0.6, height: 3.6, onGround: true };
    const sync = vi.spyOn(view.playerMeshes, 'sync');
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    view.updateCamera(
      {
        dt: 0.1,
        body,
        paused: false,
        noclip: false,
        yaw: 0,
        pitch: 0,
        stridePhase: 0.25,
        stance: 'prone',
        ads,
        eye: [2, 4.24, 6],
        sightImpaired: false,
      },
      damage,
    );
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ gaitPhase: Math.PI / 2, stance: 'prone', ads }));
    expect(engine.camera.rotation.z).toBeCloseTo(0);
    view.dispose();
  });

  it('moves the live prone ADS camera onto the sight line within the budget unless a wall blocks it', () => {
    const ads = { side: 'right' as const, model: registry.models.get(registry.items.get('rifle_assault')!.model!)! };
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const eye: Vec3 = [2, 4.24, 6];
    const displacement = (isSolid: Engine['isSolid']) => {
      const { engine, view } = fixture(isSolid);
      view.updateCamera(
        {
          dt: 0.1,
          body,
          paused: false,
          noclip: false,
          yaw: 0,
          pitch: 0,
          stridePhase: 0,
          stance: 'prone',
          ads,
          eye,
          sightImpaired: false,
        },
        damage,
      );
      const { position } = engine.camera;
      view.dispose();
      return Math.hypot(position.x - eye[0] * scale, position.y - eye[1] * scale, position.z - eye[2] * scale);
    };
    const scale = fixture().engine.config.scale.blockSize;
    const limit = registry.figures.get('player')!.aimPose.ads.cameraOffsetLimitMetres;
    const free = displacement(() => false);
    expect(free).toBeGreaterThan(0);
    expect(free).toBeLessThanOrEqual(limit + 1e-9);
    expect(displacement(() => true)).toBeLessThan(free);
  });

  it.each([
    ['a very wide screen, where the height limits the picture', 4],
    ['a narrow screen', 0.6],
  ])('draws the world once through an instrument, its field filling the housing’s opening, on %s', (_name, aspect) => {
    const { engine, view, mood } = fixture();
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const field = { horizontalDegrees: 70, verticalDegrees: 30 };
    const [across, up] = [field.horizontalDegrees, field.verticalDegrees].map((degrees) =>
      Math.tan((degrees / 2) * (Math.PI / 180)),
    ) as [number, number];
    const frame = {
      dt: 0.1,
      body: { pos: [2, 1, 6] as Vec3, vel: [0, 0, 0] as Vec3, halfWidth: 0.6, height: 3.6, onGround: true },
      paused: false,
      noclip: false,
      yaw: 0,
      pitch: 0,
      stridePhase: 0,
      stance: 'standing' as const,
      eye: [2, 4.24, 6] as Vec3,
      sightImpaired: false,
    };
    const own = engine.camera.fov;
    engine.camera.aspect = aspect;
    engine.camera.updateProjectionMatrix();
    const opening = new Map<string, number>();
    const housing = {
      hidden: true,
      style: { setProperty: (name: string, value: string) => opening.set(name, Number.parseFloat(value) / 100) },
    } as unknown as HTMLElement;
    showInstrumentHousing(housing, field, aspect);

    view.updateCamera(
      { ...frame, detachedView: { position: [4, 5, 6], yaw: 0, pitch: 0, ownEyes: true, instrument: field } },
      damage,
    );
    mood.render.mockClear();
    view.render();

    expect(mood.render).toHaveBeenCalledTimes(1);
    expect(engine.camera.position.toArray()).toEqual([2, 2.5, 3]);
    // The field's own corner, one metre ahead, lands on the corner of what the housing leaves open. The screen runs
    // from -1 to 1 both ways, so an opening's share of it is also its corner's distance from the middle.
    engine.camera.updateMatrixWorld();
    const onScreen = new Vector3(across, up, -1).applyMatrix4(engine.camera.matrixWorld).project(engine.camera);
    const [width, height] = [opening.get('--picture-width')!, opening.get('--picture-height')!];
    expect(Math.max(width, height)).toBeLessThan(1);
    expect(onScreen.x).toBeCloseTo(width, 6);
    expect(onScreen.y).toBeCloseTo(height, 6);

    view.updateCamera(frame, damage);
    expect(engine.camera.fov).toBe(own);
    view.dispose();
  });

  it('switches the presentation to third person and restores first-person hands and camera', () => {
    const { engine, view } = fixture();
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const sync = vi.spyOn(view.playerMeshes, 'sync');
    const heldDraw = vi.spyOn(view.held, 'render').mockImplementation(() => undefined);
    const frame = {
      dt: 0.1,
      body,
      paused: false,
      noclip: false,
      yaw: 0,
      pitch: 0,
      stridePhase: 0,
      stance: 'standing' as const,
      eye: [2, 4.24, 6] as Vec3,
      sightImpaired: false,
    };

    view.updateCamera(frame, damage);
    view.render();
    const firstPersonRotation = engine.camera.rotation.clone();
    expect(heldDraw).toHaveBeenCalledTimes(1);

    view.updateCamera({ ...frame, thirdPerson: true }, damage);
    const thirdPersonPosition = engine.camera.position.clone();
    view.render();
    expect(thirdPersonPosition.toArray()).not.toEqual([1, 2.12, 3]);
    expect(sync).toHaveBeenLastCalledWith(expect.objectContaining({ thirdPerson: true }));
    expect(heldDraw).toHaveBeenCalledTimes(1);

    view.updateCamera(frame, damage);
    view.render();
    expect(engine.camera.position.toArray()).toEqual([1, 2.12, 3]);
    expect(engine.camera.rotation.equals(firstPersonRotation)).toBe(true);
    expect(sync).toHaveBeenLastCalledWith(expect.objectContaining({ thirdPerson: false }));
    expect(heldDraw).toHaveBeenCalledTimes(2);
    view.dispose();
  });

  it('poses the overlay and world held views from the camera of the frame they are posed in', () => {
    const { engine, view } = fixture();
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const overlay = view.held.warmUpTarget.scene.getObjectByName('held-items-view')!;
    const world = view.playerMeshes.group.getObjectByName('world-held-items')!;
    try {
      for (const [x, z, pitch, yaw] of [
        [2, 6, 0.3, -0.7],
        [-4, 9, -0.4, 1.2],
      ] as const) {
        view.poseFrame(
          {
            dt: 0.1,
            body: { pos: [x, 1, z], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true },
            paused: false,
            noclip: false,
            yaw,
            pitch,
            stridePhase: 0,
            stance: 'standing',
            eye: [x, 4.24, z],
            sightImpaired: false,
          },
          damage,
          { pose: restingHands, light: undefined, handling: { firearms: [] } },
        );
        for (const sample of [overlay, view.held.warmUpTarget.camera, world]) {
          expect(sample.getWorldPosition(new Vector3()).distanceTo(engine.camera.position)).toBeLessThan(1e-9);
          expect(sample.getWorldQuaternion(new Quaternion()).angleTo(engine.camera.quaternion)).toBeLessThan(1e-6);
        }
      }
    } finally {
      view.dispose();
    }
  });

  it('pulls the third-person camera short of a solid wall behind the player', () => {
    const { engine, view } = fixture((_x, _y, z) => z === 8);
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    view.updateCamera(
      {
        dt: 0.1,
        body,
        paused: false,
        noclip: false,
        yaw: 0,
        pitch: 0,
        stridePhase: 0,
        stance: 'standing' as const,
        eye: [2, 4.24, 6],
        thirdPerson: true,
        sightImpaired: false,
      },
      damage,
    );

    expect(engine.camera.position.z / 0.5).toBeGreaterThan(6);
    expect(engine.camera.position.z / 0.5).toBeLessThan(8);
    view.dispose();
  });

  it('starts orbit at the follow offset and applies orbit pitch', () => {
    const { engine, view } = fixture();
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const frame = {
      dt: 0.1,
      body,
      paused: false,
      noclip: false,
      yaw: 0,
      pitch: 0,
      stridePhase: 0,
      stance: 'standing' as const,
      eye: [2, 4.24, 6] as Vec3,
      thirdPerson: true,
      sightImpaired: false,
    };
    view.updateCamera(frame, damage);
    const followPosition = engine.camera.position.clone();
    const orbit = new ThirdPersonOrbit();
    orbit.begin(0);
    view.updateCamera({ ...frame, thirdPersonOrbit: orbit.angle(true)! }, damage);
    expect(engine.camera.position.toArray()).toEqual(followPosition.toArray());

    expect(orbit.rotate(0, -10_000, true)).toBe(true);
    const upwardAngle = orbit.angle(true);
    expect(upwardAngle?.pitch).toBeGreaterThan(0);
    view.updateCamera({ ...frame, thirdPersonOrbit: upwardAngle! }, damage);
    const cameraAtUpperLimit = engine.camera.position.clone();
    expect(cameraAtUpperLimit.y).toBeGreaterThan(followPosition.y);

    expect(orbit.rotate(0, 10, true)).toBe(true);
    view.updateCamera({ ...frame, thirdPersonOrbit: orbit.angle(true)! }, damage);
    expect(engine.camera.position.y).toBeLessThan(cameraAtUpperLimit.y);
    view.dispose();
  });

  it('pulls the orbit camera short of a solid wall', () => {
    const { engine, view } = fixture((x) => x === 4);
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    view.updateCamera(
      {
        dt: 0.1,
        body,
        paused: false,
        noclip: false,
        yaw: 0,
        pitch: 0,
        stridePhase: 0,
        stance: 'standing' as const,
        eye: [2, 4.24, 6],
        thirdPerson: true,
        thirdPersonOrbit: { yaw: Math.PI / 2, pitch: 0 },
        sightImpaired: false,
      },
      damage,
    );

    expect(engine.camera.position.x / 0.5).toBeGreaterThan(2);
    expect(engine.camera.position.x / 0.5).toBeLessThan(4);
    view.dispose();
  });

  it('projects block-space camera/player state without advancing the body', () => {
    const { engine, view } = fixture();
    const body: Body = { pos: [2, 1, 6], vel: [0, 0, 0], halfWidth: 0.6, height: 3.6, onGround: true };
    const before = structuredClone(body);
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    view.updateCamera(
      {
        dt: 0.1,
        body,
        paused: false,
        noclip: false,
        yaw: 0,
        pitch: 0,
        stridePhase: 0,
        stance: 'standing' as const,
        eye: [2, 4.24, 6],
        sightImpaired: false,
      },
      damage,
    );
    expect(engine.camera.position.toArray()).toEqual([1, 2.12, 3]);
    expect(body).toEqual(before);
    expect(damage.style.opacity).toBe('0');
    view.dispose();
  });

  it('passes night vision to the mood for the player and none for a spectator', () => {
    const { mood, view } = fixture();
    const { nightVision } = registry.items.get('night_vision_goggles')!.light!;
    expect(nightVision).toBeDefined();
    const damage = { style: { opacity: '' } } as unknown as HTMLElement;
    const frame = {
      dt: 0.1,
      body: { pos: [2, 1, 6] as Vec3, vel: [0, 0, 0] as Vec3, halfWidth: 0.6, height: 3.6, onGround: true },
      paused: false,
      noclip: false,
      yaw: 0,
      pitch: 0,
      stridePhase: 0,
      stance: 'standing' as const,
      eye: [2, 4.24, 6] as Vec3,
      sightImpaired: false,
      nightVision,
    };
    view.updateCamera(frame, damage);
    expect(mood.setNightVision).toHaveBeenLastCalledWith(nightVision);
    view.updateCamera({ ...frame, detachedView: { position: [2, 4, 6], yaw: 0, pitch: 0 } }, damage);
    expect(mood.setNightVision).toHaveBeenLastCalledWith(undefined);
    view.dispose();
  });

  it('launches the lever of a fuse lit before its pile has drawn the throwable', () => {
    const { inventory, view } = fixture();
    const lever = registry.models.get(registry.items.get('frag_grenade')!.model!)!.lever!;
    const uid = 7;
    const drawn = new Group();
    const leverMesh = new Mesh(new BoxGeometry(0.01, 0.08, 0.02), new MeshLambertMaterial());
    leverMesh.geometry.userData.piece = lever.piece;
    drawn.add(leverMesh);
    // A drop lights the fuse before the next frame's pile sync draws the grenade.
    let pileDrawn = false;
    vi.spyOn(view.piles, 'sync').mockImplementation(() => {
      pileDrawn = true;
    });
    vi.spyOn(view.piles, 'drawnModel').mockImplementation((id) => (pileDrawn && id === uid ? drawn : undefined));
    view.leverProps.lit(uid, lever);
    view.syncWorld({
      calendar: 0,
      time: 0,
      playerEye: [0, 0, 0],
      playerChest: [0, 0, 0],
      lastActorStep: 0,
      lastBackgroundStep: 0,
      dt: 0,
      entities: new BlockEntities(inventory.registry),
      actors: new MapEntityStore<Actor>(),
      acidGlobs: [],
      acidPuddles: [],
      castProjectiles: [],
      frozen: false,
      perceptionLabels: false,
      seatedVehicleId: undefined,
    });
    expect(view.leverProps.group.children.filter((holder) => holder.visible)).toHaveLength(1);
    view.dispose();
  });

  it("rests a shed lever on a parked vehicle's body instead of letting it fall through to the ground", () => {
    const parked = new Inventory(registry);
    const [blueprint] = [...registry.vehicleBlueprints.keys()];
    parked.registerVehicle({ placementKey: 'lever.parked', blueprint: blueprint!, origin: [0, 0, 0], facing: 'n' });
    const body = VehicleOccupancy.of(registry, parked.vehicles, 0.5);
    const { view } = fixture((x, y, z) => y < 0 || body.isSolid(x, y, z));
    const boxes = body.boxes();
    const middle = (axis: 0 | 2) =>
      (Math.min(...boxes.map((box) => box.min[axis])) + Math.max(...boxes.map((box) => box.max[axis]))) / 2;
    const lever = registry.models.get(registry.items.get('frag_grenade')!.model!)!.lever!;
    const drawn = new Group();
    const leverMesh = new Mesh(new BoxGeometry(0.01, 0.08, 0.02), new MeshLambertMaterial());
    leverMesh.geometry.userData.piece = lever.piece;
    drawn.add(leverMesh);
    // Shed just above the roof over the footprint's middle, so it can land nowhere but on the body or the ground.
    drawn.position.set(middle(0) * 0.5, (Math.max(...boxes.map((box) => box.max[1])) + 0.1) * 0.5, middle(2) * 0.5);
    view.leverProps.spawn(drawn, { ...lever, lifetimeRealSeconds: realSeconds(60) });
    const [holder] = view.leverProps.group.children.filter((child) => child.visible);
    for (let frame = 0; frame < 300; frame++) {
      view.leverProps.update(1 / 60);
    }
    expect(holder!.position.y).toBeGreaterThan(0);
    view.dispose();
  });
});
