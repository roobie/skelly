import { BindingRegistry, debugSpawnActorRow } from '@skelly/engine/input';
import type { Weather } from '@skelly/engine/sky';
import type { DebugHooks } from '@skelly/presentation/debug';
import { DebugGunPose } from '@skelly/presentation/internal/presentation/debugGunPose.ts';
import { TONE_MODES } from '@skelly/presentation/render';
import { NoToneMapping, type ToneMapping } from 'three';
import { describe, expect, it } from 'vitest';
import { actionsByGroup, DEBUG_GROUPS } from '../src/debug/groups.ts';
import { type Action, createDebugActions, dispatchDebugAction } from '../src/debug/index.ts';
import { LookControls } from '../src/debug/look.ts';
import { LOOK_KEYS } from '../src/debug/lookUrl.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { FakeMood } from './fakeMood.ts';
import { FakeShadows } from './fakeShadows.ts';
import { LOOK_FIXTURE, SUN_SHADOW_FIXTURE } from './lookFixture.ts';

const inputBindings = new BindingRegistry(INPUT_BINDINGS);

const fixtureActorTypes = [
  { id: 'fixture_roamer', name: 'Fixture roamer', authoredOnly: false },
  { id: 'shamblers', name: 'Fixture authored', authoredOnly: true },
];

interface FakeRenderer {
  toneMapping: ToneMapping;
  toneMappingExposure: number;
}
describe('debug action dispatch', () => {
  it('groups each action once and leaves content spawn entries menu-only when unbound', () => {
    const { actions } = makeActions();
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      if (fixtureActorTypes.some((type) => action.id === `debug.spawn-actor.${type.id}`)) {
        expect(action.key).toBe('');
        continue;
      }
      const binding = inputBindings.binding(action.id);
      expect(binding?.debug).toBe(true);
      expect(binding?.gate).toBeDefined();
      expect(action.key).toBe(inputBindings.label(action.id));
    }
    const grouped = actionsByGroup(actions).flatMap(({ actions: inGroup }) => inGroup);
    expect(grouped).toHaveLength(actions.length);
    expect(new Set(grouped.map(({ id }) => id)).size).toBe(actions.length);
  });
  it('gives the mannequin its own bound group, only when there is a mannequin', () => {
    const inGroup = (list: Action[]) => list.filter((action) => action.group === 'mannequin');
    expect(inGroup(makeActions().actions)).toHaveLength(0);
    const calls: string[] = [];
    const mannequin = {
      pose: { name: 'standing' },
      step: (delta: number) => calls.push(`step ${delta}`),
      place: () => calls.push('place'),
    };
    const { actions } = makeActions(1, mannequin);
    const owned = inGroup(actions);
    expect(owned.length).toBeGreaterThan(0);
    for (const action of owned) {
      expect(inputBindings.binding(action.id)).toMatchObject({ debug: true, gate: 'debug.gate' });
      expect(action.key).toBe(inputBindings.label(action.id));
      dispatchDebugAction(actions, action.id);
    }
    expect(calls).toContain('place');
    expect(calls.filter((call) => call.startsWith('step'))).toHaveLength(2);
  });
  it('routes replay registry actions to the existing export, restart and import controls', () => {
    const { actions, replayCalls } = makeActions();
    expect(dispatchDebugAction(actions, 'debug.input-replay-export')).toBe(true);
    expect(dispatchDebugAction(actions, 'debug.input-replay-restart')).toBe(true);
    expect(dispatchDebugAction(actions, 'debug.input-replay-import')).toBe(true);
    expect(replayCalls).toEqual(['export', 'restart', 'import']);
  });
  it('dispatches each exposed toggle to its owner, including the debug compression contract', () => {
    const { actions } = makeActions();
    const toggles = actions.filter((action) => action.state !== undefined);
    expect(toggles.length).toBeGreaterThan(0);
    for (const action of toggles) {
      const before = action.state!();
      expect(dispatchDebugAction(actions, action.id)).toBe(true);
      expect(action.state!()).toBe(!before);
      dispatchDebugAction(actions, action.id);
      expect(action.state!()).toBe(before);
    }
  });
  it('dispatches the tone and sun-shadow cycles through their derived values and wraps', () => {
    const { actions, look } = makeActions();
    const toneStart = TONE_MODES.findIndex(({ key }) => key === look.toneKey);
    const tones = TONE_MODES.map((_, index) => TONE_MODES[(toneStart + index + 1) % TONE_MODES.length]!.key);
    for (const tone of tones) {
      expect(dispatchDebugAction(actions, 'debug.tone-cycle')).toBe(true);
      expect(look.toneKey).toBe(tone);
    }

    const shadowDistances = SUN_SHADOW_FIXTURE.debugReachMetres;
    const shadowStart = shadowDistances.indexOf(look.shadowState.distance);
    expect(shadowStart).toBeGreaterThanOrEqual(0);
    const distances = shadowDistances.map(
      (_, index) => shadowDistances[(shadowStart + index + 1) % shadowDistances.length],
    );
    for (const distance of distances) {
      expect(dispatchDebugAction(actions, 'debug.shadow-distance-cycle')).toBe(true);
      expect(look.shadowState.distance).toBe(distance);
    }
  });
  it('steps look controls in opposite directions without pinning tuning or default values', () => {
    const { actions, look } = makeActions();
    const pairs = [
      ['debug.exposure-increase', 'debug.exposure-decrease', () => look.exposure],
      ['debug.grade-decrease', 'debug.grade-increase', () => -look.moodState.grade],
      ['debug.torch-increase', 'debug.torch-decrease', () => look.torch],
      ['debug.fog-increase', 'debug.fog-decrease', () => look.weatherState.fogginess],
      ['debug.bloom-clip-increase', 'debug.bloom-clip-decrease', () => look.bloomClip],
    ] as const;
    for (const [increase, decrease, value] of pairs) {
      const before = value();
      expect(dispatchDebugAction(actions, increase)).toBe(true);
      const raised = value();
      expect(raised).toBeGreaterThan(before);
      dispatchDebugAction(actions, increase, true);
      expect(value()).toBe(raised);
      dispatchDebugAction(actions, decrease);
      expect(value()).toBeLessThan(raised);
    }
  });
  it('forwards time-skip and spawn requests once and refuses unknown commands', () => {
    const { actions, skips, spawnCounts } = makeActions(25);
    for (const action of ['debug.skip-hour', 'debug.skip-long']) {
      expect(dispatchDebugAction(actions, action)).toBe(true);
      const count = skips.length;
      expect(skips.at(-1)).toBeGreaterThan(0);
      dispatchDebugAction(actions, action, true);
      expect(skips).toHaveLength(count);
    }
    dispatchDebugAction(actions, 'debug.spawn-actors');
    dispatchDebugAction(actions, 'debug.spawn-actors', true);
    expect(spawnCounts).toEqual([25]);
    expect(dispatchDebugAction(actions, 'fixture.unknown')).toBe(false);
  });
  it('offers and dispatches every supplied zombie type, including authored-only types', () => {
    const { actions, spawnRequests } = makeActions();
    for (const type of fixtureActorTypes) {
      const id = `debug.spawn-actor.${type.id}`;
      expect(actions.filter((action) => action.id === id)).toHaveLength(1);
      expect(dispatchDebugAction(actions, id)).toBe(true);
      expect(dispatchDebugAction(actions, id, true)).toBe(true);
    }
    expect(spawnRequests).toEqual(fixtureActorTypes.map((type) => ({ typeId: type.id, count: 1 })));
  });
  it('offers one spawn row per actor type in shipped content', () => {
    const shipped = [...baseRegistry().actors.values()];
    const { actions } = makeActions(1, undefined, shipped);
    const rows = shipped.map((type) => debugSpawnActorRow(type.id, type.name));
    for (const { id, description } of rows) {
      expect(actions.filter((action) => action.id === id).map(({ label }) => label)).toEqual([description]);
    }
    const spawnPrefix = debugSpawnActorRow('', '').id;
    expect(actions.filter((action) => action.id.startsWith(spawnPrefix))).toHaveLength(shipped.length);
  });
  it('catalogues the same URL parameters that the look owner accepts', () => {
    const { actions } = makeActions();
    const catalogued = new Set([
      ...actions.flatMap((action) => (action.param ? [paramName(action.param)] : [])),
      ...DEBUG_GROUPS.flatMap((def) =>
        (def.notes ?? []).flatMap((note) => (note.param ? [paramName(note.param)] : [])),
      ),
    ]);
    expect([...catalogued].sort()).toEqual(
      [...LOOK_KEYS, 'cam', 'interactionray', 'shadowredraws', 'actorposetrace'].sort(),
    );
  });
});

const makeActions = (
  shamblerCount = 1,
  mannequin?: DebugHooks['mannequin'],
  actorTypes: Iterable<{ id: string; name: string }> = fixtureActorTypes,
): {
  actions: Action[];
  spawnCounts: number[];
  spawnRequests: { typeId: string; count: number }[];
  skips: number[];
  look: LookControls;
  replayCalls: string[];
} => {
  const renderer: FakeRenderer = { toneMapping: NoToneMapping, toneMappingExposure: 1 };
  const skips: number[] = [];
  let linear = false;
  let patterns = true;
  let occlusion = true;
  const mood = new FakeMood();
  const weather: Weather = { ...BASE_DAY_CYCLE.weather.defaults };
  const shadows = new FakeShadows();
  const flashlight = { strength: 1 };
  const look = new LookControls(
    renderer,
    {
      get linearColorsOn() {
        return linear;
      },
      setLinearColors(on: boolean) {
        linear = on;
      },
      get patternsOn() {
        return patterns;
      },
      setPatterns(on: boolean) {
        patterns = on;
      },
      get occlusionOn() {
        return occlusion;
      },
      setOcclusion(on: boolean) {
        occlusion = on;
      },
    },
    mood,
    { defaults: LOOK_FIXTURE, sunShadow: SUN_SHADOW_FIXTURE, weather, shadows, flashlight },
  );
  const sim = {
    godMode: false,
    calendar: 19.5 * 3600,
    compression: {
      active: false,
      stop() {
        this.active = false;
      },
    },
    emit() {
      throw new Error('not exercised');
    },
    hurt() {
      throw new Error('not exercised');
    },
  };
  let reviewMapOpen = false;
  let spectatorCamera = false;
  let thirdPerson = false;
  let perceptionLabels = false;
  const gunPose = new DebugGunPose(true);
  const hooks = {
    sim,
    keyboard: { registry: inputBindings },
    reviewMap: {
      isOpen: () => reviewMapOpen,
      toggle: () => {
        reviewMapOpen = !reviewMapOpen;
      },
    },
    spectatorCamera: {
      enabled: () => spectatorCamera,
      toggle: () => {
        spectatorCamera = !spectatorCamera;
      },
      teleport: () => (spectatorCamera ? 'moved' : undefined),
    },
    thirdPerson: {
      enabled: () => thirdPerson,
      toggle: () => {
        thirdPerson = !thirdPerson;
      },
    },
    gunPose: {
      mode: () => gunPose.mode,
      toggle: (mode: Parameters<DebugGunPose['toggle']>[0]) => gunPose.toggle(mode),
    },
    mannequin,
    perceptionLabels: {
      enabled: () => perceptionLabels,
      toggle: () => {
        perceptionLabels = !perceptionLabels;
      },
    },
    emitTestNoise: () => true,
    compress() {
      sim.compression.active = true;
    },
    skipGameHours(hours: number) {
      skips.push(hours);
    },
  } as unknown as DebugHooks;
  const build = {
    on: false,
    toggle() {
      this.on = !this.on;
    },
  };
  const spawnMenu = { isOpen: false };
  let noclip = false;
  let aimEnabled = false;
  let frozen = false;
  let gameFrozen = false;
  let laserEnabled = true;
  let interactionRayEnabled = false;
  let shadowRedrawsShown = false;
  const spawnCounts: number[] = [];
  const spawnRequests: { typeId: string; count: number }[] = [];
  const replayCalls: string[] = [];
  const actions = createDebugActions({
    hooks,
    actorTypes,
    look,
    build,
    spawnMenu,
    toggleSpawn() {
      spawnMenu.isOpen = !spawnMenu.isOpen;
    },
    driveSpike: {
      takeNearestCar: async () => undefined,
      cycleSurface: () => undefined,
      stepRampRun: () => undefined,
      cycleModel: () => undefined,
      toggleRecording: () => undefined,
      togglePerfRecording: () => undefined,
      perfState: 'off',
      replay: async () => undefined,
      saveLap: () => undefined,
      loadLap: async () => undefined,
      surface: 'voxels',
      rampRunCells: 4,
      model: 'arcade',
      car: undefined,
      lapState: 'no lap',
    },
    takeApartTarget: () => 'no piece under the crosshair',
    isNoclip: () => noclip,
    toggleNoclip: () => {
      noclip = !noclip;
    },
    spawnUnawareShambler: () => undefined,
    shamblerCount: () => shamblerCount,
    spawnShambler(count) {
      spawnCounts.push(count);
    },
    spawnActor(typeId, count) {
      spawnRequests.push({ typeId, count });
    },
    isAimEnabled: () => aimEnabled,
    toggleAim: () => {
      aimEnabled = !aimEnabled;
    },
    isFrozen: () => frozen,
    toggleFrozen: () => {
      frozen = !frozen;
    },
    isGameFrozen: () => gameFrozen,
    toggleGameFrozen: () => {
      gameFrozen = !gameFrozen;
    },
    exportInputReplay: () => {
      replayCalls.push('export');
    },
    restartInputReplay: () => {
      replayCalls.push('restart');
    },
    chooseInputReplay: () => {
      replayCalls.push('import');
    },
    interactionRay: {
      enabled: () => interactionRayEnabled,
      toggle: () => {
        interactionRayEnabled = !interactionRayEnabled;
      },
    },
    shadowRedraws: {
      enabled: () => shadowRedrawsShown,
      toggle: () => {
        shadowRedrawsShown = !shadowRedrawsShown;
      },
      phase: () => undefined,
      cyclePhase: () => undefined,
    },
    impactLaser: {
      enabled: () => laserEnabled,
      toggle: () => {
        laserEnabled = !laserEnabled;
      },
    },
  });
  return { actions, spawnCounts, spawnRequests, skips, look, replayCalls };
};

const HINT_NAME_END = /[=:]/;

/** The bare name of a query `name=values` or hash `key:values` hint. */
const paramName = (param: string): string => param.split(HINT_NAME_END)[0]!;
