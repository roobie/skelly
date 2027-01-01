import { buildRegistry, type Registry } from '@skelly/engine/content';
import {
  clearPendingInputReplay,
  createReplayPlayStateBinding,
  debugSpawnActorRow,
  decodeInputReplay,
  encodeInputReplay,
  INPUT_REPLAY_MAX_BYTES,
  InputReplayDriver,
  InputReplayPlayer,
  InputReplayRecorder,
  joinInputReplayWindows,
  PlayerControls,
  pendingInputReplay,
  type ReplayAction,
  type ReplayActionPayload,
  type ReplayControlSample,
  type ReplayGeneratedColumn,
  type ReplayInputData,
  type ReplayStartState,
  stashInputReplay,
  withReplayExportGuard,
} from '@skelly/engine/input';
import { canonicalJsonBytes } from '@skelly/engine/internal/core/canonicalJson.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { pocketGroundItem, stowTarget, toHands } from '@skelly/engine/internal/core/options.ts';
import type { ActorSpawn, ColumnSource, Site } from '@skelly/engine/internal/core/site.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import type { BlockBox } from '@skelly/engine/internal/core/structure.ts';
import { gameTimeOfDay, simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { CastResult } from '@skelly/engine/internal/game/castCommit.ts';
import type { CommandRouterPorts } from '@skelly/engine/internal/game/commandRouter.ts';
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import {
  DEFAULT_REPLAY_START_STATE,
  INPUT_REPLAY_SCHEMA_VERSION,
  type ReplayColumnUpdate,
  replayStateFingerprint,
  restoreReplayStartState,
  rolloverInputReplayRecorder,
  sampleFromReplayFrame,
} from '@skelly/engine/internal/game/inputReplay.ts';
import { routeDominantUse, toggleWalking } from '@skelly/engine/internal/game/inputReplayActions.ts';
import { nextReplayInputSample } from '@skelly/engine/internal/game/inputReplayDriver.ts';
import { applyReplayLook } from '@skelly/engine/internal/game/inputReplayPlayer.ts';
import { type ReloadBinding, ReloadInput, reloadTarget } from '@skelly/engine/internal/game/reloadInput.ts';
import {
  applyReplayActionPayload,
  castCommitPayload,
  isReplayActionPayload,
} from '@skelly/engine/internal/game/replayCommands.ts';
import { type Item, SLING_SLOT } from '@skelly/engine/inventory';
import { encodeSave, type SaveSnapshot } from '@skelly/engine/save';
import {
  activeInputRecorder,
  activeTickInputRecorder,
  configFromUrl,
  createCommandRouter,
  createSession,
  createSimulationStepper,
  IDLE,
  type InputRecording,
  PHYSICS_RATE,
  recordFrameAdvance,
  recordStreamedColumnChange,
  restoreConfig,
  type SessionControls,
} from '@skelly/engine/session';
import {
  BACKGROUND_ACTOR_SLICE_COUNT,
  dominantSide,
  PlayerTickActions,
  practiceForNextLevel,
  realSeconds as realDuration,
} from '@skelly/engine/sim';
import { copyVehicleWorkPlacement, driverSeatOf, seatRoute } from '@skelly/engine/vehicles';
import { CHUNK, createTerrainEvaluator, type TerrainPlan, toChunk, type Vec3, World } from '@skelly/engine/world';
import { inputReplayStatus, restartInputRecording } from '@skelly/presentation/internal/presentation/play.ts';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { describe, expect, it, type MockInstance, vi } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistryWith, startupContent } from './baseRegistry.ts';
import { blockMaterialFixture, fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { makeAttemptLayout } from './fixtures/attemptPolicy.ts';
import { fixtureStart } from './fixtures/debugStarts.ts';
import { levelSite } from './fixtures/levelSite.ts';
import { FIXTURE_ABILITY, FIXTURE_WAND, fixtureMagicGrants, fixtureMagicSource } from './fixtures/magic.ts';
import { fixtureFood, foodFixtureRegistry } from './foodFixture.ts';
import { rifleAmmunition } from './rifleFixture.ts';
import {
  addFixtureColumn,
  advance,
  blockId,
  capture,
  contentLookup,
  createRuntime,
  fixtureActorColumn,
  fixtureColumns,
  fixtureSite,
  formatVersion,
  formatWorldOptions,
  registry,
  registryWithPlayerBodyTuning,
  removeFixtureColumn,
  scale,
} from './snapshotTestSupport.ts';

const INCOMPATIBLE_SAVE = /incompatible|version|identity/i;

const replaySample = {
  active: true,
  inputLocked: false,
  intent: {
    forward: 1,
    right: 0,
    jump: false,
    sprint: true,
    walk: false,
    useDominant: false,
    useDominantHeld: false,
    useOff: false,
  },
  yaw: 0.4,
  pitch: -0.2,
  headYaw: 0,
  headPitch: 0,
  freeLooking: false,
  walking: false,
  descending: false,
  worldReady: true,
} as const;

const castRegistry = baseRegistryWith([fixtureMagicSource()]);
const castContentLookup: typeof contentLookup = (...query) => lookupSaveContent(castRegistry, ...query);

const spawnId = (typeId: string): string => debugSpawnActorRow(typeId, typeId).id;
const ABSENT_ACTOR = 'fixture_absent_actor';

const encodeFixtureReplay = (startSave: Uint8Array, inputs: ReplayInputData): Uint8Array =>
  canonicalJsonBytes({
    magic: 'SKELLY_REPLAY',
    schemaVersion: INPUT_REPLAY_SCHEMA_VERSION,
    startState: inputs.startState ?? DEFAULT_REPLAY_START_STATE,
    endStateFingerprint: '0'.repeat(64),
    endSimTimestamp: 0,
    endCompression: 1,
    startSave: btoa(Array.from(startSave, (byte) => String.fromCharCode(byte)).join('')),
    frames: inputs.frames,
    actions: inputs.actions,
    generatedColumns: inputs.generatedColumns,
    columnChanges: inputs.columnChanges,
    advanceSteps: inputs.advanceSteps ?? [],
  });

const dispatchWalkToggle = (
  runtime: ReturnType<typeof createRuntime>,
  phase: 'down' | 'up',
  recorder?: InputReplayRecorder,
): void => {
  if (phase === 'down') {
    runtime.view.walk = toggleWalking(runtime.view.walk, recorder, 'play');
    runtime.view.intent.walk = runtime.view.walk;
  } else {
    recorder?.queueAction('movement.walk-toggle', phase, 'play');
  }
};

const applyCommand = (
  runtime: ReturnType<typeof createRuntime>,
  payload: ReplayActionPayload,
  throwItem?: (itemUid: number, hand: 'left' | 'right', distance: number) => void,
): import('@skelly/engine/text').ActionRefusal | undefined =>
  applyReplayActionPayload(payload, {
    inventory: runtime.inventory,
    queue: runtime.handling,
    quickbar: runtime.quickbar,
    operateVehiclePart: runtime.session.operateVehiclePart,
    enterSeat: runtime.session.seat.enter,
    moveSeat: runtime.session.seat.move,
    seatDoorway: (at, act) => {
      const outcome = act === 'leave' ? runtime.session.seat.leave(at) : runtime.session.seat.door(at);
      if (typeof outcome !== 'string') {
        return outcome.refusal;
      }
      return outcome === 'left' || outcome === 'operating' ? undefined : outcome;
    },
    craftTakeApartCell: () => undefined,
    cutCell: (cell) => runtime.session.cutCell(cell),
    search: (uid) => {
      const entity = runtime.entities.byUid(uid);
      return entity ? runtime.session.search(entity) : 'The container is no longer available';
    },
    work: (uid, operation) => runtime.session.crafting.act(uid, operation),
    loadConsumable: () => undefined,
    unloadConsumable: () => undefined,
    toHands: (uid, feet) => {
      const item = runtime.inventory.itemByUid(uid);
      return item ? toHands(runtime.inventory, runtime.handling, item, feet) : 'The item is no longer available';
    },
    pickup: (uid, mode, feet) => {
      const item = runtime.inventory.itemByUid(uid);
      if (!item) {
        return 'The item is no longer available';
      }
      if (mode === 'wield') {
        return toHands(runtime.inventory, runtime.handling, item, feet);
      }
      return pocketGroundItem(runtime.inventory, runtime.handling, item);
    },
    interact: () => {
      throw new Error('Furniture interaction is not implemented in the replay test harness');
    },
    lift: (uid) => runtime.session.liftFurniture(uid),
    useFurniture: () => undefined,
    fire: () => undefined,
    process: () => undefined,
    slide: (uid, way) => runtime.session.slideFurniture(uid, way),
    place: (pos) => runtime.session.placeFurniture(pos),
    turn: () => runtime.session.turnFurniture(),
    tip: () => runtime.session.tipFurniture(),
    clearDownedBody: (id, way) => runtime.session.clearDownedBody(id, way),
    craftStart: (recipeId, preference) => runtime.session.crafting.start(recipeId, preference),
    craftRepairEntity: (recipeId, entityUid, preference) =>
      runtime.session.crafting.repairEntity(recipeId, entityUid, preference),
    craftRepairCell: (recipeId, cell, expected, options) =>
      runtime.session.crafting.repairCell(recipeId, cell, expected, options),
    craftTakeApartEntity: (entityUid) => runtime.session.crafting.takeApartEntity(entityUid),
    craftServicePart: (request) => runtime.session.crafting.servicePart(request),
    craftContinue: () => {
      const uid = runtime.session.crafting.currentUid;
      return uid === undefined ? undefined : runtime.session.crafting.act(uid, 'continue');
    },
    craftStop: () => {
      runtime.sim.actions.stop();
    },
    wait: () => runtime.sim.actions.startWait(),
    setWakeGameHour: (gameHour) => {
      runtime.session.rest.wakeGameHour = gameHour;
    },
    cancelItemThrow: () => undefined,
    throwItem: (itemUid, hand, distance) => throwItem?.(itemUid, hand, distance),
    cancelCast: () => runtime.session.castCharge.cancel(),
    commitCast: (attempt) => {
      runtime.session.commitCast(attempt);
    },
  });

/**
 * Records `payload` as the use key does: a press and a release through the command router, whose gesture, standing in
 * for play's own, sends what the press resolved to. Returns what the router queued for this player tick.
 */
const pressUseKey = (
  runtime: ReturnType<typeof createRuntime>,
  recorder: InputReplayRecorder,
  context: SessionCommand['context'],
  payload: ReplayActionPayload,
): (() => void)[] => {
  const queued: (() => void)[] = [];
  const closed = () => false;
  const ignored = () => undefined;
  const router = createCommandRouter({
    registry,
    controls: new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: closed }),
    session: () => runtime.session,
    inventory: () => runtime.inventory,
    sim: () => runtime.sim,
    presentation: {
      spectatorAllows: () => true,
      locomotionPressed: ignored,
      debugCommand: closed,
      debugRelease: closed,
      hintCommand: closed,
      modal: { readingOpen: closed, mainMenuOpen: () => false, screenOpen: closed },
      refusal: (reason: string) => {
        throw new Error(`Source command ${payload.kind} refused: ${reason}`);
      },
    },
    worldReady: () => true,
    active: () => true,
    scale,
    replaying: closed,
    replaySample: ignored,
    recorder: () => recorder,
    inputContext: () => context,
    pendingPlayerTickActions: { enqueue: (apply: () => void) => queued.push(apply) },
    liveGestures: {
      interact: {
        keyDown: ignored,
        keyUp: () => {
          router.dispatchScreenCommand(payload);
        },
      },
    },
  } as unknown as CommandRouterPorts);
  router.dispatchInputCommand({ action: 'world.interact', phase: 'down', at: 0 });
  router.dispatchInputCommand({ action: 'world.interact', phase: 'up', at: 0 });
  return queued;
};

/** A command a recorded session sends at `tick`, by a press of the use key where `byKey`. */
interface SessionCommand {
  tick: number;
  context: 'inventory' | 'play' | 'seated' | 'driving';
  payload: ReplayActionPayload;
  byKey?: boolean;
}

/** Records `command` as play sends it; returns what applies it in this player tick. */
const sendCommand = (
  runtime: ReturnType<typeof createRuntime>,
  recorder: InputReplayRecorder,
  { context, payload, byKey }: SessionCommand,
): (() => void)[] => {
  if (byKey) {
    return pressUseKey(runtime, recorder, context, payload);
  }
  recorder.queueAction(payload.kind, 'down', context, { payload });
  return [
    () => {
      const reason = applyCommand(runtime, payload);
      if (reason) {
        throw new Error(`Source command ${payload.kind} refused: ${reason}`);
      }
    },
  ];
};

const applyColumnUpdates = (
  updates: readonly (readonly [number, number, boolean])[] | undefined,
  generatedColumns: Set<string>,
  recorder: InputReplayRecorder,
  simTiming: { readonly time: number; readonly compression: number },
): void => {
  for (const [cx, cz, isGenerated] of updates ?? []) {
    const key = `${cx},${cz}`;
    if (isGenerated) {
      generatedColumns.add(key);
    } else {
      generatedColumns.delete(key);
    }
    recorder.queueColumnChange({
      cx,
      cz,
      generated: isGenerated,
      simTimestamp: simTiming.time,
      simCompression: simTiming.compression,
    });
  }
};

const generatedColumnsReady = (generated: ReadonlySet<string>, x: number, z: number): boolean => {
  const cx = toChunk(Math.floor(x));
  const cz = toChunk(Math.floor(z));
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!generated.has(`${cx + dx},${cz + dz}`)) {
        return false;
      }
    }
  }
  return true;
};

const recordActiveSession = (
  start: Readonly<SaveSnapshot>,
  recorder: InputReplayRecorder,
  options: {
    ready?: (x: number, z: number) => boolean;
    columns?: {
      initial: readonly ReplayGeneratedColumn[];
      updatesAtTick: (tick: number) => readonly (readonly [number, number, boolean])[];
    };
    initialColumns?: readonly ReplayGeneratedColumn[];
    initialColumnSite?: Site;
    commands?: readonly SessionCommand[];
    frameDts?: number[];
    recordedTicks?: number;
    forward?: number;
    useDominantAtTick?: number;
    useDominant?: (runtime: ReturnType<typeof createRuntime>) => void;
  } = {},
) => {
  const {
    ready,
    columns,
    commands = [],
    frameDts = [1 / 90, 1 / 60, 1 / 120],
    recordedTicks = 96,
    forward = 1,
    useDominant = () => undefined,
  } = options;
  const generatedColumns = new Set(columns?.initial.map(([cx, cz]) => `${cx},${cz}`) ?? []);
  let source!: ReturnType<typeof createRuntime>;
  source = createRuntime(
    start,
    false,
    options.initialColumns?.map(([cx, cz]) => [cx, cz] as [number, number]),
    {
      ...(ready ? { ready } : {}),
      ...(columns
        ? {
            actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
          }
        : {}),
      useDominant: () => useDominant(source),
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        const due: (() => void)[] = [];
        while (commands[nextCommand]?.tick === recorder.tickCount) {
          due.push(...sendCommand(source, recorder, commands[nextCommand]!));
          nextCommand += 1;
        }
        recorder.recordTick(live, compression);
        const updates = columns?.updatesAtTick(recorder.tickCount) ?? [];
        applyColumnUpdates(updates, generatedColumns, recorder, {
          time: source.sim.time,
          compression: source.sim.lastFrameCompression,
        });
        for (const [cx, cz, generated] of updates) {
          if (generated) {
            addFixtureColumn(source, cx, cz);
            source.session.onColumn(cx, cz, options.initialColumnSite ?? fixtureSite);
          } else {
            removeFixtureColumn(source, cx, cz);
            source.session.onColumnUnload(cx, cz);
          }
        }
        for (const apply of due) {
          apply();
        }
        return live;
      },
    },
  );
  for (const [cx, cz] of columns?.initial ?? []) {
    source.session.onColumn(cx, cz, options.initialColumnSite ?? fixtureSite);
  }
  source.sim.paused = false;
  source.view.intent.forward = forward;
  let sentDown = false;
  let sentUp = false;
  let nextCommand = 0;
  for (let frame = 0; recorder.tickCount < recordedTicks; frame += 1) {
    if (!sentDown && recorder.tickCount >= 12) {
      dispatchWalkToggle(source, 'down', recorder);
      sentDown = true;
    }
    if (!sentUp && recorder.tickCount >= 48) {
      dispatchWalkToggle(source, 'up', recorder);
      sentUp = true;
    }
    source.view.intent.useDominant = recorder.tickCount === options.useDominantAtTick;
    source.view.yaw += 0.007;
    source.view.pitch += 0.001;
    advanceLiveFrame(source.sim, realDuration(frameDts[frame % frameDts.length]!), undefined, (simDt, until) =>
      source.session.frame(simDt, until),
    );
    if (frame > 400) {
      throw new Error('Source session did not reach the recorded tick window');
    }
  }
  return source;
};

const dispatchReplayAction = (
  replay: ReturnType<typeof createRuntime>,
  action: ReplayAction,
  throwItem?: (
    runtime: ReturnType<typeof createRuntime>,
    itemUid: number,
    hand: 'left' | 'right',
    distance: number,
  ) => void,
): void => {
  if (action.payload) {
    const reason = applyCommand(replay, action.payload, (itemUid, hand, distance) =>
      throwItem?.(replay, itemUid, hand, distance),
    );
    if (reason) {
      throw new Error(`Replay command ${action.payload.kind} refused: ${reason}`);
    }
  } else if (action.action.startsWith('firearm.')) {
    reloadGesture(replay, action.action);
  } else {
    dispatchWalkToggle(replay, action.phase);
  }
};

const replayInputSample = (replay: ReturnType<typeof createRuntime>, player: InputReplayPlayer): ReplayControlSample =>
  nextReplayInputSample(player, replay.sim.compression, replay.view, replay.sim.dead !== undefined).input;

const playSession = (
  start: Readonly<SaveSnapshot>,
  inputs: ReplayInputData,
  options: {
    endSimTimestamp?: number;
    endCompression?: number;
    startState?: ReplayStartState;
    useDominant?: (runtime: ReturnType<typeof createRuntime>) => void;
    initialColumns?: readonly ReplayGeneratedColumn[];
    initialColumnSite?: Site;
    onColumnLoad?: (cx: number, cz: number, replay: ReturnType<typeof createRuntime>) => void;
    onCreated?: (runtime: ReturnType<typeof createRuntime>) => void;
    throwItem?: (
      runtime: ReturnType<typeof createRuntime>,
      itemUid: number,
      hand: 'left' | 'right',
      distance: number,
    ) => void;
    registry?: Registry;
    powerDevices?: NonNullable<Parameters<typeof createRuntime>[3]>['powerDevices'];
  } = {},
) => {
  const startState = restoreReplayStartState(options.startState);
  let replay!: ReturnType<typeof createRuntime>;
  const player = new InputReplayPlayer(inputs, (action) => dispatchReplayAction(replay, action, options.throwItem));
  replay = createRuntime(
    start,
    false,
    options.initialColumns?.map(([cx, cz]) => [cx, cz] as [number, number]),
    {
      ...(options.registry ? { registry: options.registry } : {}),
      ...(options.powerDevices ? { powerDevices: options.powerDevices } : {}),
      actorReady:
        inputs.generatedColumns.length > 0 || inputs.columnChanges.length > 0
          ? (x, z) => player.isReady(x, z)
          : () => true,
      sampleAtPlayerTick: () => replayInputSample(replay, player),
      readyHeld: () => startState.readyHeld,
      aimingDownSights: () => startState.aimingDownSights && startState.readyHeld,
      useDominant: () => {
        routeDominantUse(
          startState.throwingStance,
          () => {
            const held = replay.inventory.hands[dominantSide(replay.session.character)];
            if (held) {
              replay.inventory.move(held, { kind: 'pile', pos: replay.player.body.pos });
            }
          },
          () => options.useDominant?.(replay),
        );
      },
    },
  );
  replay.session.restoreLean(startState.leanAmount);
  const generatedColumns = new Set(replay.columns.map(([cx, cz]) => `${cx},${cz}`));
  const driver = new InputReplayDriver({
    player,
    terrain: {
      publishReplayColumn: (cx, cz) => {
        const key = `${cx},${cz}`;
        if (!generatedColumns.has(key)) {
          addFixtureColumn(replay, cx, cz);
          generatedColumns.add(key);
        }
        return true;
      },
      unloadForReplay: (cx, cz) => {
        removeFixtureColumn(replay, cx, cz);
        generatedColumns.delete(`${cx},${cz}`);
      },
      isReady: () => true,
    },
    onColumnLoad: (cx, cz) => {
      options.onColumnLoad?.(cx, cz, replay);
      replay.session.onColumn(cx, cz, options.initialColumnSite ?? fixtureSite);
    },
    onColumnUnload: (cx, cz) => replay.session.onColumnUnload(cx, cz),
    simulation: {
      currentSimSeconds: () => replay.sim.time,
      nextPlayerTickEnd: () => {
        const playerCursor = replay.sim.scheduler.snapshotState().systems.find(({ id }) => id === 'player')!;
        return playerCursor.done + replay.sim.scheduler.stepOf('player', replay.sim.compression.c);
      },
      playerTicks: () => replay.sim.scheduler.tickCounts().get('player') ?? 0,
      compression: replay.sim.compression,
    },
    frameReplay: (realSeconds) => replay.session.frameReplay(realSeconds),
    playerPosition: () => replay.player.body.pos,
  });
  if (!driver.initializeColumns()) {
    throw new Error('Replay fixture could not generate its initial columns');
  }
  options.onCreated?.(replay);
  replay.sim.paused = false;
  for (let frame = 0; !player.finished; frame += 1) {
    const result = driver.advanceFrame(1 / 60);
    if (result.kind === 'unavailable') {
      throw new Error('Replay fixture became unavailable');
    }
    if (frame > inputs.frames.length + 24) {
      throw new Error('Replay session did not consume its recorded inputs');
    }
  }
  if (
    options.endSimTimestamp !== undefined &&
    !driver.advanceEndRemainder(options.endSimTimestamp, options.endCompression)
  ) {
    throw new Error('Replay fixture became unavailable during end remainder');
  }
  return replay;
};

const createCraftReplayFixture = () => {
  const runtime = createRuntime();
  const backpack = runtime.inventory.hands.right!;
  const flashlight = runtime.inventory.hands.left!;
  const worn = runtime.inventory.move(backpack, { kind: 'worn' });
  const stowed = runtime.inventory.move(flashlight, { kind: 'pocket', owner: backpack, pocket: 0 });
  if (!(worn.ok && stowed.ok)) {
    throw new Error('Replay fixture could not clear both hands for crafting');
  }
  const recipe = [...runtime.inventory.registry.recipes.values()].find(
    (candidate) =>
      candidate.kind !== 'repair' &&
      'item' in candidate.result &&
      candidate.components.every((group) => group.length > 0) &&
      Object.entries(candidate.qualities).every(([quality, required]) =>
        [...runtime.inventory.registry.items.values()].some(
          (definition) => (definition.tool?.qualities?.[quality] ?? 0) >= required,
        ),
      ),
  );
  if (!recipe) {
    throw new Error('Replay fixture has no craft recipe whose requirements fit the shipped item definitions');
  }
  runtime.session.character.learnRecipes([recipe.id]);
  for (const [skill, required] of Object.entries(recipe.skills)) {
    while ((runtime.session.character.skills[skill] ?? 0) < required) {
      const level = runtime.session.character.skills[skill] ?? 0;
      runtime.session.character.awardPractice(
        skill,
        practiceForNextLevel(runtime.inventory.registry, level),
        SKILL_LEVEL_LEGENDARY,
      );
    }
  }
  for (const group of recipe.components) {
    const component = group.find((part) => 'item' in part)!;
    const item = runtime.inventory.create(component.item, component.count);
    if (!runtime.inventory.add(item, { kind: 'pocket', owner: backpack, pocket: 0 })) {
      throw new Error(`Replay fixture could not add ${component.item}`);
    }
  }
  const toolTypes = new Set(
    Object.entries(recipe.qualities).map(([quality, required]) => {
      const definition = [...runtime.inventory.registry.items.values()].find(
        (candidate) => (candidate.tool?.qualities?.[quality] ?? 0) >= required,
      );
      if (!definition) {
        throw new Error(`Replay fixture has no tool for ${quality}`);
      }
      return definition.id;
    }),
  );
  for (const type of toolTypes) {
    const item = runtime.inventory.create(type);
    if (!runtime.inventory.add(item, { kind: 'pocket', owner: backpack, pocket: 0 })) {
      throw new Error(`Replay fixture could not add tool ${type}`);
    }
  }
  return { runtime, recipe };
};

/** An R gesture as play applies it: through `reloadTarget`, the same routing as the play loop's reload binding. */
const reloadGesture = (runtime: ReturnType<typeof createRuntime>, action: string): void => {
  const target = reloadTarget(runtime.session.firearms, runtime.session.magazines, 'fixture not holding a gun');
  const act =
    target && { 'firearm.load': target.load, 'firearm.rack': target.rack, 'firearm.remove': target.remove }[action];
  const reason = act ? act(runtime.sim.time) : 'Nothing takes R';
  if (reason) {
    throw new Error(`${action} refused: ${reason}`);
  }
};

type ReloadStep =
  | { readonly gesture: 'firearm.load' | 'firearm.rack' | 'firearm.remove' }
  | { readonly payload: ReplayActionPayload };

/** Records each step at the first player tick its handling is free, then runs until the last one finishes. */
const recordReloadSteps = (start: Readonly<SaveSnapshot>, recorder: InputReplayRecorder, steps: ReloadStep[]) => {
  let next = 0;
  const source = createRuntime(start, false, undefined, {
    sampleAtPlayerTick: (_tick, live, _time, compression) => {
      const step = next < steps.length && !source.handling.busy ? steps[next] : undefined;
      if (step) {
        next += 1;
        if ('gesture' in step) {
          recorder.queueAction(step.gesture, 'down', 'play');
        } else {
          recorder.queueAction(step.payload.kind, 'down', 'play', { payload: step.payload });
        }
      }
      recorder.recordTick(live, compression);
      if (step && 'gesture' in step) {
        reloadGesture(source, step.gesture);
      } else if (step) {
        const reason = applyCommand(source, step.payload);
        if (reason) {
          throw new Error(`Source command ${step.payload.kind} refused: ${reason}`);
        }
      }
      return live;
    },
  });
  source.sim.paused = false;
  for (let frame = 0; next < steps.length || source.handling.busy; frame += 1) {
    source.session.frame(1 / 60);
    if (frame > 3000) {
      throw new Error('Reload steps did not finish');
    }
  }
  return source;
};

/**
 * Records `steps` as `recordReloadSteps` does, then R tapped and pressed again and held, driven through
 * `ReloadInput` as the play loop drives it, until the held `gun` has nothing left to rack out.
 */
const recordHeldRack = (
  start: Readonly<SaveSnapshot>,
  recorder: InputReplayRecorder,
  gun: number,
  steps: Extract<ReloadStep, { gesture: unknown }>[],
) => {
  let next = 0;
  let racking = false;
  const input = new ReloadInput();
  const busy = () => source.handling.busy || source.session.firearms.busy;
  const binding = (): ReloadBinding | undefined => {
    const target = reloadTarget(source.session.firearms, source.session.magazines, 'fixture not holding a gun');
    return (
      target && {
        uid: target.uid,
        busy,
        load: () => false,
        // As play's binding does: an admitted rack is recorded, then applied once the tick is recorded.
        rack: () => {
          recorder.queueAction('firearm.rack', 'down', 'play');
          racking = true;
          return true;
        },
        remove: () => undefined,
        ...(target.stillLoaded ? { stillLoaded: target.stillLoaded } : {}),
        cancelLoad: target.cancelLoad,
      }
    );
  };
  // R down, up, then down and held: each once handling is free, then the hold advances every tick.
  const presses = [
    (now: number) => input.keyDown(now, binding()),
    (now: number) => input.keyUp(now),
    (now: number) => input.keyDown(now, binding()),
  ];
  let pressed = 0;
  const pressR = (now: number) => {
    if (pressed === presses.length) {
      input.advance(now, binding());
    } else if (!busy()) {
      presses[pressed]!(now);
      pressed += 1;
    }
  };
  const source = createRuntime(start, false, undefined, {
    sampleAtPlayerTick: (_tick, live, _time, compression) => {
      const step = next < steps.length && !busy() ? steps[next] : undefined;
      if (step) {
        next += 1;
        recorder.queueAction(step.gesture, 'down', 'play');
      } else if (next === steps.length) {
        pressR(source.sim.time * 1000);
      }
      recorder.recordTick(live, compression);
      if (step) {
        reloadGesture(source, step.gesture);
      }
      if (racking) {
        racking = false;
        reloadGesture(source, 'firearm.rack');
      }
      return live;
    },
  });
  source.sim.paused = false;
  for (let frame = 0; pressed < presses.length || source.session.firearms.stillLoaded(gun) || busy(); frame += 1) {
    source.session.frame(1 / 60);
    if (frame > 6000) {
      throw new Error('The held rack did not empty the gun');
    }
  }
  return source;
};

/** The pump held in both hands, with loose shells packed in the worn backpack. */
const createPumpReplayFixture = (shells: number) => {
  const runtime = createRuntime();
  const { inventory } = runtime;
  const { registry: content } = inventory;
  const { calibre } = content.models.get(content.items.get('pump_shotgun')!.model!)!.gun!;
  const shell = [...content.items.keys()].sort().find((id) => content.items.get(id)!.ammo?.calibre === calibre)!;
  const pump = inventory.create('pump_shotgun');
  const feet = runtime.player.body.pos;
  const loose = inventory.create(shell, shells);
  const target = stowTarget(inventory, loose, feet);
  if (
    !(
      inventory.move(inventory.hands.right!, { kind: 'worn' }).ok &&
      inventory.move(inventory.hands.left!, { kind: 'pile', pos: feet }).ok &&
      target?.kind === 'pocket' &&
      inventory.add(loose, target) &&
      inventory.add(pump, { kind: 'hand', side: dominantSide(runtime.session.character) })
    )
  ) {
    throw new Error('Replay fixture could not pack the shells and hold the pump');
  }
  return { runtime, pump, shell };
};

const createRifleReplayFixture = () => {
  const runtime = createRuntime();
  const { inventory } = runtime;
  const backpack = inventory.hands.right!;
  const flashlight = inventory.hands.left!;
  const { magazine: magazineType, cartridge } = rifleAmmunition(inventory.registry, 'rifle_assault');
  const magazine = inventory.create(magazineType);
  const rifle = inventory.create('rifle_assault');
  inventory.fitSlot(rifle, SLING_SLOT, inventory.create('weapon_sling'));
  const feet = runtime.player.body.pos;
  const stow = (item: Item): boolean => {
    const target = stowTarget(inventory, item, feet);
    return target?.kind === 'pocket' && inventory.add(item, target);
  };
  if (
    !(
      inventory.move(backpack, { kind: 'worn' }).ok &&
      inventory.move(flashlight, { kind: 'pile', pos: feet }).ok &&
      stow(inventory.create(cartridge, 2)) &&
      inventory.add(rifle, { kind: 'worn' }) &&
      inventory.add(magazine, { kind: 'hand', side: dominantSide(runtime.session.character) })
    )
  ) {
    throw new Error('Replay fixture could not sling the rifle, pack its cartridges and hold a magazine');
  }
  return { runtime, magazine, rifle };
};

const REPLAY_EXPORT_OVERRIDE_MESSAGE = /debug firearm-handling overrides differ from content/;

describe('input replay', () => {
  it('records head offsets and held free look separately from ballistic body look', () => {
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    recorder.recordTick({ ...replaySample, headYaw: 0.3, headPitch: -0.1, freeLooking: true });
    recorder.recordTick({ ...replaySample, headYaw: 0.1, headPitch: 0, freeLooking: false });
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    const look = { yaw: 0, pitch: 0, freeLook: { yaw: 0, pitch: 0, active: false } };
    const held = player.next()!;
    applyReplayLook(look, held);
    expect(look.yaw).toBe(replaySample.yaw);
    expect(look.pitch).toBe(replaySample.pitch);
    expect(look.freeLook).toEqual({ yaw: held.headYaw, pitch: held.headPitch, active: true });
    const returning = player.next()!;
    applyReplayLook(look, returning);
    expect(look.yaw).toBe(held.yaw);
    expect(look.freeLook.active).toBe(false);
    expect(Math.abs(look.freeLook.yaw)).toBeLessThan(Math.abs(held.headYaw!));
  });
  it('records every context named by an input binding', () => {
    const contexts = [...new Set(INPUT_BINDINGS.flatMap(({ contexts: bindingContexts }) => bindingContexts))];
    const gate = INPUT_BINDINGS.find(({ id }) => id === 'debug.gate')!;
    const command = gate.commands.find(({ id }) => id === 'debug.gate')!;
    const start = capture(createRuntime());

    for (const context of contexts) {
      expect(gate.contexts).toContain(context);
      const recorder = new InputReplayRecorder(start);
      expect(() => recorder.queueAction(command.id, 'down', context)).not.toThrow();
    }
  });

  it('replays getting into a passenger seat, moving to the wheel and getting out of a standing vehicle', async () => {
    const origin: Vec3 = [
      fixtureActorColumn[0] * CHUNK + 9,
      (scale.maxCy - 1) * CHUNK + 1,
      fixtureActorColumn[1] * CHUNK + 9,
    ];
    const parked = { blueprint: 'hatchback', placementKey: 'replay.seats', origin, facing: 'n' } as const;
    const probe = createRuntime();
    const probed = probe.inventory.registerVehicle(parked);
    const driver = driverSeatOf(registry, probe.inventory.vehicles.get(probed)!)!.fittingId;
    const { fittings } = probe.inventory.vehicles.get(probed)!;
    const [passenger, route] = fittings.flatMap(({ id, wayIn }) => {
      const found =
        id !== driver && wayIn
          ? seatRoute(registry, probe.inventory.vehicles, scale.blockSize, {
              vehicleId: probed,
              fittingId: id,
              way: 0,
            })
          : undefined;
      return typeof found === 'object' ? [[id, found] as const] : [];
    })[0]!;
    const own = fittings.find(({ id }) => id === driver)!.wayIn![0]![0]!;
    const beside = [0, 1, 2].map((axis) =>
      axis === 1
        ? origin[1] + 0.0001
        : // Clear of the door's swing.
          route.centre[axis]! / scale.blockSize + route.sides[0]!.outward[axis]! * 3,
    ) as Vec3;
    const runtime = createRuntime(undefined, false, undefined, { spawn: beside });
    for (let dx = -8; dx <= 8; dx++) {
      for (let dz = -8; dz <= 8; dz++) {
        runtime.world.setBlock(origin[0] + dx, origin[1] - 1, origin[2] + dz, blockId('planks'));
      }
    }
    const vehicleId = runtime.inventory.registerVehicle(parked);
    runtime.sim.paused = false;
    expect(runtime.session.operateVehiclePart(vehicleId, route.openings[0]!.closures[0]!)).toBeUndefined();
    advance(runtime, 180);
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup });
    const doorway = { kind: 'vehicle.doorway', vehicleId, seat: driver, ...own } as const;
    const source = recordActiveSession(start, recorder, {
      forward: 0,
      // Long enough after the last command, the door's swing included.
      recordedTicks: 300,
      frameDts: [1 / 60, 1 / 30],
      commands: [
        { tick: 20, context: 'play', byKey: true, payload: { kind: 'vehicle.seat', vehicleId, fittingId: passenger } },
        {
          tick: 40,
          context: 'seated',
          byKey: true,
          payload: { kind: 'vehicle.move', vehicleId, from: passenger, to: driver },
        },
        { tick: 60, context: 'driving', byKey: true, payload: { ...doorway, act: 'door' } },
        { tick: 270, context: 'driving', byKey: true, payload: { ...doorway, act: 'leave' } },
      ],
    });
    // Each press is recorded once, as what it resolved to: a raw edge of the key would replay a second time.
    expect(
      recorder
        .copyInputs()
        .actions.map(({ action }) => action)
        .filter((action) => action !== 'movement.walk-toggle'),
    ).toEqual(['vehicle.seat', 'vehicle.move', 'vehicle.doorway', 'vehicle.doorway']);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: sourceEnd.character.simulation.time });

    expect(source.session.seat.occupied, 'got out').toBeUndefined();
    expect(replay.session.seat.occupied).toBeUndefined();
    expect(replay.session.body.pos).toEqual(source.session.body.pos);
    expect(replay.inventory.vehicles.carried(vehicleId)).toBeUndefined();
  });

  it('records and decodes every screen command dispatched from the inventory, world work included', async () => {
    // Keyed by every payload kind, so a new kind without a row fails typecheck here.
    const commands: { [K in ReplayActionPayload['kind']]: Extract<ReplayActionPayload, { kind: K }> } = {
      'body.search': { kind: 'body.search', bodyId: 1 },
      'liquid.pour': { kind: 'liquid.pour', sourceUid: 1, receiverUid: 2 },
      'inventory.move': { kind: 'inventory.move', itemUid: 1, target: { kind: 'hand', side: 'right' }, count: 1 },
      'inventory.to-hands': { kind: 'inventory.to-hands', itemUid: 1, feet: [0, 0, 0] },
      'inventory.inspect': { kind: 'inventory.inspect', itemUid: 1 },
      'inventory.activate': { kind: 'inventory.activate', itemUid: 1 },
      'hand.action': { kind: 'hand.action', itemUid: 1, actionId: 'fixture' },
      'item.place': {
        kind: 'item.place',
        itemUid: 1,
        anchor: { kind: 'cell', cell: [0, 0, 0], point: [0.5, 0.5, 0], normal: [0, 0, -1] },
      },
      'item.pin': { kind: 'item.pin', itemUid: 1 },
      'inventory.wield-or-pocket': { kind: 'inventory.wield-or-pocket', itemUid: 1, feet: [0, 0, 0] },
      'item.pickup': { kind: 'item.pickup', itemUid: 1, mode: 'pocket', feet: [0, 0, 0] },
      'furniture.interact': { kind: 'furniture.interact', entityUid: 1, alternatives: true },
      'furniture.lift': { kind: 'furniture.lift', entityUid: 1 },
      'furniture.use': { kind: 'furniture.use', entityUid: 1 },
      'furniture.fire': { kind: 'furniture.fire', entityUid: 1, lit: true },
      'furniture.process': { kind: 'furniture.process', entityUid: 1, fire: true },
      'furniture.slide': { kind: 'furniture.slide', entityUid: 1, way: 'push' },
      'furniture.place': { kind: 'furniture.place', pos: [0, 0, 0] },
      'cell.cut': { kind: 'cell.cut', cell: [0, 0, 0] },
      'power.set': { kind: 'power.set', entityUid: 1, enabled: true },
      'charger.start': { kind: 'charger.start', entityUid: 1 },
      'charger.stop': { kind: 'charger.stop', entityUid: 1 },
      'cable.unplug': { kind: 'cable.unplug', entityUid: 1, itemUid: 2, socket: 0 },
      'furniture.turn': { kind: 'furniture.turn' },
      'furniture.tip': { kind: 'furniture.tip' },
      'actor.downed': { kind: 'actor.downed', actorId: 1, way: 'finish-off' },
      'actor.search': { kind: 'actor.search', actorId: 1 },
      'inventory.search': { kind: 'inventory.search', entityUid: 1 },
      'inventory.work': { kind: 'inventory.work', itemUid: 1, operation: 'apart' },
      'inventory.assign': { kind: 'inventory.assign', slot: 0, itemUid: 1 },
      'inventory.cancel-handling': { kind: 'inventory.cancel-handling' },
      'firearm.attachment.fit': { kind: 'firearm.attachment.fit', firearmUid: 1, slotId: 'fixture', attachmentUid: 2 },
      'firearm.attachment.remove': { kind: 'firearm.attachment.remove', firearmUid: 1, slotId: 'fixture' },
      'vehicle.part': { kind: 'vehicle.part', vehicleId: 1, fittingId: 'fixture' },
      'vehicle.seat': { kind: 'vehicle.seat', vehicleId: 1, fittingId: 'fixture' },
      'vehicle.doorway': {
        kind: 'vehicle.doorway',
        vehicleId: 1,
        seat: 'fixture',
        owner: 'fixture',
        opening: 'fixture',
        act: 'door',
      },
      'vehicle.move': { kind: 'vehicle.move', vehicleId: 1, from: 'fixture', to: 'other' },
      'consumable.load': { kind: 'consumable.load', deviceUid: 1, consumableUid: 2 },
      'consumable.unload': { kind: 'consumable.unload', deviceUid: 1, target: { kind: 'hand', side: 'left' } },
      'craft.start': { kind: 'craft.start', recipeId: 'fixture' },
      'craft.place': {
        kind: 'craft.place',
        recipeId: 'fixture',
        destination: { kind: 'entity', pos: [0.25, 1, 0.5], facing: 'n' },
      },
      'craft.repair-entity': { kind: 'craft.repair-entity', recipeId: 'fixture', entityUid: 1, preference: {} },
      'craft.repair-cell': {
        kind: 'craft.repair-cell',
        recipeId: 'fixture',
        cell: [0, 0, 0],
        expected: { epoch: 1 },
        preference: {},
      },
      'craft.take-apart-entity': { kind: 'craft.take-apart-entity', entityUid: 1 },
      'craft.take-apart-cell': {
        kind: 'craft.take-apart-cell',
        cell: [0, 0, 0],
        expected: { kind: 'rubble', block: 'fixture', epoch: 0 },
      },
      'craft.service-part': {
        kind: 'craft.service-part',
        target: { kind: 'piece', entityUid: 1, slot: 'fixture' },
        operation: 'remove',
      },
      'craft.continue': { kind: 'craft.continue' },
      'craft.stop': { kind: 'craft.stop' },
      'action.wait': { kind: 'action.wait' },
      'action.wake-hour': { kind: 'action.wake-hour', gameHour: null },
      'item.throw.cancel': { kind: 'item.throw.cancel' },
      'item.throw': { kind: 'item.throw', itemUid: 1, hand: 'right', distance: 1 },
      'cast.cancel': { kind: 'cast.cancel' },
      'cast.commit': {
        kind: 'cast.commit',
        abilityId: FIXTURE_ABILITY,
        itemUid: 1,
        hand: 'right',
        origin: [0, 0, 0],
        aim: [0, 0, 1],
        heldSimSeconds: 1,
      },
    };
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup: castContentLookup });
    const sent = Object.values(commands);
    const refused = sent.flatMap((payload) => {
      try {
        recorder.queueAction(payload.kind, 'down', 'inventory', { payload });
        return [];
      } catch {
        return [payload.kind];
      }
    });
    expect(refused).toEqual([]);
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup: castContentLookup });
    expect(decoded.inputs.actions.map(({ action, context, payload }) => ({ action, context, payload }))).toEqual(
      sent.map((payload) => ({ action: payload.kind, context: 'inventory', payload })),
    );
  });

  it('admits an unguided practice start for replay but refuses it for Continue', async () => {
    const exitMark = 'fixture_exit';
    const layout = makeAttemptLayout({
      player: { position: [0, 0.5, 0], bearing: 0 },
      practice: { exitMark },
      beats: [{ id: exitMark, area: { x0: 0, z0: 0, x1: 1, z1: 1 } }],
    });
    const start = fixtureStart([], layout.id);
    const built = buildRegistry([
      ...baseSources,
      { source: 'practice.json', data: { layouts: [layout], starts: [start] } },
    ]);
    expect(built.issues).toEqual([]);
    const current = configFromUrl(
      new URLSearchParams(),
      { debug: true },
      { ...startupContent(), registry: built.registry },
      ragdollSweepViewer,
    );
    const snapshot = capture(createRuntime());
    const recorder = new InputReplayRecorder(snapshot);
    recorder.recordTick(replaySample);
    const options = { ...formatWorldOptions, site: layout.id, startId: start.id };
    const bytes = await encodeInputReplay(snapshot, recorder.copyInputs(), options, snapshot);
    const { worldOptions } = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(built.registry, ...query),
    });
    expect(restoreConfig(worldOptions, current, {}, 'replay').startId).toBe(start.id);
    expect(() => restoreConfig(worldOptions, current, {}, 'continue')).toThrow('Practice cannot bind a save');
  });

  it('validates the starting save worn occupant through the replay lookup adapter', async () => {
    const source = createRuntime();
    const bag = source.inventory.hands.right!;
    expect(source.inventory.move(bag, { kind: 'worn' }).ok).toBe(true);
    const start = capture(source);
    const recorder = new InputReplayRecorder(start);
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, start);
    const checkedSlots: string[] = [];
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => {
        if (query[0] === 'wearSlot') {
          expect(query[2].uid).toBe(bag.uid);
          checkedSlots.push(query[1]);
        }
        return contentLookup(...query);
      },
    });
    expect(checkedSlots).toEqual(Object.keys(start.character.inventory.worn));
    expect(checkedSlots.length).toBeGreaterThan(0);
    const restored = createRuntime(decoded.snapshot);
    expect(restored.inventory.itemByUid(bag.uid)?.pockets).toEqual(bag.pockets);
  });

  it('decodes every debug spawn the recorder accepted against the same content', async () => {
    expect(registry.actors.has(ABSENT_ACTOR)).toBe(false);
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup });
    const accepted = [...registry.actors.keys(), ABSENT_ACTOR].map(spawnId).filter((id) => {
      try {
        recorder.queueAction(id, 'down', 'play');
        return true;
      } catch {
        return false;
      }
    });
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(accepted).toEqual([...registry.actors.keys()].map(spawnId));
    expect(decoded.inputs.actions.map(({ action }) => action)).toEqual(accepted);
  });

  it('keeps its content check across rollover', () => {
    const start = capture(createRuntime());
    const [present] = registry.actors.keys();
    const first = new InputReplayRecorder(start, undefined, [], { contentLookup });
    expect(() => first.queueAction(spawnId(ABSENT_ACTOR), 'down', 'play')).toThrow(ABSENT_ACTOR);
    first.recordTick(replaySample);
    const next = rolloverInputReplayRecorder(first, start);
    expect(() => next.queueAction(spawnId(ABSENT_ACTOR), 'down', 'play')).toThrow(ABSENT_ACTOR);
    expect(() => next.queueAction(spawnId(present!), 'down', 'play')).not.toThrow();
  });

  it('refuses every debug spawn when built without a content check', () => {
    const [present] = registry.actors.keys();
    const recorder = new InputReplayRecorder(capture(createRuntime()));
    expect(() => recorder.queueAction(spawnId(present!), 'down', 'play')).toThrow(present!);
  });

  it('refuses an imported debug spawn action whose actor is absent from the content', async () => {
    const start = capture(createRuntime());
    // A replay recorded against other content, where this actor existed.
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup: () => true });
    recorder.queueAction(spawnId(ABSENT_ACTOR), 'down', 'play');
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    await expect(decodeInputReplay(bytes, { contentLookup })).rejects.toThrow(ABSENT_ACTOR);
  });

  it('keeps each debug spawn id exact past the range of a stored action index', () => {
    const start = capture(createRuntime());
    const indexRange = 2 ** 16;
    let recorded = 0;
    while (recorded <= indexRange) {
      const recorder = new InputReplayRecorder(start, 1, [], { contentLookup: () => true });
      const expected: string[] = [];
      while (!recorder.full) {
        const id = spawnId(`fixture_${recorded + expected.length}`);
        expected.push(id);
        recorder.queueAction(id, 'down', 'play');
      }
      recorder.recordTick(replaySample);
      expect(recorder.copyInputs().actions.map(({ action }) => action)).toEqual(expected);
      recorded += expected.length;
    }
  });

  it('reports the supplied stop reason instead of an idle recording', () => {
    const options = {
      replayPlayer: undefined,
      inputRecorder: undefined,
      previousRecorder: undefined,
      total: 0,
      verification: undefined,
      verificationTick: undefined,
    };
    const stoppedReason = 'test-owned stop reason';
    const status = inputReplayStatus({ ...options, stoppedReason });
    const idleStatus = inputReplayStatus(options);

    expect.soft(status).toContain(stoppedReason);
    expect.soft(status).not.toBe(idleStatus);
  });

  it('rejects a replay of another schema version', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    recorder.recordTick(replaySample);
    const current = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const parsed = JSON.parse(new TextDecoder().decode(current)) as Record<string, unknown>;
    expect(parsed.schemaVersion).toBe(INPUT_REPLAY_SCHEMA_VERSION);
    await expect(decodeInputReplay(canonicalJsonBytes(parsed), { contentLookup })).resolves.toBeDefined();

    await Promise.all(
      [INPUT_REPLAY_SCHEMA_VERSION - 1, INPUT_REPLAY_SCHEMA_VERSION + 1].map((schemaVersion) =>
        expect(
          decodeInputReplay(canonicalJsonBytes({ ...parsed, schemaVersion }), { contentLookup }),
          `schema ${schemaVersion}`,
        ).rejects.toThrow(),
      ),
    );
  });

  it('captures and restores every play-state value across a replay rollover', async () => {
    const start = capture(createRuntime());
    const liveState = {
      leanAmount: 0,
      throwingStance: false,
      readyHeld: false,
      aimingDownSights: false,
      inventoryOpen: false,
    };
    const binding = createReplayPlayStateBinding({
      getLeanAmount: () => liveState.leanAmount,
      setLeanAmount: (value) => {
        liveState.leanAmount = value;
      },
      getThrowingStance: () => liveState.throwingStance,
      setThrowingStance: (value) => {
        liveState.throwingStance = value;
      },
      getReadyHeld: () => liveState.readyHeld,
      setReadyHeld: (value) => {
        liveState.readyHeld = value;
      },
      getAimingDownSights: () => liveState.aimingDownSights,
      setAimingDownSights: (value) => {
        liveState.aimingDownSights = value;
      },
      getInventoryOpen: () => liveState.inventoryOpen,
      setInventoryOpen: (value) => {
        liveState.inventoryOpen = value;
      },
    });
    liveState.leanAmount = 0.5;
    liveState.throwingStance = true;
    liveState.readyHeld = true;
    liveState.aimingDownSights = true;
    liveState.inventoryOpen = true;
    const startState = binding.capture();
    const previous = new InputReplayRecorder(start);
    previous.recordTick(replaySample);
    const recorder = rolloverInputReplayRecorder(previous, start, [], startState);
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });

    liveState.leanAmount = 0;
    liveState.throwingStance = false;
    liveState.readyHeld = false;
    liveState.aimingDownSights = false;
    liveState.inventoryOpen = false;
    binding.restore(decoded.startState);

    expect(decoded.startState).toEqual({
      leanAmount: 0.5,
      throwingStance: true,
      readyHeld: true,
      aimingDownSights: true,
      inventoryOpen: true,
    });
    expect(liveState).toEqual(decoded.startState);
  });

  it('records held lean and restores a partially leaned standalone segment without saving the pose', async () => {
    const initial = createRuntime(undefined, false, undefined, { active: true });
    initial.sim.paused = false;
    initial.view.intent.lean = 1;
    initial.session.frame(1 / 60);
    const amount = initial.session.leanAmount;
    expect(amount).toBeGreaterThan(0);
    expect(amount).toBeLessThan(1);
    const start = capture(initial);
    const startState = { ...DEFAULT_REPLAY_START_STATE, leanAmount: amount };
    const recorder = new InputReplayRecorder(start, 120, [], { startState });
    const source = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    expect(source.session.leanAmount).toBe(0);
    source.session.restoreLean(startState.leanAmount);
    expect(source.session.leanAmount).toBe(amount);
    source.sim.paused = false;
    source.view.intent.lean = -1;
    source.session.frame(1 / 60);
    const end = capture(source);
    const decoded = await decodeInputReplay(
      await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, end),
      { contentLookup },
    );
    expect(sampleFromReplayFrame(decoded.inputs.frames[0]!).intent.lean).toBe(-1);
    const replay = playSession(decoded.snapshot, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      startState: decoded.startState,
    });
    expect(replay.session.leanAmount).toBe(source.session.leanAmount);
    expect(replay.session.leanAmount).not.toBe(amount);
  });

  it('replays a breath held through the sights from a standalone segment start', async () => {
    const site = levelSite(createRuntime().world, fixtureActorColumn, 1, 3);
    const initial = createRuntime(undefined, false, undefined, { spawn: [site.x + 0.5, site.ground, site.z + 0.5] });
    const backpack = initial.inventory.hands.right;
    const pile = { kind: 'pile' as const, pos: [site.x, site.ground, site.z] as Vec3 };
    if (!(backpack && initial.inventory.move(backpack, pile).ok)) {
      throw new Error('Could not clear a hand for the replay firearm');
    }
    const rifle = initial.inventory.create('rifle_assault');
    if (!initial.inventory.add(rifle, { kind: 'hand', side: 'right' })) {
      throw new Error('Could not hold the replay firearm');
    }
    const start = capture(initial);
    const startState: ReplayStartState = {
      leanAmount: 0,
      throwingStance: false,
      readyHeld: true,
      aimingDownSights: true,
      inventoryOpen: false,
    };
    const recorder = new InputReplayRecorder(start, 1, [], { startState });
    const source = createRuntime(start, false, undefined, {
      readyHeld: () => true,
      aimingDownSights: () => true,
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    source.sim.paused = false;
    source.view.intent.sprint = true;
    for (let tick = 0; tick < 120; tick++) {
      source.session.frame(1 / 60);
    }
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replayWith = (aimingDownSights: boolean) =>
      capture(
        playSession(decoded.snapshot, decoded.inputs, {
          endSimTimestamp: decoded.endSimTimestamp,
          startState: { ...decoded.startState, aimingDownSights },
        }),
      );

    expect(decoded.startState.aimingDownSights).toBe(true);
    expect(sourceEnd.character.aim.breath.held).toBe(true);
    expect(await replayStateFingerprint(replayWith(true))).toBe(await replayStateFingerprint(sourceEnd));
    expect(await replayStateFingerprint(replayWith(false))).not.toBe(await replayStateFingerprint(sourceEnd));
  });

  it('joins adjacent recording windows and offsets semantic actions from the earlier start save', () => {
    const frame = (yaw: number) => [yaw, 0, 0, 0, 1, 1, 0, 0] as const;
    const action = (tick: number) => ({
      tick,
      action: 'movement.walk-toggle',
      phase: 'down' as const,
      context: 'play' as const,
    });
    const joined = joinInputReplayWindows(
      { frames: [frame(0.1)], actions: [action(0)], generatedColumns: [[1, 2]], columnChanges: [] },
      { frames: [frame(0.2)], actions: [action(0)], generatedColumns: [[3, 4]], columnChanges: [] },
    );
    expect(joined.frames).toEqual([frame(0.1), frame(0.2)]);
    expect(joined.actions.map(({ tick }) => tick)).toEqual([0, 1]);
    expect(joined.generatedColumns).toEqual([[1, 2]]);
    expect(joined.columnChanges).toEqual([
      [1, 1, 2, false, null, null],
      [1, 3, 4, true, null, null],
    ]);
  });

  it('replays a same-tick column load and unload in order, preserving its marker and furniture', async () => {
    const [cx, cz] = fixtureColumns.find(([columnX, columnZ]) => fixtureSite.furnitureIn(columnX, columnZ).length > 0)!;
    const marker: ActorSpawn = {
      type: 'shambler',
      pos: [cx * CHUNK + 7.25, 1, cz * CHUNK + 7.25],
    };
    const site: Site = {
      terrain: fixtureSite.terrain,
      spawn: fixtureSite.spawn,
      supplySourcesIn: (area) => fixtureSite.supplySourcesIn(area),
      lootPointsIn: (columnX, columnZ) => fixtureSite.lootPointsIn(columnX, columnZ),
      furnitureIn: (columnX, columnZ) => fixtureSite.furnitureIn(columnX, columnZ),
      actorsIn: (columnX, columnZ) =>
        columnX === cx && columnZ === cz ? [marker] : fixtureSite.actorsIn(columnX, columnZ),
      hordesIn: (columnX, columnZ) => fixtureSite.hordesIn(columnX, columnZ),
    };
    const initialColumns: ReplayGeneratedColumn[] = [[cx + 10, cz + 10]];
    const start = capture(
      createRuntime(
        undefined,
        false,
        initialColumns.map(([columnX, columnZ]) => [columnX, columnZ]),
      ),
    );
    const recorder = new InputReplayRecorder(start, undefined, initialColumns);
    const source = recordActiveSession(start, recorder, {
      columns: {
        initial: initialColumns,
        updatesAtTick: (tick) =>
          tick === 1
            ? [
                [cx, cz, true],
                [cx, cz, false],
              ]
            : [],
      },
      initialColumns,
      initialColumnSite: site,
      frameDts: [1 / 60],
    });
    const markerKey = `shambler:${marker.pos.join(',')}`;
    expect(source.spawner.snapshotState()).toContain(markerKey);
    expect(
      [...source.entities.all].some(
        (entity) => toChunk(Math.floor(entity.pos[0])) === cx && toChunk(Math.floor(entity.pos[2])) === cz,
      ),
    ).toBe(true);

    const sourceEnd = capture(source);
    const inputs = recorder.copyInputs();
    const bytes = await encodeInputReplay(start, inputs, formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: sourceEnd.character.simulation.time,
      initialColumns,
      initialColumnSite: site,
    });

    expect(replay.spawner.snapshotState()).toContain(markerKey);
    expect(
      [...replay.entities.all].some(
        (entity) => toChunk(Math.floor(entity.pos[0])) === cx && toChunk(Math.floor(entity.pos[2])) === cz,
      ),
    ).toBe(true);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('preserves ordered tick-zero column effects when joining recording windows', () => {
    const frame = [0, 0, 0, 0, 1, 1, 0, 0] as const;
    const joined = joinInputReplayWindows(
      { frames: [frame], actions: [], generatedColumns: [], columnChanges: [] },
      {
        frames: [frame],
        actions: [],
        generatedColumns: [],
        columnChanges: [
          [0, 7, -4, true, 0, 1],
          [0, 7, -4, false, 0, 1],
        ],
      },
    );

    expect(joined.columnChanges).toEqual([
      [1, 7, -4, true, 0, 1],
      [1, 7, -4, false, 0, 1],
    ]);
  });

  it('does not duplicate an explicit tick-zero load with a reconstructed window seam', () => {
    const frame = [0, 0, 0, 0, 1, 1, 0, 0] as const;
    const joined = joinInputReplayWindows(
      { frames: [frame], actions: [], generatedColumns: [], columnChanges: [] },
      {
        frames: [frame],
        actions: [],
        generatedColumns: [[7, -4]],
        columnChanges: [[0, 7, -4, true, 0, 1]],
      },
    );

    expect(joined.columnChanges).toEqual([[1, 7, -4, true, 0, 1]]);
  });

  it('prepares tick-zero generated columns when playback is constructed', () => {
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    const column: ReplayColumnUpdate = [7, -4, true, 0, 1];
    recorder.queueColumnChange({
      cx: column[0],
      cz: column[1],
      generated: column[2],
      simTimestamp: column[3],
      simCompression: column[4],
    });
    recorder.recordTick(replaySample);
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);

    expect(player.generatedColumns()).toContainEqual([column[0], column[1]]);
    expect(player.takePreparedColumnChanges()).toEqual([[0, column[0], column[1], true, 0, 1]]);
  });

  it('applies a prepared column load before the changed tick runs its systems', () => {
    const initialColumns: ReplayGeneratedColumn[] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx !== 0 || dz !== 0) {
          initialColumns.push([dx, dz]);
        }
      }
    }
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>, undefined, initialColumns);
    recorder.recordTick(replaySample);
    recorder.queueColumnChange({ cx: 0, cz: 0, generated: true, simTimestamp: 0 });
    recorder.recordTick(replaySample);
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    const generated = new Set(initialColumns.map(([cx, cz]) => `${cx},${cz}`));
    const loaded = new Set<string>();
    const sim = { time: 0, compression: { c: 1, limits: { maxSimPerFrame: 1 } } };
    const driver = new InputReplayDriver({
      player,
      terrain: {
        publishReplayColumn: (cx, cz) => {
          generated.add(`${cx},${cz}`);
          return true;
        },
        unloadForReplay: (cx, cz) => {
          generated.delete(`${cx},${cz}`);
        },
        isReady: () => true,
      },
      onColumnLoad: (cx, cz) => loaded.add(`${cx},${cz}`),
      onColumnUnload: (cx, cz) => loaded.delete(`${cx},${cz}`),
      simulation: {
        currentSimSeconds: () => sim.time,
        nextPlayerTickEnd: () => sim.time + 1 / 60,
        playerTicks: () => player.tickCount,
        compression: sim.compression,
      },
      frameReplay: () => {
        if (player.tickCount === 1) {
          expect(generated.has('0,0')).toBe(true);
          expect(loaded.has('0,0')).toBe(true);
        }
        const sample = player.next();
        if (sample) {
          sim.time += 1 / 60;
        }
      },
      playerPosition: () => [0, 0, 0],
    });

    expect(driver.advanceFrame(1 / 60).kind).toBe('advanced');
    expect(player.isReady(0.5, 0.5)).toBe(true);
    expect(driver.advanceFrame(1 / 60).kind).toBe('finished');
    expect(player.tickCount).toBe(2);
  });

  it('ends a replay on the live player-tick cursor when the start phase exceeds the end phase', () => {
    const startTime = 0.015;
    const endTime = 0.018;
    const playerStep = 1 / PHYSICS_RATE;
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    recorder.recordTick(replaySample);
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    let simTime = startTime;
    let playerDone = 0;
    let playerTicks = 0;
    const driver = new InputReplayDriver({
      player,
      terrain: {
        publishReplayColumn: () => true,
        unloadForReplay: () => undefined,
        isReady: () => true,
      },
      onColumnLoad: () => undefined,
      onColumnUnload: () => undefined,
      simulation: {
        currentSimSeconds: () => simTime,
        nextPlayerTickEnd: () => playerDone + playerStep,
        playerTicks: () => playerTicks,
        compression: { c: 1, limits: { maxSimPerFrame: 1 } },
      },
      frameReplay: (realSeconds) => {
        simTime += realSeconds;
        if (player.next()) {
          playerDone += playerStep;
          playerTicks += 1;
        }
      },
      playerPosition: () => [0, 0, 0],
    });

    expect(driver.advanceFrame(playerStep).kind).toBe('finished');
    expect(driver.advanceEndRemainder(endTime, 1)).toBe(true);

    expect(simTime).toBe(endTime);
    expect(playerDone).toBe(playerStep);
  });

  it('consumes replay compression and look in the shared player-tick step', () => {
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    recorder.recordTick(replaySample, 7);
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    const compression = { c: 1 };
    const look = { yaw: 0, pitch: 0 };

    const consumed = nextReplayInputSample(player, compression, look);

    expect(consumed.input.compression).toBe(7);
    expect(consumed.recordedSample?.compression).toBe(7);
    expect(compression.c).toBe(7);
    expect(look).toEqual({ yaw: replaySample.yaw, pitch: replaySample.pitch });
    expect(player.finished).toBe(true);
    const idle = nextReplayInputSample(player, compression, look);
    expect(idle.recordedSample).toBeUndefined();
    expect(idle.input).toMatchObject({ active: false, inputLocked: true, compression: 7 });
  });

  it('reports replay unavailable when a recorded-ready player column is missing', () => {
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    recorder.recordTick(replaySample);
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    const runtime = createRuntime();
    const driver = new InputReplayDriver({
      player,
      terrain: {
        publishReplayColumn: () => false,
        unloadForReplay: () => undefined,
        isReady: () => false,
      },
      onColumnLoad: () => undefined,
      onColumnUnload: () => undefined,
      simulation: {
        currentSimSeconds: () => runtime.sim.time,
        nextPlayerTickEnd: () => {
          const playerCursor = runtime.sim.scheduler.snapshotState().systems.find(({ id }) => id === 'player')!;
          return playerCursor.done + runtime.sim.scheduler.stepOf('player', runtime.sim.compression.c);
        },
        playerTicks: () => runtime.sim.scheduler.tickCounts().get('player') ?? 0,
        compression: runtime.sim.compression,
      },
      frameReplay: (realSeconds) => runtime.session.frameReplay(realSeconds),
      playerPosition: () => runtime.player.body.pos,
    });

    expect(driver.advanceFrame(1 / 60)).toEqual({ kind: 'unavailable', simSeconds: 0 });
    expect(player.tickCount).toBe(0);
  });

  it('replays a windowed marker from an initially generated column when its window opens', async () => {
    const [cx, cz] = fixtureActorColumn;
    const initialColumns: ReplayGeneratedColumn[] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        initialColumns.push([cx + dx, cz + dz]);
      }
    }
    const marker: ActorSpawn = {
      type: 'shambler',
      pos: [cx * CHUNK + 7.25, 1, cz * CHUNK + 7.25],
      window: { fromGameTimeOfDay: gameTimeOfDay(BASE_CLOCK.start + 1) },
    };
    const site: Site = {
      terrain: fixtureSite.terrain,
      spawn: fixtureSite.spawn,
      supplySourcesIn: (area) => fixtureSite.supplySourcesIn(area),
      lootPointsIn: (columnX, columnZ) => fixtureSite.lootPointsIn(columnX, columnZ),
      furnitureIn: (columnX, columnZ) => fixtureSite.furnitureIn(columnX, columnZ),
      actorsIn: (columnX, columnZ) =>
        columnX === cx && columnZ === cz
          ? [...fixtureSite.actorsIn(columnX, columnZ), marker]
          : fixtureSite.actorsIn(columnX, columnZ),
      hordesIn: (columnX, columnZ) => fixtureSite.hordesIn(columnX, columnZ),
    };
    const loadedSource = createRuntime(
      undefined,
      false,
      initialColumns.map(([columnX, columnZ]) => [columnX, columnZ] as [number, number]),
    );
    for (const [columnX, columnZ] of initialColumns) {
      loadedSource.session.onColumn(columnX, columnZ, site);
    }
    const start = capture(loadedSource);
    const recorder = new InputReplayRecorder(start, undefined, initialColumns);
    const source = recordActiveSession(start, recorder, {
      columns: { initial: initialColumns, updatesAtTick: () => [] },
      initialColumns,
      initialColumnSite: site,
      frameDts: [1 / 60],
    });
    const markerKey = `shambler:${marker.pos.join(',')}`;
    expect(source.spawner.snapshotState()).toContain(markerKey);

    const inputs = recorder.copyInputs();
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, inputs, formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: sourceEnd.character.simulation.time,
      initialColumns,
      initialColumnSite: site,
    });

    expect(replay.spawner.snapshotState()).toContain(markerKey);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it("replays a recorded column load's spawn and furniture under compression", async () => {
    const runtime = createRuntime();
    const firstActorEntry = runtime.actors.store.entries().next().value;
    if (!firstActorEntry) {
      throw new Error('Replay fixture has no actor');
    }
    const [actorId, firstActor] = firstActorEntry;
    const restRefusal = runtime.sim.actions.startRest('sleep', -10, 1);
    if (restRefusal) {
      throw new Error(`Replay fixture could not start compression: ${restRefusal}`);
    }
    const start = capture(runtime);
    const cx = toChunk(Math.floor(firstActor.body.pos[0]));
    const cz = toChunk(Math.floor(firstActor.body.pos[2]));
    const targetTick = BACKGROUND_ACTOR_SLICE_COUNT + (actorId % BACKGROUND_ACTOR_SLICE_COUNT);
    const generatedAroundActor: [number, number, boolean][] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        generatedAroundActor.push([cx + dx, cz + dz, true]);
      }
    }
    const spawnColumn = generatedAroundActor.find(
      ([columnX, columnZ]) => (columnX !== cx || columnZ !== cz) && fixtureSite.actorsIn(columnX, columnZ).length > 0,
    );
    const furnitureColumn = generatedAroundActor.find(
      ([columnX, columnZ]) =>
        (columnX !== cx || columnZ !== cz) && fixtureSite.furnitureIn(columnX, columnZ).length > 0,
    );
    expect(spawnColumn).toBeDefined();
    expect(furnitureColumn).toBeDefined();
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, {
      columns: {
        initial: [],
        updatesAtTick: (tick) => (tick === targetTick ? generatedAroundActor : []),
      },
      initialColumns: [[cx + 10, cz + 10]],
      frameDts: [1 / 60],
    });
    expect(
      [...source.actors.store.entries()].some(
        ([, actor]) =>
          spawnColumn &&
          toChunk(Math.floor(actor.body.pos[0])) === spawnColumn[0] &&
          toChunk(Math.floor(actor.body.pos[2])) === spawnColumn[1],
      ),
    ).toBe(true);
    expect(
      [...source.entities.all].some(
        (entity) =>
          furnitureColumn &&
          toChunk(Math.floor(entity.pos[0])) === furnitureColumn[0] &&
          toChunk(Math.floor(entity.pos[2])) === furnitureColumn[1],
      ),
    ).toBe(true);
    const inputs = recorder.copyInputs();
    expect(inputs.columnChanges).toContainEqual([targetTick, cx, cz, true, expect.any(Number), expect.any(Number)]);
    expect(inputs.frames[targetTick]?.[5]).toBeGreaterThan(1);
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, inputs, formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.columnChanges).toContainEqual([
      targetTick,
      cx,
      cz,
      true,
      expect.any(Number),
      expect.any(Number),
    ]);
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumns: [[cx + 10, cz + 10]],
      onCreated: (runtimeAtStart) => {
        // Only a saved (touched) column is resident before the recorded load.
        expect([...runtimeAtStart.world.chunks.values()].some((chunk) => chunk.cx === cx && chunk.cz === cz)).toBe(
          runtimeAtStart.world.isTouched(cx, cz),
        );
      },
    });
    expect([...replay.world.chunks.values()].some((chunk) => chunk.cx === cx && chunk.cz === cz)).toBe(true);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('a stashed replay is pending after reload and gone after clear', () => {
    const session = new Map<string, string>();
    // Each page load resolves its own store over the same session data.
    const reloadedStash = () => ({
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => {
        session.set(key, value);
      },
      removeItem: (key: string) => {
        session.delete(key);
      },
    });
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    stashInputReplay(reloadedStash, bytes);
    expect(pendingInputReplay(reloadedStash)).toEqual(bytes);
    clearPendingInputReplay(reloadedStash);
    expect(pendingInputReplay(reloadedStash)).toBeUndefined();
  });

  /** A live stepper whose player ticks record into `recording`, as play's action routing does. */
  const liveRecordingStepper = () => {
    const start = capture(createRuntime());
    const recording: InputRecording = { recorder: undefined, previous: undefined, stoppedReason: undefined };
    const runtime = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recording.recorder?.recordTick(live, compression);
        return live;
      },
    });
    const stepper = createSimulationStepper({
      sim: runtime.sim,
      advance: (simDt, until) => runtime.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording,
      captureSnapshot: () => capture(runtime),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    const step = () => stepper.step(realDuration(1 / 30), { menuPaused: false });
    return { start, recording, runtime, stepper, step };
  };

  it("a recorder window that fills during a frame rolls after that frame's step", () => {
    const { start, recording, step } = liveRecordingStepper();
    const filling = new InputReplayRecorder(start, 1, []);
    recording.recorder = filling;

    step();

    expect(filling.full).toBe(true);
    expect(recording.previous).toBe(filling);
    expect(recording.recorder).not.toBe(filling);
    expect(recording.recorder?.tickCount).toBe(0);
  });

  it('a restarted recording exports from the restart point with the start state captured there', () => {
    const { start, recording, runtime, step } = liveRecordingStepper();
    recording.recorder = new InputReplayRecorder(start, 1, []);
    step();
    step();
    expect(recording.previous).toBeDefined();
    const restartState: ReplayStartState = { ...DEFAULT_REPLAY_START_STATE, leanAmount: -1, readyHeld: true };
    const restartPoint = capture(runtime);

    const refusal = restartInputRecording(
      recording,
      { replaying: false, worldReady: true },
      () => new InputReplayRecorder(restartPoint, undefined, [], { startState: restartState }),
    );

    expect(refusal).toBeUndefined();
    expect(recording.previous).toBeUndefined();
    expect(restartPoint.character.simulation.time).toBeGreaterThan(start.character.simulation.time);
    expect(recording.recorder?.startSnapshot).toEqual(restartPoint);
    expect(recording.recorder?.startState).toEqual(restartState);
    expect(recording.recorder?.tickCount).toBe(0);
  });

  it('a restart after a column-overflow stop records again', () => {
    const { start, recording, runtime, stepper, step } = liveRecordingStepper();
    recording.recorder = new InputReplayRecorder(start);
    stepper.stopRecordingForColumnOverflow();
    expect(recording.recorder).toBeUndefined();

    restartInputRecording(
      recording,
      { replaying: false, worldReady: true },
      () => new InputReplayRecorder(capture(runtime)),
    );
    step();

    expect(recording.stoppedReason).toBeUndefined();
    expect(recording.recorder?.tickCount).toBeGreaterThan(0);
  });

  it('a restart refuses while a replay plays or before the world is ready, leaving the recording alone', () => {
    const { start, recording } = liveRecordingStepper();
    const recorder = new InputReplayRecorder(start);
    recording.recorder = recorder;
    const startRecorder = vi.fn(() => new InputReplayRecorder(start));

    const whileReplaying = restartInputRecording(recording, { replaying: true, worldReady: true }, startRecorder);
    const beforeReady = restartInputRecording(recording, { replaying: false, worldReady: false }, startRecorder);

    expect(whileReplaying).toBeTypeOf('string');
    expect(beforeReady).toBeTypeOf('string');
    expect(startRecorder).not.toHaveBeenCalled();
    expect(recording.recorder).toBe(recorder);
  });

  it('bounds the always-on recording window and retained buffers', () => {
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    while (!recorder.full) {
      recorder.recordTick(replaySample);
    }

    expect(recorder.tickCount).toBeGreaterThan(0);
    expect(recorder.retainedBufferBytes).toBeLessThanOrEqual(INPUT_REPLAY_MAX_BYTES);
  });

  it('round-trips the throw distance and exact held-item identity in replay', async () => {
    const runtime = createRuntime();
    const firearmType = [...runtime.inventory.registry.items.values()].find((def) => def.firearm)?.id;
    if (!firearmType) {
      throw new Error('Replay throw fixture needs a firearm');
    }
    const firearm = runtime.inventory.create(firearmType);
    const side = runtime.inventory.character.handedness;
    const primaryItem = runtime.inventory.hands[side];
    if (!(primaryItem && runtime.inventory.move(primaryItem, { kind: 'worn' }).ok)) {
      throw new Error('Could not clear the primary hand for the replay firearm');
    }
    if (!runtime.inventory.add(firearm, { kind: 'hand', side })) {
      throw new Error('Could not put the replay firearm in the primary hand');
    }
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start);
    recorder.queueAction('item.throw', 'down', 'play', {
      payload: {
        kind: 'item.throw',
        itemUid: firearm.uid,
        hand: side,
        distance: 2.5,
      },
    });
    recorder.recordTick(replaySample);
    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions).toMatchObject([
      { action: 'item.throw', payload: { kind: 'item.throw', itemUid: firearm.uid, hand: side, distance: 2.5 } },
    ]);
    expect(decoded.snapshot.character.inventory.hands[side]).toMatchObject({ uid: firearm.uid, type: firearm.type });
  });

  it('round-trips firearm attachment fit and removal commands from the inventory', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    const commands = [
      { kind: 'firearm.attachment.fit', firearmUid: 1, slotId: 'handguard.rail-bottom.0', attachmentUid: 2 },
      { kind: 'firearm.attachment.remove', firearmUid: 1, slotId: 'handguard.rail-bottom.0' },
    ] as const;
    for (const command of commands) {
      recorder.queueAction(command.kind, 'down', 'inventory', { payload: command });
      recorder.recordTick(replaySample);
    }

    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions.map(({ action, context, payload }) => ({ action, context, payload }))).toEqual(
      commands.map((payload) => ({ action: payload.kind, context: 'inventory', payload })),
    );
  });

  it('round-trips vehicle service commands from the opened vehicle', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    const target = {
      kind: 'vehicle' as const,
      vehicleId: 1,
      site: { id: 'site', at: [1, 2, 3] as [number, number, number], supportedBy: ['frame'], mirror: true as const },
    };
    const commands = [
      { kind: 'craft.service-part', target, operation: 'remove' },
      { kind: 'craft.service-part', target, operation: 'fit', itemUid: 2 },
    ] satisfies ReplayActionPayload[];
    for (const command of commands) {
      recorder.queueAction(command.kind, 'down', 'inventory', { payload: command });
      recorder.recordTick(replaySample);
    }

    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions.map(({ payload }) => payload)).toEqual(commands);
  });

  it('replays a vehicle part job that is started, paused and continued', async () => {
    const origin: Vec3 = [
      fixtureActorColumn[0] * CHUNK + 9,
      (scale.maxCy - 1) * CHUNK + 1,
      fixtureActorColumn[1] * CHUNK + 9,
    ];
    const runtime = createRuntime(undefined, false, undefined, {
      spawn: [origin[0] - 0.5, origin[1] + 0.0001, origin[2] + 0.5],
    });
    for (let dx = -6; dx <= 6; dx++) {
      for (let dz = -6; dz <= 6; dz++) {
        runtime.world.setBlock(origin[0] + dx, origin[1] - 1, origin[2] + dz, blockId('planks'));
      }
    }
    const { inventory } = runtime;
    const feet = inventory.dropFeet()!;
    for (const held of [inventory.hands.left, inventory.hands.right]) {
      expect(held && inventory.move(held, { kind: 'pile', pos: [feet[0] - 1, feet[1], feet[2]] }).ok).not.toBe(false);
    }
    for (const type of ['wrench', 'scissor_jack']) {
      expect(inventory.add(inventory.create(type), { kind: 'pile', pos: feet })).toBe(true);
    }
    const vehicleId = inventory.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'replay.wheel',
      // Beside the player and clear of the feet.
      origin: [origin[0] + 0.5, origin[1], origin[2] + 3],
      facing: 'n',
    });
    const { id, at, supportedBy, mirror } = inventory.vehicles
      .get(vehicleId)!
      .sites.find((entry) => entry.id === 'front_wheel_near')!;
    const site = { id, ...copyVehicleWorkPlacement({ at, supportedBy, mirror }) };
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup });
    // The job item's uid is the first the start save leaves free, so a dry run names it for Continue.
    const dry = createRuntime(start);
    expect(
      applyCommand(dry, {
        kind: 'craft.service-part',
        target: { kind: 'vehicle', vehicleId, site },
        operation: 'remove',
      }),
    ).toBeUndefined();
    const itemUid = dry.inventory.vehicles.get(vehicleId)!.work!.uid;
    const source = recordActiveSession(start, recorder, {
      forward: 0,
      commands: [
        {
          tick: 20,
          context: 'inventory',
          payload: { kind: 'craft.service-part', target: { kind: 'vehicle', vehicleId, site }, operation: 'remove' },
        },
        { tick: 40, context: 'play', payload: { kind: 'craft.stop' } },
        { tick: 60, context: 'inventory', payload: { kind: 'inventory.work', itemUid, operation: 'continue' } },
      ],
    });
    expect(source.inventory.vehicles.get(vehicleId)!.work!.uid).toBe(itemUid);
    expect(source.sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: sourceEnd.character.simulation.time });

    expect(replay.inventory.vehicles.get(vehicleId)!.work).toEqual(source.inventory.vehicles.get(vehicleId)!.work);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('round-trips the Actions tab commands: Wait and the alarm wake hour', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    const commands = [
      { kind: 'action.wait' },
      { kind: 'action.wake-hour', gameHour: 7 },
      { kind: 'action.wake-hour', gameHour: null },
    ] as const;
    for (const payload of commands) {
      recorder.queueAction(payload.kind, 'down', 'inventory', { payload });
      recorder.recordTick(replaySample);
    }

    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions).toEqual(
      commands.map((payload, tick) => ({ tick, action: payload.kind, phase: 'down', context: 'inventory', payload })),
    );
  });

  it('validates replay command identities and pickup modes', () => {
    expect(isReplayActionPayload({ kind: 'inventory.assign', slot: 0, itemUid: 0 })).toBe(false);
    expect(isReplayActionPayload({ kind: 'inventory.assign', slot: 0, itemUid: 1 })).toBe(true);
    expect(isReplayActionPayload({ kind: 'item.pickup', itemUid: 0, mode: 'wield', feet: [0, 0, 0] })).toBe(false);
    expect(isReplayActionPayload({ kind: 'item.pickup', itemUid: 1, mode: 'pocket', feet: [0, 0, 0] })).toBe(true);
    expect(isReplayActionPayload({ kind: 'item.throw', itemUid: 1, hand: 'left', distance: 2 })).toBe(true);
    expect(isReplayActionPayload({ kind: 'item.throw', itemUid: 0, hand: 'left', distance: 2 })).toBe(false);
    expect(isReplayActionPayload({ kind: 'furniture.interact', entityUid: 1 })).toBe(true);
    expect(isReplayActionPayload({ kind: 'action.wake-hour', gameHour: 23 })).toBe(true);
    expect(isReplayActionPayload({ kind: 'action.wake-hour', gameHour: 24 })).toBe(false);
    expect(isReplayActionPayload({ kind: 'action.wake-hour', gameHour: 6.5 })).toBe(false);
  });

  const castCommit = {
    kind: 'cast.commit',
    abilityId: FIXTURE_ABILITY,
    itemUid: 1,
    hand: 'left',
    origin: [0, 2, 0],
    aim: [0.6, 0, 0.8],
    heldSimSeconds: 0.5,
  } as const;

  it('admits a cast commit made of a known hand, a held source and a ray', () => {
    expect(isReplayActionPayload(castCommit)).toBe(true);
  });

  it.each([
    ['an empty ability', { abilityId: '' }],
    ['no source item', { itemUid: 0 }],
    ['an unknown hand', { hand: 'both' }],
    ['an origin off the number line', { origin: [0, Number.NaN, 0] }],
    ['an aim that is not a unit vector', { aim: [0, 0, 2] }],
    ['a negative hold', { heldSimSeconds: -1 }],
    ['an extra field', { volleys: 1 }],
  ])('refuses a cast commit with %s', (_case, change) => {
    expect(isReplayActionPayload({ ...castCommit, ...change })).toBe(false);
  });

  it.each([
    ['no coil', { itemUid: 0 }],
    ['a socket before the first', { socket: -1 }],
    ['an extra field', { farUid: 3 }],
  ])('refuses an unplug with %s', (_case, change) => {
    const unplug = { kind: 'cable.unplug', entityUid: 1, itemUid: 2, socket: 0 };
    expect(isReplayActionPayload(unplug)).toBe(true);
    expect(isReplayActionPayload({ ...unplug, ...change })).toBe(false);
  });

  it('rejects an invalid inventory payload while decoding a replay', async () => {
    const start = capture(createRuntime());
    const artifact = await encodeInputReplay(
      start,
      {
        frames: [[0, 0, 0, 0, 1, 1, 0, 0]],
        actions: [
          {
            tick: 0,
            action: 'inventory.assign',
            phase: 'down',
            context: 'inventory',
            payload: { kind: 'inventory.assign', slot: 0, itemUid: 0 },
          },
        ],
        generatedColumns: [],
        columnChanges: [],
      },
      formatWorldOptions,
      start,
    );

    await expect(decodeInputReplay(artifact, { contentLookup })).rejects.toThrow(
      'Invalid or out-of-order replay action 0',
    );
  });

  it('records controls and dispatches semantic actions at their player tick in order', async () => {
    const runtime = createRuntime();
    const start: Readonly<SaveSnapshot> = capture(runtime);
    const recorder = new InputReplayRecorder(start);
    recorder.queueAction('movement.walk-toggle', 'down', 'play');
    recorder.recordTick(replaySample);
    recorder.queueAction('movement.walk-toggle', 'up', 'play');
    recorder.queueAction('world.interact', 'down', 'play');
    recorder.recordTick({ ...replaySample, yaw: 0.5, intent: { ...replaySample.intent, forward: 0 } });

    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const seen: string[] = [];
    const player = new InputReplayPlayer(decoded.inputs, (action, sample) => {
      seen.push(`${action.phase}:${action.action}:${sample.yaw}`);
    });
    expect(player.next()).toMatchObject({ yaw: 0.4, intent: { forward: 1, sprint: true } });
    expect(player.next()).toMatchObject({ yaw: 0.5, intent: { forward: 0 } });
    expect(seen).toEqual(['down:movement.walk-toggle:0.4', 'up:movement.walk-toggle:0.5', 'down:world.interact:0.5']);
    expect(decoded.snapshot).toEqual(start);
  });

  it('round-trips throwing-stance toggle, drop and worn-light hold actions in the replay stream', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    recorder.queueAction('throw.stance.toggle', 'down', 'play');
    recorder.queueAction('item.drop', 'down', 'play');
    recorder.queueAction('light.worn-toggle', 'down', 'play');
    recorder.recordTick(replaySample);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });

    expect(decoded.inputs.actions.map(({ action, phase, context }) => [action, phase, context])).toEqual([
      ['throw.stance.toggle', 'down', 'play'],
      ['item.drop', 'down', 'play'],
      ['light.worn-toggle', 'down', 'play'],
    ]);
  });

  it('round-trips a press check chosen from the emote ring, which no key names', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    recorder.queueAction('firearm.press-check', 'down', 'play');
    recorder.recordTick(replaySample);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, start);
    const decoded = await decodeInputReplay(bytes, { contentLookup });

    expect(decoded.inputs.actions.map(({ action }) => action)).toEqual(['firearm.press-check']);
  });

  it('replays recorded compression through the replay driver', async () => {
    const runtime = createRuntime();
    expect(runtime.sim.actions.startRest('sleep', -10, 1)).toBeUndefined();
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, { frameDts: [1 / 60] });
    const inputs = recorder.copyInputs();
    expect(inputs.frames.some((frame) => sampleFromReplayFrame(frame).compression > 1)).toBe(true);

    const sourceEnd = capture(source);
    const replay = playSession(start, inputs, { endSimTimestamp: sourceEnd.character.simulation.time });

    const finalSample = sampleFromReplayFrame(inputs.frames.at(-1)!);
    expect(replay.sim.compression.c).toBe(finalSample.compression);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('records active session movement and replays between-frame commands to the same state', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder);
    expect(recorder.tickCount).toBe(96);
    expect(source.player.body.pos).not.toEqual(start.character.player.body.pos);
    expect(source.view.walk).toBe(true);
    expect(recorder.copyInputs().actions.map(({ phase }) => phase)).toEqual(['down', 'up']);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(recorder.startSnapshot, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.endStateFingerprint).toBe(await replayStateFingerprint(sourceEnd));
    expect(decoded.endSimTimestamp).toBe(sourceEnd.character.simulation.time);
    expect(source.view.yaw).not.toBe(start.character.player.yaw);
    expect(source.view.pitch).not.toBe(start.character.player.pitch);
    const replay = playSession(start, decoded.inputs);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('verifies a replay segment that starts with active aim drift', async () => {
    const prelude = createRuntime();
    advance(prelude, 12);
    const start = capture(prelude);
    expect(
      [start.character.aim.wobbleNoise.yaw, start.character.aim.wobbleNoise.pitch].some(
        (axis) => axis.raw !== 0 || axis.smooth !== 0,
      ),
    ).toBe(true);

    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder);
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));

    const startWithoutSavedDrift = structuredClone(start) as SaveSnapshot;
    Reflect.deleteProperty(startWithoutSavedDrift.character.aim, 'wobbleNoise');
    const replayWithoutSavedDrift = playSession(startWithoutSavedDrift, decoded.inputs);
    expect(await replayStateFingerprint(capture(replayWithoutSavedDrift))).not.toBe(
      await replayStateFingerprint(sourceEnd),
    );
  });

  it('round-trips UID-based inspection and inventory assignment commands to the same fingerprint', async () => {
    const runtime = createRuntime();
    const backpack = runtime.inventory.hands.right!;
    const beans = backpack.pockets?.[0]?.[0]?.item;
    if (!beans) {
      throw new Error('Replay fixture has no stable-UID inventory item');
    }
    const start = capture(runtime);
    const payloads = [
      {
        tick: 12,
        context: 'inventory' as const,
        payload: { kind: 'inventory.inspect' as const, itemUid: beans.uid },
      },
      {
        tick: 12,
        context: 'inventory' as const,
        payload: {
          kind: 'inventory.move' as const,
          itemUid: beans.uid,
          target: runtime.inventory.targetState({ kind: 'pile', pos: runtime.player.body.pos }),
          count: 1,
        },
      },
      {
        tick: 12,
        context: 'inventory' as const,
        payload: { kind: 'inventory.assign' as const, slot: 1, itemUid: beans.uid },
      },
    ];
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, { commands: payloads });
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions.flatMap(({ payload }) => (payload ? [payload] : []))).toEqual(
      payloads.map(({ payload }) => payload),
    );
    expect(source.quickbar.slots[1]).toBe(beans.uid);
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(replay.inventory.itemByUid(beans.uid)?.uid).toBe(beans.uid);
    expect(replay.quickbar.slots[1]).toBe(beans.uid);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays an occupied-slot inventory swap to the same state', async () => {
    const runtime = createRuntime();
    const backpack = runtime.inventory.hands.right!;
    if (!runtime.inventory.move(backpack, { kind: 'worn' }).ok) {
      throw new Error('Replay swap fixture could not wear its backpack');
    }
    const first = runtime.inventory.create('rag', 1, 1);
    const second = runtime.inventory.create('rag', 1, 0.4);
    const firstSpot = { kind: 'pocket', owner: backpack, pocket: 0, at: { x: 4, y: 0, rotated: false } } as const;
    const secondSpot = { kind: 'pocket', owner: backpack, pocket: 0, at: { x: 4, y: 1, rotated: false } } as const;
    if (!(runtime.inventory.add(first, firstSpot) && runtime.inventory.add(second, secondSpot))) {
      throw new Error('Replay swap fixture could not place both items');
    }
    const start = capture(runtime);
    const swapPlan = runtime.inventory.plan(first, secondSpot);
    if (!swapPlan.ok) {
      throw new Error(`Replay swap fixture could not plan its swap: ${swapPlan.reason}`);
    }
    const command = {
      tick: 12,
      context: 'inventory' as const,
      payload: {
        kind: 'inventory.move' as const,
        itemUid: first.uid,
        target: runtime.inventory.targetState(secondSpot),
        count: 1,
      },
    };
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, {
      commands: [command],
      recordedTicks: 12 + Math.ceil(swapPlan.durationSimSeconds * PHYSICS_RATE) + PHYSICS_RATE,
    });
    const sourceEnd = capture(source);
    const sourceFirst = source.inventory.itemByUid(first.uid)!;
    const sourceSecond = source.inventory.itemByUid(second.uid)!;
    expect(source.inventory.locate(sourceFirst)).toMatchObject({
      kind: 'pocket',
      owner: { uid: backpack.uid },
      placed: { x: 4, y: 1 },
    });
    expect(source.inventory.locate(sourceSecond)).toMatchObject({
      kind: 'pocket',
      owner: { uid: backpack.uid },
      placed: { x: 4, y: 0 },
    });

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays a skill-scaled inventory move and its completed practice award', async () => {
    const runtime = createRuntime();
    runtime.session.character.skills.inventory_management = 9;
    const backpack = runtime.inventory.hands.right!;
    const start = capture(runtime);
    const initialPractice = runtime.session.character.practice.inventory_management!;
    const command = {
      tick: 12,
      context: 'inventory' as const,
      payload: {
        kind: 'inventory.move' as const,
        itemUid: backpack.uid,
        target: runtime.inventory.targetState({ kind: 'worn' }),
        count: 1,
      },
    };
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, { commands: [command], frameDts: [0.1] });
    const sourceEnd = capture(source);
    const moved = source.inventory.itemByUid(backpack.uid);
    if (!moved) {
      throw new Error('Replay fixture lost the moved item');
    }
    expect(source.inventory.locate(moved)?.kind).toBe('worn');
    expect(source.session.character.practice.inventory_management).toBeGreaterThan(initialPractice);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays scaled unpacking and a furniture search in real reach with their completed practice awards', async () => {
    const [actorCx, actorCz] = fixtureActorColumn;
    const column: [number, number] = [actorCx + 10, actorCz + 10];
    const probe = createRuntime(undefined, false, [column]);
    const cupboardDef = probe.inventory.registry.furniture.get('kitchen_cupboard')!;
    const [width, , depth] = cupboardDef.size;
    // The player stands still beside the cupboard on level ground, so the real reach decides the search.
    const site = levelSite(probe.world, column, width + 1, depth);
    const { ground, north } = site;
    const initial = createRuntime(undefined, false, [column], { spawn: [site.x + 0.5, ground, site.z + 0.5] });
    initial.session.character.skills.inventory_management = 5;
    const backpack = initial.inventory.hands.right;
    if (!(backpack && initial.inventory.move(backpack, { kind: 'worn' }).ok)) {
      throw new Error('Could not free the hand for the replay unpack fixture');
    }
    const box = initial.inventory.create('shotshell_box');
    if (!initial.inventory.add(box, { kind: 'hand', side: 'right' })) {
      throw new Error('Could not hold the replay unpack fixture box');
    }
    const cupboard = initial.inventory.furnish({
      type: cupboardDef.id,
      pos: [site.x + 2, ground, north],
      size: cupboardDef.size,
      facing: 'n',
    });
    if (!cupboard) {
      throw new Error('Could not create the replay furniture fixture');
    }
    const start = capture(initial);
    const initialPractice = initial.session.character.practice.inventory_management!;
    const command = {
      tick: 72,
      context: 'inventory' as const,
      payload: { kind: 'inventory.search' as const, entityUid: cupboard.uid },
    };
    const useDominant = (runtime: ReturnType<typeof createRuntime>) => {
      const held = runtime.inventory.hands.right;
      if (!held) {
        throw new Error('Replay unpack fixture lost its held box');
      }
      const refusal = runtime.session.unpacking.activate(held);
      if (refusal) {
        throw new Error(`Replay unpack was refused: ${refusal}`);
      }
    };
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, {
      commands: [command],
      recordedTicks: 220,
      forward: 0,
      initialColumns: [column],
      useDominantAtTick: 12,
      useDominant,
    });
    const sourceEnd = capture(source);
    expect(source.inventory.itemByUid(box.uid)).toBeUndefined();
    expect(source.entities.byUid(cupboard.uid)?.searched).toBe(true);
    expect(source.session.character.practice.inventory_management).toBeGreaterThan(initialPractice);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      initialColumns: [column],
      useDominant,
    });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays a furniture lift and put-down to the same piece, place and fingerprint', async () => {
    const [actorCx, actorCz] = fixtureActorColumn;
    const column: [number, number] = [actorCx + 10, actorCz + 10];
    const probe = createRuntime(undefined, false, [column]);
    const crate = probe.inventory.registry.furniture.get('crate')!;
    const [width, , depth] = crate.size;
    // The player stands still between the piece and its put-down spot, all on one level, so the real
    // reach decides both moves.
    const site = levelSite(probe.world, column, width + 1, depth);
    const { ground, north } = site;
    const initial = createRuntime(undefined, false, [column], { spawn: [site.x + 0.5, ground, site.z + 0.5] });
    const { inventory } = initial;
    if (
      !(
        inventory.move(inventory.hands.right!, { kind: 'worn' }).ok &&
        inventory.move(inventory.hands.left!, { kind: 'pile', pos: [site.x, ground, site.z] }).ok
      )
    ) {
      throw new Error('Could not free the hands for the replay lift fixture');
    }
    const piece = inventory.furnish({
      type: crate.id,
      pos: [site.x + 2, ground, north],
      size: crate.size,
      facing: 'n',
    });
    if (!piece) {
      throw new Error('Could not create the replay lift fixture');
    }
    const start = capture(initial);
    const putDown: [number, number, number] = [site.x - 1 - width, ground, north];
    const aimed: [number, number, number] = [
      putDown[0] + Math.floor(width / 2),
      ground,
      putDown[2] + Math.floor(depth / 2),
    ];
    const commands = [
      { tick: 24, context: 'play' as const, payload: { kind: 'furniture.lift' as const, entityUid: piece.uid } },
      { tick: 72, context: 'play' as const, payload: { kind: 'furniture.place' as const, pos: aimed } },
    ];
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, {
      commands,
      recordedTicks: 120,
      forward: 0,
      initialColumns: [column],
    });
    const sourceEnd = capture(source);
    const placed = source.entities.byUid(piece.uid)!;
    expect(source.entities.carrying()).toBeUndefined();
    expect(placed.carried).toBe(false);
    expect(placed.pos).toEqual(putDown);
    expect(source.entities.at(...placed.pos)).toBe(placed);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      initialColumns: [column],
    });
    const replayed = replay.entities.byUid(piece.uid)!;
    expect(replay.entities.carrying()).toBeUndefined();
    expect(replayed).toMatchObject({ carried: false, pos: placed.pos });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays craft start, stop and continue commands to the same fingerprint', async () => {
    const { runtime, recipe } = createCraftReplayFixture();
    const start = capture(runtime);
    const payloads = [
      { tick: 0, context: 'play' as const, payload: { kind: 'craft.start', recipeId: recipe.id } as const },
      { tick: 0, context: 'play' as const, payload: { kind: 'craft.stop' } as const },
      { tick: 0, context: 'play' as const, payload: { kind: 'craft.continue' } as const },
      { tick: 0, context: 'play' as const, payload: { kind: 'craft.stop' } as const },
    ];
    const recorder = new InputReplayRecorder(start);
    const source = recordActiveSession(start, recorder, { commands: payloads, frameDts: [1 / 60] });
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.actions.map(({ action }) => action).filter((action) => action.startsWith('craft.'))).toEqual([
      'craft.start',
      'craft.stop',
      'craft.continue',
      'craft.stop',
    ]);
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(replay.session.crafting.currentUid).toBe(source.session.crafting.currentUid);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays R loading a magazine round by round, fitting it, charging and removing it to the same inventory and rifle', async () => {
    const { runtime, magazine, rifle } = createRifleReplayFixture();
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start);
    const source = recordReloadSteps(start, recorder, [
      { gesture: 'firearm.load' },
      { gesture: 'firearm.load' },
      { payload: { kind: 'inventory.to-hands', itemUid: rifle.uid, feet: [...runtime.player.body.pos] } },
      { gesture: 'firearm.load' },
      { gesture: 'firearm.rack' },
      { gesture: 'firearm.remove' },
    ]);
    const charged = (end: ReturnType<typeof createRuntime>) => {
      const held = end.inventory.itemByUid(rifle.uid)!;
      const removed = end.inventory.itemByUid(magazine.uid)!;
      return {
        fitted: held.slots?.magazine?.uid,
        chamber: held.firearm?.chamber,
        magazineAt: end.inventory.locate(removed)?.kind,
        left: removed.cartridges,
      };
    };
    expect(charged(source)).toEqual({
      fitted: undefined,
      chamber: 'round',
      magazineAt: 'pocket',
      left: [expect.any(String)],
    });

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(charged(replay)).toEqual(charged(source));
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays pump racking without a known landing surface without creating a floating shell pile', async () => {
    const loads = 3;
    const { runtime, pump, shell } = createPumpReplayFixture(loads);
    const start = capture(runtime);
    const recorder = new InputReplayRecorder(start);
    const load = { gesture: 'firearm.load' } as const;
    const source = recordHeldRack(start, recorder, pump.uid, [load, load, { gesture: 'firearm.rack' }, load]);
    const racked = (end: ReturnType<typeof createRuntime>) => ({
      gun: end.inventory.itemByUid(pump.uid)?.firearm,
      onGround: [...end.inventory.piles.values()]
        .flatMap((pile) => pile.items)
        .reduce((sum, { item }) => sum + (item.type === shell ? item.count : 0), 0),
    });
    expect(racked(source)).toEqual({ gun: expect.objectContaining({ chamber: 'empty', tube: [] }), onGround: 0 });

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    // The rack that chambers the first shell, then one held rack per shell taken out.
    expect(decoded.inputs.actions.filter(({ action }) => action === 'firearm.rack')).toHaveLength(1 + loads);
    const replay = playSession(start, decoded.inputs, { endSimTimestamp: decoded.endSimTimestamp });
    expect(racked(replay)).toEqual(racked(source));
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays movement skips captured while the player column was unready', async () => {
    const start = capture(createRuntime());
    const recorder = new InputReplayRecorder(start);
    let readyTick = 0;
    const playerColumn = [toChunk(start.character.player.body.pos[0]), toChunk(start.character.player.body.pos[2])];
    const source = recordActiveSession(start, recorder, {
      ready: (x, z) => {
        if (toChunk(x) !== playerColumn[0] || toChunk(z) !== playerColumn[1]) {
          return true;
        }
        const tick = readyTick;
        readyTick += 1;
        return tick % 4 !== 0;
      },
    });
    source.session.frame(1 / 120);
    expect(recorder.tickCount).toBe(96);
    const inputs = recorder.copyInputs();
    expect(inputs.frames.some((frame) => !sampleFromReplayFrame(frame).worldReady)).toBe(true);
    const sourceEnd = capture(source);
    const replay = playSession(start, inputs, { endSimTimestamp: sourceEnd.character.simulation.time });

    expect(source.player.body.pos).not.toEqual(start.character.player.body.pos);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('rolls an overflowing column batch into the next replay segment', async () => {
    const initialColumn: [number, number] = [100, 100];
    const loadedColumn: [number, number] = [101, 100];
    const start = capture(createRuntime(undefined, false, [initialColumn]));
    let recorder = new InputReplayRecorder(start, 2, [initialColumn], { columnChangeEventLimit: 2 });
    const source = createRuntime(start, false, [initialColumn], {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    source.sim.paused = false;
    const unloadTime = source.sim.time;
    recorder.queueColumnChange({
      cx: initialColumn[0],
      cz: initialColumn[1],
      generated: false,
      simTimestamp: unloadTime,
    });
    removeFixtureColumn(source, ...initialColumn);
    source.session.onColumnUnload(...initialColumn);
    source.session.frame(1 / 60);
    const previous = recorder.copyInputs();

    const batchTime = source.sim.time;
    recorder.queueColumnChange({ cx: loadedColumn[0], cz: loadedColumn[1], generated: true, simTimestamp: batchTime });
    addFixtureColumn(source, ...loadedColumn);
    source.session.onColumn(loadedColumn[0], loadedColumn[1], fixtureSite);
    recorder.queueColumnChange({ cx: loadedColumn[0], cz: loadedColumn[1], generated: false, simTimestamp: batchTime });
    removeFixtureColumn(source, ...loadedColumn);
    source.session.onColumnUnload(...loadedColumn);
    expect(recorder.columnChangesWouldOverflow).toBe(true);

    recorder = rolloverInputReplayRecorder(recorder, capture(source), []);
    source.session.frame(1 / 60);
    const joined = joinInputReplayWindows(previous, recorder.copyInputs());
    expect(joined.columnChanges).toEqual([
      [0, initialColumn[0], initialColumn[1], false, unloadTime, 1],
      [1, loadedColumn[0], loadedColumn[1], true, batchTime, 1],
      [1, loadedColumn[0], loadedColumn[1], false, batchTime, 1],
    ]);

    const sourceEnd = capture(source);
    const replay = playSession(start, joined, {
      endSimTimestamp: sourceEnd.character.simulation.time,
      initialColumns: [initialColumn],
    });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('preserves ordered load and unload effects when action capacity rolls a window without a player tick', () => {
    const start = capture(createRuntime());
    const previous = new InputReplayRecorder(start, 2);
    previous.recordTick(replaySample);
    while (!previous.full) {
      previous.queueAction('movement.walk-toggle', 'down', 'play');
    }
    previous.queueColumnChange({ cx: 7, cz: -4, generated: true, simTimestamp: 0 });
    previous.queueColumnChange({ cx: 7, cz: -4, generated: false, simTimestamp: 0 });

    expect(previous.full).toBe(true);
    const next = rolloverInputReplayRecorder(previous, start);
    next.recordTick(replaySample);

    const joined = joinInputReplayWindows(previous.copyInputs(), next.copyInputs());
    expect(joined.columnChanges).toEqual([
      [1, 7, -4, true, 0, 1],
      [1, 7, -4, false, 0, 1],
    ]);
    const player = new InputReplayPlayer(joined, () => undefined);
    player.takePreparedColumnChanges();
    player.next();
    expect(player.takePreparedColumnChanges()).toEqual([
      [1, 7, -4, true, 0, 1],
      [1, 7, -4, false, 0, 1],
    ]);
  });

  it('keeps a toggle already in the rollover snapshot at the previous seam, so each segment verifies', async () => {
    const start = capture(createRuntime());
    const ticksPerWindow = 2;
    let recorder = new InputReplayRecorder(start, ticksPerWindow);
    let queuedAtBoundary = false;
    let source!: ReturnType<typeof createRuntime>;
    source = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        if (recorder.tickCount === ticksPerWindow && !queuedAtBoundary) {
          dispatchWalkToggle(source, 'down', recorder);
          queuedAtBoundary = true;
        }
        return live;
      },
    });
    source.sim.paused = false;
    source.view.intent.forward = 0;
    while (!recorder.full) {
      source.session.frame(1 / 30);
    }
    const previousRecorder = recorder;
    const nextStart = capture(source);
    recorder = rolloverInputReplayRecorder(previousRecorder, nextStart);
    while (recorder.tickCount < 2) {
      source.session.frame(1 / 30);
    }

    const current = recorder.copyInputs();
    const previous = previousRecorder.copyInputs();
    const inputs = joinInputReplayWindows(previous, current);
    const sourceEnd = capture(source);
    expect(previous.actions).toContainEqual({
      tick: ticksPerWindow,
      action: 'movement.walk-toggle',
      phase: 'down',
      context: 'play',
    });
    expect(current.actions).toEqual([]);
    const boundaryReplay = await encodeInputReplay(start, previous, formatWorldOptions, nextStart);
    const decodedBoundary = await decodeInputReplay(boundaryReplay, { contentLookup });
    expect(decodedBoundary.inputs.actions).toContainEqual({
      tick: ticksPerWindow,
      action: 'movement.walk-toggle',
      phase: 'down',
      context: 'play',
    });

    const previousReplay = playSession(start, previous, {
      endSimTimestamp: nextStart.character.simulation.time,
    });
    expect(await replayStateFingerprint(capture(previousReplay))).toBe(await replayStateFingerprint(nextStart));
    const joinedReplay = playSession(start, inputs, {
      endSimTimestamp: sourceEnd.character.simulation.time,
    });
    expect(await replayStateFingerprint(capture(joinedReplay))).toBe(await replayStateFingerprint(sourceEnd));
    const segmentReplay = playSession(nextStart, current, {
      endSimTimestamp: sourceEnd.character.simulation.time,
    });
    expect(await replayStateFingerprint(capture(segmentReplay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('keeps actions outside the snapshot at tick zero of the next segment', () => {
    const start = capture(createRuntime());
    const previous = new InputReplayRecorder(start, 1);
    previous.recordTick(replaySample);
    const actions = ['aim.ads-toggle', 'throw.stance.toggle', 'stance.ready', 'ui.inventory-toggle'] as const;
    for (const action of actions) {
      previous.queueAction(action, 'down', 'play');
    }

    const next = rolloverInputReplayRecorder(previous, start);
    next.recordTick(replaySample);
    expect(next.copyInputs().actions.map(({ tick, action }) => [tick, action])).toEqual(
      actions.map((action) => [0, action]),
    );
  });

  it('preserves a payload on an action declared in the rollover snapshot', () => {
    const runtime = createRuntime();
    const hand = runtime.inventory.character.handedness;
    const heldItem = runtime.inventory.hands[hand];
    if (!heldItem) {
      throw new Error('Snapshot action fixture needs a held item');
    }
    const payload: ReplayActionPayload = {
      kind: 'item.throw',
      itemUid: heldItem.uid,
      hand,
      distance: 2.5,
    };
    const start = capture(runtime);
    const previous = new InputReplayRecorder(start, 1);
    previous.recordTick(replaySample);
    previous.queueAction('item.throw', 'down', 'play', { payload, inSnapshot: true });

    rolloverInputReplayRecorder(previous, start);
    expect(previous.copyInputs().actions).toEqual([
      { tick: 1, action: 'item.throw', phase: 'down', context: 'play', payload },
    ]);
  });

  it('replays a dominant use from a standalone segment whose start is in throwing stance', async () => {
    const initial = createRuntime();
    const start = capture(initial);
    const startState: ReplayStartState = {
      leanAmount: 0,
      throwingStance: true,
      readyHeld: false,
      aimingDownSights: false,
      inventoryOpen: false,
    };
    const throwDominantItem = (runtime: ReturnType<typeof createRuntime>): void => {
      const held = runtime.inventory.hands[dominantSide(runtime.session.character)];
      if (held && !runtime.inventory.move(held, { kind: 'pile', pos: runtime.player.body.pos }).ok) {
        throw new Error('Could not throw the dominant held item');
      }
    };
    const previousRecorder = new InputReplayRecorder(start, 1);
    previousRecorder.recordTick(replaySample);
    previousRecorder.queueAction('throw.stance.toggle', 'down', 'play', { inSnapshot: true });
    const recorder = rolloverInputReplayRecorder(previousRecorder, start, [], startState);
    const throwingStance = true;
    const source = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        const sampled = { ...live, intent: { ...live.intent, useDominant: true } };
        recorder.recordTick(sampled, compression);
        return sampled;
      },
      useDominant: () =>
        routeDominantUse(
          throwingStance,
          () => throwDominantItem(source),
          () => undefined,
        ),
    });
    source.sim.paused = false;
    source.view.intent.forward = 1;
    source.session.frame(1 / 60);
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    const standaloneReplay = playSession(decoded.snapshot, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      startState: decoded.startState,
    });

    expect(previousRecorder.copyInputs().actions).toContainEqual({
      tick: 1,
      action: 'throw.stance.toggle',
      phase: 'down',
      context: 'play',
    });
    expect(decoded.startState).toEqual(startState);
    expect(recorder.tickCount).toBeGreaterThan(0);
    expect(await replayStateFingerprint(capture(standaloneReplay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays a released cast on its recorded tick to the same state, paying for it once', async () => {
    const setup = createRuntime(undefined, false, undefined, { registry: castRegistry });
    setup.session.character.initializeMagic(fixtureMagicGrants());
    const side = 'left';
    const { inventory } = setup;
    inventory.move(inventory.hands[side]!, { kind: 'pile', pos: [...setup.player.body.pos] });
    if (!inventory.add(inventory.create(FIXTURE_WAND), { kind: 'hand', side })) {
      throw new Error('Replay cast fixture could not hold the wand');
    }
    const start = capture(setup);
    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup: castContentLookup });
    const nextTick = new PlayerTickActions();
    const source = createRuntime(start, false, undefined, {
      registry: castRegistry,
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        nextTick.applyAtNextTick();
        return live;
      },
    });
    source.sim.paused = false;
    const spends = vi.spyOn(source.session.character, 'spend');
    expect(source.session.beginCast(side).kind).toBe('preparing');
    while (!source.session.castCharge.ready(source.sim.time)) {
      source.session.frame(1 / 60);
    }
    const results: CastResult[] = [];
    source.session.releaseCast(
      { yaw: source.view.yaw, pitch: source.view.pitch },
      {
        enqueue: (commit) => nextTick.enqueue(commit),
        record: (attempt) => {
          recorder.queueAction('cast.commit', 'down', 'play', { payload: castCommitPayload(attempt) });
        },
        onResult: (result) => results.push(result),
      },
    );
    const released = recorder.tickCount;
    while (recorder.tickCount < released + 4) {
      source.session.frame(1 / 60);
    }
    expect(results.map(({ kind }) => kind)).toEqual(['accepted']);
    const sourceEnd = capture(source);
    expect(sourceEnd.world.actors.castVolleys).toHaveLength(1);

    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, { contentLookup: castContentLookup });
    let replaySpends: MockInstance | undefined;
    const replay = playSession(decoded.snapshot, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      startState: decoded.startState,
      registry: castRegistry,
      onCreated: (runtime) => {
        replaySpends = vi.spyOn(runtime.session.character, 'spend');
      },
    });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
    expect(spends).toHaveBeenCalledTimes(1);
    expect(replaySpends).toHaveBeenCalledTimes(1);
  });

  it('rolls a deferred throw into the next segment, which verifies alone and joined', async () => {
    const start = capture(createRuntime());
    const ticksPerWindow = 1;
    let recorder = new InputReplayRecorder(start, ticksPerWindow);
    let pendingThrow: ReplayActionPayload | undefined;
    let source!: ReturnType<typeof createRuntime>;
    source = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        if (pendingThrow) {
          const reason = applyCommand(source, pendingThrow, (itemUid) => {
            const item = source.inventory.itemByUid(itemUid);
            if (!(item && source.inventory.consume(item))) {
              throw new Error('Replay throw fixture could not consume the held item');
            }
          });
          if (reason) {
            throw new Error(`Source throw refused: ${reason}`);
          }
          pendingThrow = undefined;
        }
        return live;
      },
    });
    source.sim.paused = false;
    while (recorder.tickCount < ticksPerWindow) {
      source.session.frame(1 / 30);
    }
    const side = source.inventory.character.handedness;
    const heldItem = source.inventory.hands[side];
    if (!heldItem) {
      throw new Error('Replay throw fixture needs a held item');
    }
    const payload: ReplayActionPayload = {
      kind: 'item.throw',
      itemUid: heldItem.uid,
      hand: side,
      distance: 2.5,
    };
    const previousRecorder = recorder;
    previousRecorder.queueAction(payload.kind, 'down', 'play', { payload });
    const nextStart = capture(source);
    recorder = rolloverInputReplayRecorder(previousRecorder, nextStart);
    pendingThrow = payload;
    while (recorder.tickCount < 1) {
      source.session.frame(1 / 30);
    }

    const sourceEnd = capture(source);
    const current = recorder.copyInputs();
    const previous = previousRecorder.copyInputs();
    expect(current.actions).toEqual([{ tick: 0, action: 'item.throw', phase: 'down', context: 'play', payload }]);
    const joined = joinInputReplayWindows(previous, current);
    const previousReplay = playSession(start, previous, {
      endSimTimestamp: nextStart.character.simulation.time,
    });
    expect(await replayStateFingerprint(capture(previousReplay))).toBe(await replayStateFingerprint(nextStart));
    const discardThrownItem = (runtime: ReturnType<typeof createRuntime>, itemUid: number): void => {
      const item = runtime.inventory.itemByUid(itemUid);
      if (!(item && runtime.inventory.consume(item))) {
        throw new Error('Replay throw fixture could not consume the held item');
      }
    };
    const standaloneReplay = playSession(nextStart, current, {
      endSimTimestamp: sourceEnd.character.simulation.time,
      throwItem: (runtime, itemUid) => discardThrownItem(runtime, itemUid),
    });
    const joinedReplay = playSession(start, joined, {
      endSimTimestamp: sourceEnd.character.simulation.time,
      throwItem: (runtime, itemUid) => discardThrownItem(runtime, itemUid),
    });
    expect(await replayStateFingerprint(capture(standaloneReplay))).toBe(await replayStateFingerprint(sourceEnd));
    expect(await replayStateFingerprint(capture(joinedReplay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('preserves end state when a multi-tick frame crosses the recording window seam', async () => {
    const start = capture(createRuntime());
    const ticksPerWindow = 121;
    let recorder = new InputReplayRecorder(start, ticksPerWindow);
    let previous: ReplayInputData | undefined;
    const source = createRuntime(start, false, undefined, {
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    source.sim.paused = false;
    source.view.intent.forward = 1;
    for (let frame = 0; frame < 100; frame += 1) {
      source.session.frame(1 / 30);
      if (frame === 59) {
        dispatchWalkToggle(source, 'down', recorder);
      }
      if (recorder.full) {
        previous = recorder.copyInputs();
        recorder = new InputReplayRecorder(capture(source), ticksPerWindow);
      }
    }

    const inputs = joinInputReplayWindows(previous, recorder.copyInputs());
    const replay = playSession(start, inputs);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(capture(source)));
  });

  it('replay fingerprints preserve sub-tick and full-tick simulation-time differences', async () => {
    const baseline = capture(createRuntime());
    const subTick = structuredClone(baseline);
    subTick.character.simulation.time += 1 / (PHYSICS_RATE * 4);
    const nextTick = structuredClone(baseline);
    nextTick.character.simulation.time += 1 / PHYSICS_RATE;

    const baselineFingerprint = await replayStateFingerprint(baseline);
    expect(await replayStateFingerprint(subTick)).not.toBe(baselineFingerprint);
    expect(await replayStateFingerprint(nextTick)).not.toBe(baselineFingerprint);
  });

  it('replay export allows an unmodified held gun but refuses any per-type override', () => {
    const { session, inventory } = createRuntime();
    const backpack = inventory.hands.right!;
    const flashlight = inventory.hands.left!;
    expect(inventory.move(backpack, { kind: 'worn' }).ok).toBe(true);
    expect(inventory.move(flashlight, { kind: 'pocket', owner: backpack, pocket: 0 }).ok).toBe(true);
    const heldGun = inventory.create('pump_shotgun');
    expect(inventory.add(heldGun, { kind: 'hand', side: 'right' })).toBe(true);
    const content = session.firearmsSkillZeroHandling;
    let encoded = false;
    const exportReplay = () =>
      withReplayExportGuard(session.hasFirearmHandlingOverrides(), () => {
        encoded = true;
        return new Uint8Array([1]);
      });

    expect(session.hasFirearmHandlingOverrides()).toBe(false);
    expect(exportReplay()).toEqual(new Uint8Array([1]));
    encoded = false;
    const overridden = {
      ...content,
      singleShot: { ...content.singleShot, variance: content.singleShot.variance + 1 },
    };
    session.setFirearmsSkillZeroHandling(overridden);
    expect(session.hasFirearmHandlingOverrides()).toBe(true);
    expect(() => exportReplay()).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);
    const futureField = {
      ...content,
      singleShot: { ...content.singleShot, perGunFactor: 2 },
    } as typeof content;
    session.setFirearmsSkillZeroHandling(futureField);
    expect(session.hasFirearmHandlingOverrides()).toBe(true);
    expect(() => exportReplay()).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);
    expect(encoded).toBe(false);
    session.setFirearmsSkillZeroHandling(content);
    expect(session.hasFirearmHandlingOverrides()).toBe(true);
    expect(() => exportReplay()).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);

    const unheldRuntime = createRuntime();
    const unheldGun = unheldRuntime.inventory.create('rifle_ak');
    expect(unheldRuntime.inventory.add(unheldGun, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const unheldContent = unheldRuntime.session.firearms.skillZeroHandlingFor(unheldGun.uid);
    expect(
      unheldRuntime.session.firearms.setSkillZeroHandlingFor(unheldGun.uid, {
        ...unheldContent,
        singleShot: { ...unheldContent.singleShot, variance: unheldContent.singleShot.variance + 1 },
      }),
    ).toBe(true);
    expect(unheldRuntime.session.hasFirearmHandlingOverrides()).toBe(true);
    let unheldEncoded = false;
    expect(() =>
      withReplayExportGuard(unheldRuntime.session.hasFirearmHandlingOverrides(), () => {
        unheldEncoded = true;
        return new Uint8Array([1]);
      }),
    ).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);
    expect(unheldEncoded).toBe(false);

    const flatRuntime = createRuntime(undefined, false, undefined, { wobbleFlatOverride: 0 });
    expect(flatRuntime.session.hasFirearmHandlingOverrides()).toBe(true);
    expect(() =>
      withReplayExportGuard(flatRuntime.session.hasFirearmHandlingOverrides(), () => new Uint8Array([1])),
    ).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);

    const scaledRuntime = createRuntime(undefined, false, undefined, { wobbleNoiseScaleOverride: 2 });
    expect(scaledRuntime.session.hasFirearmHandlingOverrides()).toBe(true);
    expect(() =>
      withReplayExportGuard(scaledRuntime.session.hasFirearmHandlingOverrides(), () => new Uint8Array([1])),
    ).toThrow(REPLAY_EXPORT_OVERRIDE_MESSAGE);
  });

  it('rejects a replay whose embedded start save has an incompatible simulation identity', async () => {
    const runtime = createRuntime();
    const start = capture(runtime);
    const incompatibleVersion = { ...formatVersion, simulationHash: 'b'.repeat(64) };
    const startSave = await encodeSave(start, {
      generation: 1,
      worldOptions: formatWorldOptions,
      version: incompatibleVersion,
    });
    const artifact = encodeFixtureReplay(startSave, {
      frames: [[0, 0, 0, 0, 1, 1, 0, 0]],
      actions: [],
      generatedColumns: [],
      columnChanges: [],
    });
    await expect(decodeInputReplay(artifact, { contentLookup })).rejects.toThrow(INCOMPATIBLE_SAVE);
  });

  const registryWithPowerTick = (baseReg: Registry, tickSimSeconds: number): Registry => {
    const [tuningId, tuning] = [...baseReg.powerTuning.entries()][0]!;
    return {
      ...baseReg,
      powerTuning: new Map(baseReg.powerTuning).set(tuningId, { ...tuning, tickSimSeconds }),
    };
  };

  const coldStorageMidFrameFixture = (column: ReplayGeneratedColumn) => {
    const foodReg = registryWithPowerTick(foodFixtureRegistry(registry), 1);
    const genDef = foodReg.furniture.get('fuel_generator')!;
    const fridgeDef = foodReg.furniture.get('fridge')!;
    const customRegistry: Registry = {
      ...foodReg,
      powerDevices: new Map(foodReg.powerDevices).set('fixture_midframe_gen', {
        id: 'fixture_midframe_gen',
        kind: 'generator',
        priority: 0,
        outputWatts: 1000,
        burnLitresPerGameHour: 1,
      }),
      furniture: new Map(foodReg.furniture)
        .set('fixture_midframe_gen', {
          ...genDef,
          id: 'fixture_midframe_gen',
          size: [1, 1, 1],
          shape: undefined,
          massKg: 5,
          power: { device: 'fixture_midframe_gen', fuelLitres: 10, enabled: true },
        })
        .set('fixture_midframe_fridge', {
          ...fridgeDef,
          id: 'fixture_midframe_fridge',
          size: [1, 1, 1],
          shape: undefined,
          massKg: 5,
          coldFoodRate: 0.25,
          power: { device: 'house_fridge', fuelLitres: 0, enabled: true },
        }),
    };
    const [cx, cz] = column;
    const genPos: Vec3 = [cx * CHUNK + 2, 1, cz * CHUNK + 2];
    const fridgePos: Vec3 = [cx * CHUNK + 4, 1, cz * CHUNK + 2];
    const genSpec = {
      type: 'fixture_midframe_gen',
      pos: genPos,
      size: [1, 1, 1] as [number, number, number],
      facing: 'n' as const,
    };
    const fridgeSpec = {
      type: 'fixture_midframe_fridge',
      pos: fridgePos,
      size: [1, 1, 1] as [number, number, number],
      facing: 'n' as const,
    };
    const powerDevices: NonNullable<NonNullable<Parameters<typeof createRuntime>[3]>['powerDevices']> = [
      { type: 'fixture_midframe_gen', pos: genPos, grid: 'midframe_grid', entitySpec: genSpec },
      { type: 'fixture_midframe_fridge', pos: fridgePos, grid: 'midframe_grid', entitySpec: fridgeSpec },
    ];
    const stockedSite: Site = {
      ...fixtureSite,
      furnitureIn: (colX, colZ) =>
        colX === cx && colZ === cz
          ? [
              { spec: genSpec, loot: [] },
              {
                spec: fridgeSpec,
                loot: [{ type: fixtureFood.id, count: 1, condition: 1 }],
                fixedCount: 1,
              },
            ]
          : [],
      lootPointsIn: () => [],
      supplySourcesIn: () => [[cx, cz]],
      actorsIn: () => [],
      hordesIn: () => [],
    };
    return { customRegistry, powerDevices, stockedSite };
  };

  const tryStreamMidFrameColumn = ({
    source,
    recorder,
    generatedColumns,
    column,
    site,
  }: {
    source: ReturnType<typeof createRuntime>;
    recorder: InputReplayRecorder;
    generatedColumns: Set<string>;
    column: ReplayGeneratedColumn;
    site: Site;
  }): boolean => {
    const playerDone = source.sim.scheduler.snapshotState().systems.find(({ id }) => id === 'player')!.done;
    if (recorder.tickCount < 5 || source.sim.time - playerDone < 0.004) {
      return false;
    }
    const [cx, cz] = column;
    addFixtureColumn(source, cx, cz);
    source.session.onColumn(cx, cz, site);
    generatedColumns.add(`${cx},${cz}`);
    recorder.queueColumnChange({
      cx,
      cz,
      generated: true,
      simTimestamp: source.sim.time,
      simCompression: source.sim.lastFrameCompression,
    });
    return true;
  };

  /**
   * Streams one column before a mid-frame simulation step, matching
   * `packages/presentation/src/presentation/play.ts`, `prepareStreaming`.
   */
  const recordWithMidFrameColumnArrival = async ({
    column,
    site,
    recordedTicks,
    customRegistry,
    powerDevices,
  }: {
    column: ReplayGeneratedColumn;
    site: Site;
    recordedTicks: number;
    customRegistry?: Registry;
    powerDevices?: NonNullable<Parameters<typeof createRuntime>[3]>['powerDevices'];
  }) => {
    const activeRegistry = customRegistry ?? registry;
    const runtimeOptions = {
      registry: activeRegistry,
      ...(powerDevices ? { powerDevices } : {}),
    };
    const start = capture(createRuntime(undefined, false, undefined, runtimeOptions));
    const generatedColumns = new Set<string>();
    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: (...query) => lookupSaveContent(activeRegistry, ...query),
    });
    const source = createRuntime(start, false, undefined, {
      ...runtimeOptions,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    source.sim.paused = false;
    source.view.intent.forward = 1;
    const frameDts = [1 / 90, 1 / 75, 1 / 120];
    let arrivedBetweenTicks = false;
    for (let frame = 0; recorder.tickCount < recordedTicks; frame += 1) {
      if (!arrivedBetweenTicks) {
        arrivedBetweenTicks = tryStreamMidFrameColumn({ source, recorder, generatedColumns, column, site });
      }
      advanceLiveFrame(source.sim, realDuration(frameDts[frame % frameDts.length]!), undefined, (simDt, until) =>
        source.session.frame(simDt, until),
      );
      if (frame > 400) {
        throw new Error('Mid-frame column arrival fixture did not finish its ticks');
      }
    }
    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(activeRegistry, ...query),
    });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: site,
      ...runtimeOptions,
    });
    return { arrivedBetweenTicks, start, source, sourceEnd, replay, replayEnd: capture(replay) };
  };

  it('replays an empty column arriving mid-frame before the first power tick', async () => {
    const column: ReplayGeneratedColumn = [40, 40];
    const emptySite: Site = {
      ...fixtureSite,
      furnitureIn: () => [],
      lootPointsIn: () => [],
      supplySourcesIn: () => [],
      actorsIn: () => [],
      hordesIn: () => [],
    };
    const { arrivedBetweenTicks, start, sourceEnd, replayEnd } = await recordWithMidFrameColumnArrival({
      column,
      site: emptySite,
      recordedTicks: 30,
      customRegistry: registryWithPowerTick(registry, 1),
    });
    expect(arrivedBetweenTicks).toBe(true);
    expect(sourceEnd.world.power!.atGameMilliseconds).toBe(start.world.power!.atGameMilliseconds);
    expect(await replayStateFingerprint(replayEnd)).toBe(await replayStateFingerprint(sourceEnd));
  });

  it.each([30, 75])('replays a stocked cold-storage column arriving mid-frame over %i ticks', async (recordedTicks) => {
    const column: ReplayGeneratedColumn = [40, 40];
    const { customRegistry, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
    const { arrivedBetweenTicks, source, sourceEnd, replay, replayEnd } = await recordWithMidFrameColumnArrival({
      column,
      site: stockedSite,
      recordedTicks,
      customRegistry,
      powerDevices,
    });
    expect(arrivedBetweenTicks).toBe(true);
    const sourceFood = [...source.inventory.items()].find(({ item }) => item.type === fixtureFood.id)?.item;
    const replayFood = [...replay.inventory.items()].find(({ item }) => item.type === fixtureFood.id)?.item;
    expect(sourceFood?.foodExposure?.settledAtGameMilliseconds).toBeGreaterThan(0);
    if (recordedTicks >= 75) {
      expect(sourceFood!.foodExposure!.gameMilliseconds).toBeLessThan(
        sourceFood!.foodExposure!.settledAtGameMilliseconds,
      );
    }
    expect(replayFood?.foodExposure).toEqual(sourceFood?.foodExposure);
    expect(await replayStateFingerprint(replayEnd)).toBe(await replayStateFingerprint(sourceEnd));
  });

  it.each([0, 0.002])(
    'replays a stocked column arriving after a mid-frame recording start plus %d s sub-tick advance',
    async (extraSubTickSeconds) => {
      const column: ReplayGeneratedColumn = [40, 40];
      const { customRegistry, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
      const pre = createRuntime(undefined, false, undefined, { registry: customRegistry, powerDevices });
      expect(pre.inventory.add(pre.inventory.create(fixtureFood.id), { kind: 'pile', pos: pre.player.body.pos })).toBe(
        true,
      );
      pre.sim.paused = false;
      pre.session.frame(0.01);
      const start = capture(pre);

      const recorder = new InputReplayRecorder(start, undefined, [], {
        contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
      });
      const generatedColumns = new Set<string>();
      const source = createRuntime(start, false, undefined, {
        registry: customRegistry,
        powerDevices,
        actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
        sampleAtPlayerTick: (_tick, live, _time, compression) => {
          recorder.recordTick(live, compression);
          return live;
        },
      });
      source.sim.paused = false;
      if (extraSubTickSeconds > 0) {
        source.session.frame(extraSubTickSeconds);
      }
      addFixtureColumn(source, ...column);
      source.session.onColumn(column[0], column[1], stockedSite);
      generatedColumns.add(`${column[0]},${column[1]}`);
      recorder.queueColumnChange({
        cx: column[0],
        cz: column[1],
        generated: true,
        simTimestamp: source.sim.time,
        simCompression: source.sim.lastFrameCompression,
      });
      source.session.frame(1 / 60);

      const sourceEnd = capture(source);
      const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
      const decoded = await decodeInputReplay(bytes, {
        contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
      });
      const replay = playSession(start, decoded.inputs, {
        endSimTimestamp: decoded.endSimTimestamp,
        endCompression: decoded.endCompression,
        initialColumnSite: stockedSite,
        registry: customRegistry,
        powerDevices,
      });
      const replayEnd = capture(replay);
      expect(replayEnd.world.power!.atGameMilliseconds).toBe(sourceEnd.world.power!.atGameMilliseconds);
      expect(await replayStateFingerprint(replayEnd)).toBe(await replayStateFingerprint(sourceEnd));
    },
  );

  it('replays a stocked column arriving after a non-aligned power tick inside the first player tick', async () => {
    const column: ReplayGeneratedColumn = [40, 40];
    const { customRegistry: baseCold, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
    const fastPowerRegistry = registryWithPowerTick(baseCold, 0.01);
    const start = capture(createRuntime(undefined, false, undefined, { registry: fastPowerRegistry, powerDevices }));
    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: (...query) => lookupSaveContent(fastPowerRegistry, ...query),
    });
    const generatedColumns = new Set<string>();
    const source = createRuntime(start, false, undefined, {
      registry: fastPowerRegistry,
      powerDevices,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, _time, compression) => {
        recorder.recordTick(live, compression);
        return live;
      },
    });
    source.sim.paused = false;
    source.session.frame(0.012);
    expect(source.session.power!.network.gameMilliseconds).toBeGreaterThan(0);
    addFixtureColumn(source, ...column);
    source.session.onColumn(column[0], column[1], stockedSite);
    generatedColumns.add(`${column[0]},${column[1]}`);
    recorder.queueColumnChange({
      cx: column[0],
      cz: column[1],
      generated: true,
      simTimestamp: source.sim.time,
      simCompression: source.sim.lastFrameCompression,
    });
    source.session.frame(0.005);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(fastPowerRegistry, ...query),
    });
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: stockedSite,
      registry: fastPowerRegistry,
      powerDevices,
    });
    const replayEnd = capture(replay);
    expect(replayEnd.world.power!.atGameMilliseconds).toBe(sourceEnd.world.power!.atGameMilliseconds);
    expect(await replayStateFingerprint(replayEnd)).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays a stocked column arriving during the end remainder after the last recorded tick', async () => {
    const column: ReplayGeneratedColumn = [40, 40];
    const { customRegistry, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
    const start = capture(createRuntime(undefined, false, undefined, { registry: customRegistry, powerDevices }));
    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const generatedColumns = new Set<string>();
    const source = createRuntime(start, false, undefined, {
      registry: customRegistry,
      powerDevices,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        recorder.recordTick(live, compression, time);
        return live;
      },
    });
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    source.sim.paused = false;
    for (let tick = 0; tick < 5; tick += 1) {
      source.session.frame(1 / 60);
    }
    source.session.frame(0.005);
    const arrivalSimTimestamp = source.sim.time;
    addFixtureColumn(source, ...column);
    source.session.onColumn(column[0], column[1], stockedSite);
    generatedColumns.add(`${column[0]},${column[1]}`);
    recorder.queueColumnChange({
      cx: column[0],
      cz: column[1],
      generated: true,
      simTimestamp: arrivalSimTimestamp,
      simCompression: source.sim.lastFrameCompression,
    });
    source.session.frame(0.003);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, sourceEnd);
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    expect(decoded.inputs.columnChanges).toEqual([[5, column[0], column[1], true, arrivalSimTimestamp, 1]]);
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: stockedSite,
      registry: customRegistry,
      powerDevices,
    });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('replays a column arriving after a ramping-compression frame with no player tick without firing an extra needs tick', async () => {
    const column: ReplayGeneratedColumn = [40, 40];
    const { customRegistry, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
    const pre = createRuntime(undefined, false, undefined, { registry: customRegistry, powerDevices });
    pre.sim.paused = false;
    for (let tick = 0; tick < 59; tick += 1) {
      pre.session.frame(1 / 60);
    }
    pre.session.frame(0.015);
    expect(pre.sim.scheduler.tickCounts().get('needs')).toBe(0);
    expect(pre.sim.compress().ok).toBe(true);
    const start = capture(pre);

    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const generatedColumns = new Set<string>();
    const source = createRuntime(start, false, undefined, {
      registry: customRegistry,
      powerDevices,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        recorder.recordTick(live, compression, time);
        return live;
      },
    });
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    source.sim.paused = false;
    // Frame 1: crosses player tick at t = 1.0 with a slight ramp (c ~ 1.008), leaving needs un-fired.
    advanceLiveFrame(source.sim, realDuration(0.002), undefined, (simDt, until) => source.session.frame(simDt, until));
    const ticksAfterFirstFrame = recorder.tickCount;
    const [, , , , , prevTickCompression] = recorder.copyInputs().frames[ticksAfterFirstFrame - 1]!;
    expect(ticksAfterFirstFrame).toBe(1);
    expect(prevTickCompression).toBeGreaterThan(1);

    // Frame 2: ramps compression further without hitting the next player tick; sim.time passes prevTickCompression.
    advanceLiveFrame(source.sim, realDuration(0.01), undefined, (simDt, until) => source.session.frame(simDt, until));
    expect(recorder.tickCount).toBe(ticksAfterFirstFrame);
    const arrivalSimTimestamp = source.sim.time;
    const arrivalCompression = source.sim.lastFrameCompression;
    expect(arrivalSimTimestamp).toBeGreaterThan(prevTickCompression);
    expect(arrivalCompression).toBeGreaterThan(arrivalSimTimestamp);
    expect(source.sim.scheduler.tickCounts().get('needs')).toBe(0);

    // Export at the end remainder right after frame 2 to verify endCompression without another player tick.
    const remainderEnd = capture(source);
    const remainderBytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: arrivalCompression },
      formatWorldOptions,
      remainderEnd,
    );
    const decodedRemainder = await decodeInputReplay(remainderBytes, {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    expect(decodedRemainder.endCompression).toBe(arrivalCompression);
    const replayRemainder = playSession(start, decodedRemainder.inputs, {
      endSimTimestamp: decodedRemainder.endSimTimestamp,
      endCompression: decodedRemainder.endCompression,
      initialColumnSite: stockedSite,
      registry: customRegistry,
      powerDevices,
    });
    expect(replayRemainder.sim.scheduler.tickCounts().get('needs')).toBe(0);
    expect(await replayStateFingerprint(capture(replayRemainder))).toBe(await replayStateFingerprint(remainderEnd));

    // Stream a column at that sub-tick point, then run one more frame crossing the next player tick.
    addFixtureColumn(source, ...column);
    source.session.onColumn(column[0], column[1], stockedSite);
    generatedColumns.add(`${column[0]},${column[1]}`);
    recorder.queueColumnChange({
      cx: column[0],
      cz: column[1],
      generated: true,
      simTimestamp: arrivalSimTimestamp,
      simCompression: arrivalCompression,
    });
    advanceLiveFrame(source.sim, realDuration(0.01), undefined, (simDt, until) => source.session.frame(simDt, until));
    expect(recorder.tickCount).toBeGreaterThan(ticksAfterFirstFrame);
    expect(source.sim.scheduler.tickCounts().get('needs')).toBe(0);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: source.sim.lastFrameCompression },
      formatWorldOptions,
      sourceEnd,
    );
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    expect(decoded.inputs.columnChanges).toEqual([
      [ticksAfterFirstFrame, column[0], column[1], true, arrivalSimTimestamp, arrivalCompression],
    ]);
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: stockedSite,
      registry: customRegistry,
      powerDevices,
    });
    expect(replay.sim.scheduler.tickCounts().get('needs')).toBe(0);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('preserves intervening ramp-down compression boundaries across end remainder and column arrival', async () => {
    const column: ReplayGeneratedColumn = [40, 40];
    const { customRegistry, powerDevices, stockedSite } = coldStorageMidFrameFixture(column);
    const pre = createRuntime(undefined, false, undefined, { registry: customRegistry, powerDevices });
    pre.sim.paused = false;
    const targetC1 = 1.0015;
    const targetRampDt1 = 0.006;
    expect(pre.sim.compress().ok).toBe(true);
    // Restored ramp-down without an active long action uses uncompressed default cap = 1, so size pre-stop c for that rate.
    const restoredRampCap = 1;
    const minCBeforeStop = targetC1 * Math.exp((restoredRampCap / 3) * targetRampDt1);
    while (pre.sim.compression.c < minCBeforeStop) {
      advanceLiveFrame(pre.sim, realDuration(0.0005), undefined, (simDt, until) => pre.session.frame(simDt, until));
    }
    pre.sim.compression.stop();
    const beforeBoundary = 59 / 60 + 0.014;
    expect(pre.sim.time).toBeLessThan(beforeBoundary);
    pre.session.frame(beforeBoundary - pre.sim.time);
    expect(pre.sim.scheduler.tickCounts().get('needs')).toBe(0);
    const start = capture(pre);

    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const generatedColumns = new Set<string>();
    const source = createRuntime(start, false, undefined, {
      registry: customRegistry,
      powerDevices,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        recorder.recordTick(live, compression, time);
        return live;
      },
    });
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    source.sim.paused = false;

    // Frame 1 ramps down to c > 1: crosses the player tick at 1.000, fires needs at c > 1, and ends before the next player tick.
    const rampDt1 = Math.log(source.sim.compression.c / targetC1) / (source.sim.compression.limits.cap / 3);
    advanceLiveFrame(source.sim, realDuration(rampDt1), undefined, (simDt, until) =>
      source.session.frame(simDt, until),
    );
    const c1 = source.sim.lastFrameCompression;
    const t1 = source.sim.time;
    const ticksAfterFrame1 = recorder.tickCount;
    expect(ticksAfterFrame1).toBe(1);
    expect(c1).toBeGreaterThan(1);
    expect(t1).toBeGreaterThan(c1);
    expect(t1).toBeLessThan(61 / 60);
    const needsCursor1 = source.sim.scheduler.snapshotState().systems.find(({ id }) => id === 'needs')!;
    expect(needsCursor1.ticks).toBe(1);
    expect(needsCursor1.done).toBeCloseTo(c1, 9);

    // Frame 2 finishes ramping down to c = 1 without reaching the next player tick.
    const rampDt2 = Math.log(c1) / (source.sim.compression.limits.cap / 3) + 0.0005;
    advanceLiveFrame(source.sim, realDuration(rampDt2), undefined, (simDt, until) =>
      source.session.frame(simDt, until),
    );
    expect(recorder.tickCount).toBe(ticksAfterFrame1);
    expect(source.sim.lastFrameCompression).toBe(1);
    expect(source.sim.time).toBeGreaterThan(t1);
    expect(source.sim.time).toBeLessThan(61 / 60);

    // Case A: exporting right after Frame 2 must preserve Frame 1's (t1, c1) advance boundary.
    const remainderEnd = capture(source);
    const remainderBytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: source.sim.lastFrameCompression },
      formatWorldOptions,
      remainderEnd,
    );
    const decodedRemainder = await decodeInputReplay(remainderBytes, {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    expect(decodedRemainder.inputs.advanceSteps).toEqual([[ticksAfterFrame1, t1, c1, 0]]);
    const replayRemainder = playSession(start, decodedRemainder.inputs, {
      endSimTimestamp: decodedRemainder.endSimTimestamp,
      endCompression: decodedRemainder.endCompression,
      initialColumnSite: stockedSite,
      registry: customRegistry,
      powerDevices,
    });
    expect(replayRemainder.sim.scheduler.snapshotState().systems).toEqual(source.sim.scheduler.snapshotState().systems);
    expect(await replayStateFingerprint(capture(replayRemainder))).toBe(await replayStateFingerprint(remainderEnd));

    // Case B: streaming a column at Frame 2's time (c = 1) then running Frame 3 across the next player tick.
    const arrivalSimTimestamp = source.sim.time;
    addFixtureColumn(source, ...column);
    source.session.onColumn(column[0], column[1], stockedSite);
    generatedColumns.add(`${column[0]},${column[1]}`);
    recordStreamedColumnChange(recording, {
      cx: column[0],
      cz: column[1],
      generated: true,
      simTimestamp: arrivalSimTimestamp,
      simCompression: source.sim.lastFrameCompression,
    });
    advanceLiveFrame(source.sim, realDuration(0.01), undefined, (simDt, until) => source.session.frame(simDt, until));
    expect(recorder.tickCount).toBeGreaterThan(ticksAfterFrame1);

    const sourceEnd = capture(source);
    const bytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: source.sim.lastFrameCompression },
      formatWorldOptions,
      sourceEnd,
    );
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => lookupSaveContent(customRegistry, ...query),
    });
    expect(decoded.inputs.advanceSteps).toEqual([[ticksAfterFrame1, t1, c1, 0]]);
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: stockedSite,
      registry: customRegistry,
      powerDevices,
    });
    expect(replay.sim.scheduler.snapshotState().systems).toEqual(source.sim.scheduler.snapshotState().systems);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  const prepareRampDownDehydration = () => {
    const baseBody = registry.body.get('player')!;
    const dehydratedRegistry = registryWithPlayerBodyTuning({
      ...baseBody,
      needs: {
        ...baseBody.needs,
        spawn: { ...baseBody.needs.spawn, hydration: 0 },
      },
    });
    const dehydratedLookup = (...query: Parameters<typeof contentLookup>) =>
      lookupSaveContent(dehydratedRegistry, ...query);

    const pre = createRuntime(undefined, false, undefined, { registry: dehydratedRegistry });
    pre.sim.paused = false;
    pre.sim.hurt(pre.sim.body.health - 0.01, 'test');
    pre.session.frame(0.01);
    const targetC1 = 1.005;
    const targetRampDt1 = 0.004;
    if (!pre.sim.compress().ok) {
      throw new Error('Expected compression to start for dehydration fixture');
    }
    const minCBeforeStop = targetC1 * Math.exp((1 / 3) * targetRampDt1);
    while (pre.sim.compression.c < minCBeforeStop) {
      advanceLiveFrame(pre.sim, realDuration(0.0001), undefined, (simDt, until) => pre.session.frame(simDt, until));
    }
    pre.sim.compression.stop();
    const expectedRampDt1 = Math.log(pre.sim.compression.c / targetC1) / (1 / 3);
    const beforeBoundary = 1.003 - expectedRampDt1 * targetC1;
    if (!(beforeBoundary > 59 / 60 && beforeBoundary < 1 && pre.sim.time < beforeBoundary)) {
      throw new Error(`Invalid dehydration fixture boundary ${beforeBoundary} at sim time ${pre.sim.time}`);
    }
    pre.session.frame(beforeBoundary - pre.sim.time);
    if (pre.sim.scheduler.tickCounts().get('needs') !== 0 || pre.sim.dead !== undefined) {
      throw new Error('Expected player alive before first needs tick');
    }
    return { dehydratedRegistry, dehydratedLookup, targetC1, start: capture(pre) };
  };

  it('replays zero-duration scheduler work when ramp-down makes fatal dehydration immediately due', async () => {
    const { dehydratedRegistry, dehydratedLookup, targetC1, start } = prepareRampDownDehydration();

    // Also verifies per-window advance-step headroom: with advanceStepLimit: 1, frame 2's compression change takes
    // the nominal slot and the terminal fatal zero-duration tick uses the per-window headroom before death freeze.
    const recorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: dehydratedLookup,
      advanceStepLimit: 1,
    });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const source = createRuntime(start, false, undefined, {
      registry: dehydratedRegistry,
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        if (!recording.frozen) {
          recording.recorder?.recordTick(live, compression, time);
        }
        return live;
      },
    });
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    let deathSnapshot: Readonly<SaveSnapshot> | undefined;
    const stepper = createSimulationStepper({
      sim: source.sim,
      advance: (simDt, until) => source.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording,
      captureSnapshot: () => deathSnapshot ?? capture(source),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });

    // Frame 1 ramps down to c1 ~ 1.005: crosses player tick at 1.000 and ends around 1.003 with needs still pending.
    const rampDt1 = Math.log(source.sim.compression.c / targetC1) / (source.sim.compression.limits.cap / 3);
    stepper.step(realDuration(rampDt1), { menuPaused: false });
    const c1 = source.sim.lastFrameCompression;
    const t1 = source.sim.time;
    const ticksAfterFrame1 = recorder.tickCount;
    expect(ticksAfterFrame1).toBe(1);
    expect(t1).toBeGreaterThan(1);
    expect(c1).toBeGreaterThan(t1);
    expect(recorder.full).toBe(false);
    expect(source.sim.scheduler.tickCounts().get('needs')).toBe(0);
    expect(source.sim.dead).toBeUndefined();

    // Frame 2 drops to 1×: needs becomes immediately due at 1.000, kills the player, and halts at t1 with zero time advance.
    const rampDt2 = Math.log(c1) / (source.sim.compression.limits.cap / 3) + 0.0005;
    stepper.step(realDuration(rampDt2), { menuPaused: false });
    expect(source.sim.dead).toBeDefined();
    expect(recording.frozen).toBe(true);
    expect(recording.stoppedReason).toBeUndefined();
    expect(recorder.advanceStepsOverflowed).toBe(false);
    expect(source.sim.time).toBe(t1);
    expect(source.sim.scheduler.tickCounts().get('needs')).toBe(1);
    expect(recorder.tickCount).toBe(ticksAfterFrame1);
    deathSnapshot = capture(source);

    const bytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: recording.frozenEndCompression },
      formatWorldOptions,
      deathSnapshot,
    );
    const decoded = await decodeInputReplay(bytes, { contentLookup: dehydratedLookup });
    expect(decoded.inputs.advanceSteps).toEqual([
      [ticksAfterFrame1, t1, c1, 0],
      [ticksAfterFrame1, t1, 1, 0],
    ]);

    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      registry: dehydratedRegistry,
    });
    expect(replay.sim.dead).toEqual(source.sim.dead);
    expect(replay.sim.scheduler.snapshotState().systems).toEqual(source.sim.scheduler.snapshotState().systems);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(deathSnapshot));
  });

  it('replays consecutive same-compression halts when a 1× job finishes at the same timestamp as a fatal body tick', async () => {
    const baseBody = registry.body.get('player')!;
    const bleedRegistry = registryWithPlayerBodyTuning({
      ...baseBody,
      bleeding: {
        ...baseBody.bleeding,
        blockCompressionAtLossPerSimSecond: simRate(0),
        tiers: baseBody.bleeding.tiers.map((tier, index) => ({
          ...tier,
          bloodLossPerSimSecond: simRate((index + 1) * 100),
        })),
      },
    });
    const bleedLookup = (...query: Parameters<typeof contentLookup>) => lookupSaveContent(bleedRegistry, ...query);
    const dressingDef = [...bleedRegistry.items.values()].find((item) => item.treatment?.bleeding !== undefined);
    expect(dressingDef).toBeDefined();

    const pre = createRuntime(undefined, false, undefined, { registry: bleedRegistry });
    pre.sim.paused = false;
    if (pre.inventory.hands.right) {
      expect(pre.inventory.move(pre.inventory.hands.right, { kind: 'pile', pos: pre.player.body.pos }).ok).toBe(true);
    }
    const dressing = pre.inventory.create(dressingDef!.id);
    expect(pre.inventory.add(dressing, { kind: 'hand', side: 'right' })).toBe(true);
    pre.sim.body.impact(1, 'leftArm', { bleeding: 1 });
    pre.sim.body.impact(1, 'rightArm', { bleeding: 1 });
    expect(pre.sim.actions.beginTreatment('rightArm', dressing.uid, dressing.type, 1)).toBeUndefined();
    expect(pre.sim.compression.c).toBe(1);
    pre.session.frame(0.98);
    expect(pre.sim.scheduler.tickCounts().get('long-action')).toBe(0);
    expect(pre.sim.scheduler.tickCounts().get('body')).toBe(0);
    expect(pre.sim.dead).toBeUndefined();
    const start = capture(pre);

    const recorder = new InputReplayRecorder(start, undefined, [], { contentLookup: bleedLookup });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const source = createRuntime(start, false, undefined, {
      registry: bleedRegistry,
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        if (!recording.frozen) {
          recording.recorder?.recordTick(live, compression, time);
        }
        return live;
      },
    });
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    let deathSnapshot: Readonly<SaveSnapshot> | undefined;
    const stepper = createSimulationStepper({
      sim: source.sim,
      advance: (simDt, until) => source.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording,
      captureSnapshot: () => deathSnapshot ?? capture(source),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });

    // Frame 1 at 1×: crosses player tick at 59/60, then completes the rightArm treatment at t = 1 and halts before body runs.
    stepper.step(realDuration(0.03), { menuPaused: false });
    const ticksAfterFrame1 = recorder.tickCount;
    expect(ticksAfterFrame1).toBe(1);
    expect(source.sim.time).toBe(1);
    expect(source.sim.lastFrameCompression).toBe(1);
    expect(source.sim.actions.job).toBeUndefined();
    expect(source.sim.scheduler.tickCounts().get('body')).toBe(0);
    expect(source.sim.dead).toBeUndefined();

    // Frame 2 at 1× (same compression): runs the coincident fatal body tick at t = 1 with zero time advance.
    stepper.step(realDuration(0.02), { menuPaused: false });
    expect(source.sim.dead).toBeDefined();
    expect(recording.frozen).toBe(true);
    expect(source.sim.time).toBe(1);
    expect(source.sim.lastFrameCompression).toBe(1);
    expect(source.sim.scheduler.tickCounts().get('body')).toBe(1);
    expect(recorder.tickCount).toBe(ticksAfterFrame1);
    deathSnapshot = capture(source);

    const bytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: recording.frozenEndCompression },
      formatWorldOptions,
      deathSnapshot,
    );
    const decoded = await decodeInputReplay(bytes, { contentLookup: bleedLookup });
    expect(decoded.inputs.advanceSteps).toEqual([
      [ticksAfterFrame1, 1, 1, 0],
      [ticksAfterFrame1, 1, 1, 0],
    ]);

    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      registry: bleedRegistry,
    });
    expect(replay.sim.dead).toEqual(source.sim.dead);
    expect(replay.sim.scheduler.snapshotState().systems).toEqual(source.sim.scheduler.snapshotState().systems);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(deathSnapshot));
  });

  it('stops recording explicitly when advance-step headroom overflows', () => {
    const { dehydratedRegistry, dehydratedLookup, targetC1, start } = prepareRampDownDehydration();

    const overflowRecorder = new InputReplayRecorder(start, undefined, [], {
      contentLookup: dehydratedLookup,
      advanceStepLimit: 1,
    });
    // Exhaust all 3 buffer slots (advanceStepLimit + 2) without rolling over.
    for (let i = 0; i < 3; i += 1) {
      overflowRecorder.noteFrameAdvanceStart(start.character.simulation.time, 1);
      overflowRecorder.noteFrameAdvanceEnd(start.character.simulation.time, 1, true);
    }
    expect(overflowRecorder.advanceStepsOverflowed).toBe(false);
    const overflowRecording: InputRecording = {
      recorder: overflowRecorder,
      previous: undefined,
      stoppedReason: undefined,
    };
    const overflowSource = createRuntime(start, false, undefined, {
      registry: dehydratedRegistry,
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        if (!overflowRecording.frozen) {
          overflowRecording.recorder?.recordTick(live, compression, time);
        }
        return live;
      },
    });
    overflowSource.sim.onFrameAdvance = (event) => recordFrameAdvance(overflowRecording, event);
    const overflowStepper = createSimulationStepper({
      sim: overflowSource.sim,
      advance: (simDt, until) => overflowSource.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording: overflowRecording,
      captureSnapshot: () => capture(overflowSource),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    const rampDt1 =
      Math.log(overflowSource.sim.compression.c / targetC1) / (overflowSource.sim.compression.limits.cap / 3);
    const overflowResult = overflowStepper.step(realDuration(rampDt1), { menuPaused: false });
    expect(overflowRecorder.advanceStepsOverflowed).toBe(true);
    expect(overflowRecording.recorder).toBeUndefined();
    expect(overflowRecording.stoppedReason).toBeTypeOf('string');
    expect(overflowRecording.stoppedReason!.length).toBeGreaterThan(0);
    expect(overflowResult.events.some(({ text }) => text.length > 0)).toBe(true);
  });

  it('replays a coincident actors interruption and column arrival at the player tick timestamp in order', async () => {
    const [playerCx, playerCz] = fixtureActorColumn;
    const initialColumns: ReplayGeneratedColumn[] = [];
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        initialColumns.push([playerCx + dx, playerCz + dz]);
      }
    }
    const streamColumn: ReplayGeneratedColumn = [playerCx + 2, playerCz];
    const probe = createRuntime(
      undefined,
      false,
      initialColumns.map(([cx, cz]) => [cx, cz]),
    );
    const site = levelSite(probe.world, [playerCx, playerCz], 4, 4);
    const spawn: Vec3 = [site.x + 0.5, site.ground, site.z + 0.5];
    const pre = createRuntime(
      undefined,
      false,
      initialColumns.map(([cx, cz]) => [cx, cz]),
      { spawn },
    );
    pre.sim.paused = false;
    // Place a shambler immediately adjacent to the player so its melee hit interrupts compressed time on an actors tick.
    const shamblerType = registry.actors.get('shambler')!;
    pre.actors.add(shamblerType, [spawn[0] + 1, spawn[1], spawn[2]], [-1, 0, 0]);
    expect(pre.sim.compress().ok).toBe(true);
    const start = capture(pre);

    const streamMarker: ActorSpawn = {
      type: 'shambler',
      pos: [streamColumn[0] * CHUNK + 1.5, site.ground, streamColumn[1] * CHUNK + 1.5],
    };
    const streamSite: Site = {
      terrain: fixtureSite.terrain,
      spawn: fixtureSite.spawn,
      supplySourcesIn: (area) => fixtureSite.supplySourcesIn(area),
      lootPointsIn: (columnX, columnZ) => fixtureSite.lootPointsIn(columnX, columnZ),
      furnitureIn: (columnX, columnZ) => fixtureSite.furnitureIn(columnX, columnZ),
      actorsIn: (columnX, columnZ) =>
        columnX === streamColumn[0] && columnZ === streamColumn[1]
          ? [streamMarker]
          : fixtureSite.actorsIn(columnX, columnZ),
      hordesIn: (columnX, columnZ) => fixtureSite.hordesIn(columnX, columnZ),
    };

    const recorder = new InputReplayRecorder(start, undefined, initialColumns, { contentLookup });
    const recording: InputRecording = { recorder, previous: undefined, stoppedReason: undefined };
    const generatedColumns = new Set(initialColumns.map(([cx, cz]) => `${cx},${cz}`));
    const source = createRuntime(
      start,
      false,
      initialColumns.map(([cx, cz]) => [cx, cz]),
      {
        actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
        sampleAtPlayerTick: (_tick, live, time, compression) => {
          recorder.recordTick(live, compression, time);
          return live;
        },
      },
    );
    source.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    source.sim.paused = false;

    for (let step = 0; source.sim.compression.interruption === undefined && step < 240; step += 1) {
      advanceLiveFrame(source.sim, realDuration(1 / 60), undefined, (simDt, until) =>
        source.session.frame(simDt, until),
      );
    }
    expect(source.sim.compression.interruption).toBeDefined();
    const haltSimTimestamp = source.sim.time;
    const haltCompression = source.sim.lastFrameCompression;
    const haltTickIndex = recorder.tickCount;
    expect(haltCompression).toBeGreaterThan(1);
    expect(source.sim.compression.c).toBe(1);
    expect(haltSimTimestamp).toBeCloseTo(source.sim.scheduler.nextTickEnd('player', 1), 9);

    // Stream a column right at the coincident halt boundary before the pending player tick resumes at 1×.
    addFixtureColumn(source, ...streamColumn);
    source.session.onColumn(streamColumn[0], streamColumn[1], streamSite);
    generatedColumns.add(`${streamColumn[0]},${streamColumn[1]}`);
    recordStreamedColumnChange(recording, {
      cx: streamColumn[0],
      cz: streamColumn[1],
      generated: true,
      simTimestamp: haltSimTimestamp,
      simCompression: haltCompression,
    });

    // Resume live frames so the pending player tick at haltSimTimestamp runs under 1× after the column arrives.
    for (let step = 0; step < 3; step += 1) {
      advanceLiveFrame(source.sim, realDuration(1 / 60), undefined, (simDt, until) =>
        source.session.frame(simDt, until),
      );
    }
    expect(recorder.tickCount).toBeGreaterThan(haltTickIndex);
    const sourceEnd = capture(source);

    const bytes = await encodeInputReplay(
      start,
      { ...recorder.copyInputs(), endCompression: source.sim.lastFrameCompression },
      formatWorldOptions,
      sourceEnd,
    );
    const decoded = await decodeInputReplay(bytes, { contentLookup });
    expect(decoded.inputs.columnChanges).toEqual([
      [haltTickIndex, streamColumn[0], streamColumn[1], true, haltSimTimestamp, haltCompression],
    ]);
    expect(sampleFromReplayFrame(decoded.inputs.frames[haltTickIndex]!).compression).toBe(1);

    let columnLoadObserved:
      | { readonly interrupted: boolean; readonly playerTicks: number; readonly actorTicks: number }
      | undefined;
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      initialColumnSite: streamSite,
      onColumnLoad: (cx, cz, runtime) => {
        if (cx === streamColumn[0] && cz === streamColumn[1]) {
          columnLoadObserved = {
            interrupted: runtime.sim.compression.interruption !== undefined,
            playerTicks: runtime.sim.scheduler.tickCounts().get('player') ?? 0,
            actorTicks: runtime.sim.scheduler.tickCounts().get('actors') ?? 0,
          };
        }
      },
    });
    expect(columnLoadObserved).toEqual({
      interrupted: true,
      playerTicks: haltTickIndex,
      actorTicks: expect.any(Number),
    });
    expect(replay.sim.compression.interruption).toBe(source.sim.compression.interruption);
    expect(replay.sim.scheduler.snapshotState().systems).toEqual(source.sim.scheduler.snapshotState().systems);
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(sourceEnd));
  });

  it('freezes input recording at the death checkpoint so post-death streaming does not break export', async () => {
    const baseBody = registry.body.get('player')!;
    const dehydratedRegistry = registryWithPlayerBodyTuning({
      ...baseBody,
      needs: {
        ...baseBody.needs,
        spawn: { ...baseBody.needs.spawn, hydration: 0 },
      },
    });
    const dehydratedLookup = (...query: Parameters<typeof contentLookup>) =>
      lookupSaveContent(dehydratedRegistry, ...query);
    const pre = createRuntime(undefined, false, undefined, { registry: dehydratedRegistry });
    pre.sim.paused = false;
    pre.session.frame(0.9);
    pre.sim.hurt(pre.sim.body.health - 0.01, 'test');
    const start = capture(pre);
    const recording: InputRecording = { recorder: undefined, previous: undefined, stoppedReason: undefined };
    const generatedColumns = new Set<string>();
    const runtime = createRuntime(start, false, undefined, {
      registry: dehydratedRegistry,
      actorReady: (x, z) => generatedColumnsReady(generatedColumns, x, z),
      sampleAtPlayerTick: (_tick, live, time, compression) => {
        if (!recording.frozen) {
          recording.recorder?.recordTick(live, compression, time);
        }
        return live;
      },
    });
    runtime.sim.onFrameAdvance = (event) => recordFrameAdvance(recording, event);
    recording.recorder = new InputReplayRecorder(start, undefined, [], { contentLookup: dehydratedLookup });
    let deathSnapshot: Readonly<SaveSnapshot> | undefined;
    const captureSnapshot = () => deathSnapshot ?? capture(runtime);
    const stepper = createSimulationStepper({
      sim: runtime.sim,
      advance: (simDt, until) => runtime.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording,
      captureSnapshot,
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });

    stepper.step(realDuration(1 / 30), { menuPaused: false });
    const liveColumn: ReplayGeneratedColumn = [40, 40];
    addFixtureColumn(runtime, ...liveColumn);
    runtime.session.onColumn(liveColumn[0], liveColumn[1], fixtureSite);
    generatedColumns.add(`${liveColumn[0]},${liveColumn[1]}`);
    recordStreamedColumnChange(recording, {
      cx: liveColumn[0],
      cz: liveColumn[1],
      generated: true,
      simTimestamp: runtime.sim.time,
      simCompression: runtime.sim.lastFrameCompression,
    });
    for (let stepIndex = 0; !runtime.sim.dead && stepIndex < 20; stepIndex += 1) {
      stepper.step(realDuration(1 / 30), { menuPaused: false });
    }
    expect(runtime.sim.dead).toBeDefined();
    expect(recording.frozen).toBe(true);
    deathSnapshot = capture(runtime);

    // Same-timestamp and post-death streamed columns must both be ignored once frozen.
    const sameTimeColumn: ReplayGeneratedColumn = [41, 41];
    recordStreamedColumnChange(recording, {
      cx: sameTimeColumn[0],
      cz: sameTimeColumn[1],
      generated: true,
      simTimestamp: deathSnapshot.character.simulation.time,
      simCompression: runtime.sim.lastFrameCompression,
    });
    stepper.step(realDuration(1 / 30), { menuPaused: false });
    expect(runtime.sim.time).toBeGreaterThan(deathSnapshot.character.simulation.time);
    const postDeathColumn: ReplayGeneratedColumn = [42, 42];
    recordStreamedColumnChange(recording, {
      cx: postDeathColumn[0],
      cz: postDeathColumn[1],
      generated: true,
      simTimestamp: runtime.sim.time,
      simCompression: runtime.sim.lastFrameCompression,
    });
    expect(
      restartInputRecording(recording, { replaying: false, worldReady: true }, () => new InputReplayRecorder(start)),
    ).toBeTypeOf('string');

    const bytes = await encodeInputReplay(
      start,
      { ...recording.recorder.copyInputs(), endCompression: recording.frozenEndCompression },
      formatWorldOptions,
      deathSnapshot,
    );
    const decoded = await decodeInputReplay(bytes, { contentLookup: dehydratedLookup });
    expect(decoded.inputs.columnChanges).toHaveLength(1);
    expect(decoded.inputs.columnChanges[0]!.slice(1, 4)).toEqual([liveColumn[0], liveColumn[1], true]);
    const replay = playSession(start, decoded.inputs, {
      endSimTimestamp: decoded.endSimTimestamp,
      endCompression: decoded.endCompression,
      registry: dehydratedRegistry,
    });
    expect(await replayStateFingerprint(capture(replay))).toBe(await replayStateFingerprint(deathSnapshot));
  });

  const makeBurialReplayFixture = () => {
    const z = 3;
    const burialScale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
    const postId = 'replay_burial_post';
    const beamId = 'replay_burial_beam';
    const groundId = 'replay_burial_ground';
    const rubbleId = 'replay_burial_rubble';
    const burialRegistry = baseRegistryWith([]);
    const addMaterial = (id: string, span: number) => {
      burialRegistry.blockMaterials.set(id, { ...fixtureBlockMaterial(rubbleId), id, span, breakable: true });
    };
    addMaterial('replay_burial_post_material', 0);
    addMaterial('replay_burial_beam_material', 1);
    for (const [id, material] of [
      [groundId, 'replay_burial_post_material'],
      [postId, 'replay_burial_post_material'],
      [beamId, 'replay_burial_beam_material'],
      [rubbleId, 'replay_burial_beam_material'],
    ] as const) {
      burialRegistry.blockIds.set(id, burialRegistry.blocks.length);
      burialRegistry.blocks.push({ id, name: id, material, solid: true, color: '#888888' });
    }
    for (const sound of blockMaterialFixture(rubbleId).sounds) {
      burialRegistry.sounds.set(sound.id, {
        ...sound,
        minIntervalSimSeconds: simSeconds(0),
        category: 'world',
        pitchJitter: [1, 1],
        gainJitter: [1, 1],
      });
    }
    const [baseSupport] = burialRegistry.supportTuning.values();
    const { suffocationCause } = baseSupport!;
    burialRegistry.supportTuning.set(baseSupport!.id, {
      ...baseSupport!,
      crushDamage: 1,
      suffocationDamagePerSimSecond: 200,
    });
    const burialLookup = (...query: Parameters<typeof contentLookup>) => lookupSaveContent(burialRegistry, ...query);
    const unused = (): never => {
      throw new Error('This burial replay test does not reach this router port');
    };
    const unusedGesture = { keyDown: unused, keyUp: unused };
    const burialRouterPorts = (
      getSession: () => ReturnType<typeof createSession>,
      overrides: Partial<CommandRouterPorts>,
    ): CommandRouterPorts => ({
      controls: new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false }),
      registry: burialRegistry,
      session: getSession,
      inventory: () => getSession().inventory,
      sim: () => getSession().sim,
      presentation: {
        refusal: () => undefined,
        noPrimaryAction: unused,
        notice: unused,
        closeInventoryScreen: unused,
        syncMenuState: unused,
        openInventory: unused,
        openFurnitureChoices: unused,
        beginSearch: unused,
        weaponInspected: unused,
        throwVisual: unused,
        spectatorAllows: unused,
        screenInputCommand: unused,
        locomotionPressed: unused,
        modal: {
          toggleMainMenu: unused,
          mainMenuOpen: unused,
          readingOpen: unused,
          readingAction: unused,
          readingMovementAction: unused,
          toggleInventory: unused,
          screenOpen: unused,
          screenAction: unused,
        },
        debugCommand: unused,
        debugRelease: unused,
        hintCommand: unused,
      },
      active: () => true,
      worldReady: () => true,
      pointerLocked: () => true,
      menuPointer: () => false,
      beforeSleep: unused,
      replaying: () => false,
      replayPlayer: () => undefined,
      replaySample: () => undefined,
      setReplaySample: () => undefined,
      recorder: () => undefined,
      stopRecordingForColumnOverflow: unused,
      inputContext: () => 'play',
      pendingPlayerTickActions: { enqueue: unused, applyAtNextTick: () => undefined },
      gunPose: { active: false, readyHeld: (sample) => sample, aimingDownSights: (sample) => sample },
      buildMode: () => false,
      handlingBusy: () => false,
      sprinting: () => false,
      itemThrowTuning: {
        maximumDistanceMetres: 0,
        chargeSimSeconds: 0,
        armSpeedMetresPerRealSecond: 0,
        armEnergyJoules: 0,
      },
      throwMinimumHoldSimSeconds: 0,
      scale: burialScale,
      pick: { worldSeed: 7, isSolid: unused, isOpaque: unused },
      advanceHeldStrip: () => undefined,
      selectedMagazineAction: () => undefined,
      firearmShotInput: unused,
      fire: unused,
      fireReason: () => undefined,
      descending: () => false,
      liveGestures: {
        crouchProne: unusedGesture,
        throwStance: unusedGesture,
        wornLight: unusedGesture,
        interact: unusedGesture,
        offHandUse: { keyDown: () => false, keyUp: unused },
        quickbar: unusedGesture,
        emote: unusedGesture,
        cancelHeld: unused,
      },
      ...overrides,
    });
    const makeBurialSession = (restored?: Readonly<SaveSnapshot>, controls?: SessionControls) => {
      const world = new World();
      const ground = burialRegistry.blockIds.get(groundId)!;
      const post = burialRegistry.blockIds.get(postId)!;
      const beam = burialRegistry.blockIds.get(beamId)!;
      const structures: BlockBox[] = [
        { min: [2, 1, z], max: [3, 9, z + 1], block: post },
        { min: [3, 8, z], max: [5, 9, z + 1], block: beam },
        ...[2, 6].map((x): BlockBox => ({ min: [x, 1, 1], max: [x + 1, 2, 6], block: post })),
        ...[1, 5].map((cz): BlockBox => ({ min: [3, 1, cz], max: [6, 2, cz + 1], block: post })),
      ];
      const terrain: TerrainPlan = {
        seed: 7,
        scale: burialScale,
        blocks: { grass: ground, dirt: ground, rock: ground, sand: ground, water: ground },
        shape: {
          minHeightMetres: 0,
          maxHeightMetres: 0,
          beachBelowMetres: 0,
          dirtDepthMetres: 1,
          featureSizeMetres: 1,
          octaves: 1,
        },
        site: {
          kind: 'weathering-pad',
          data: {
            blockSize: burialScale.blockSize,
            padTop: 0,
            heightPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
            materialPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
            concrete: ground,
            structures: [],
          },
        },
        structures,
      };
      const canonical = new CanonicalTerrain(world, createTerrainEvaluator(terrain));
      const source: ColumnSource = {
        furnitureIn: () => [],
        lootPointsIn: () => [],
        supplySourcesIn: () => [],
        actorsIn: () => [],
      };
      const session = createSession({
        registry: burialRegistry,
        actorFigureFiles: stackActorFigureFiles(burialRegistry),
        world,
        scale: burialScale,
        seed: 7,
        start: 43_200,
        spawn: [4.5, 1, z + 0.5],
        terrainDestruction: { terrain: canonical, source },
        isSolid: (x, y, zCell) => burialRegistry.blocks[world.getBlock(x, y, zCell)]!.solid,
        isOpaque: (x, y, zCell) => burialRegistry.blocks[world.getBlock(x, y, zCell)]!.solid,
        ready: () => true,
        actorReady: () => true,
        controls: controls ?? {
          active: () => true,
          intent: () => IDLE,
          yaw: () => 0,
          pitch: () => 0,
          walking: () => false,
          descending: () => false,
        },
        audio: { play: () => undefined },
        notice: () => undefined,
        onRead: () => undefined,
        ...(restored ? { restore: restored } : {}),
      });
      return { session, world };
    };
    return { z, suffocationCause, burialLookup, burialRouterPorts, makeBurialSession };
  };

  it('preserves the terminal player tick on burial suffocation death so replay verifies cleanly', async () => {
    const { z, suffocationCause, burialLookup, burialRouterPorts, makeBurialSession } = makeBurialReplayFixture();

    const pre = makeBurialSession();
    expect(pre.session.strikeTerrainCell([2, 6, z], { strength: 100, kind: 'blunt' }, 'work')).toBeDefined();
    for (let i = 0; i < 64 && pre.world.support.cascading; i += 1) {
      pre.session.sim.scheduler.advance(pre.session.sim.scheduler.stepOf('support', 1));
    }
    expect(pre.session.body.buried?.length).toBeGreaterThan(0);
    expect(pre.session.sim.dead).toBeUndefined();
    // Advance until one tick of burial suffocation will be fatal, then compress so the terminal tick runs at c > 1.
    const perTickSuffocation = 200 / PHYSICS_RATE;
    for (let i = 0; i < 60 && pre.session.sim.body.health > perTickSuffocation && !pre.session.sim.dead; i += 1) {
      pre.session.frame(1 / PHYSICS_RATE);
    }
    expect(pre.session.sim.dead).toBeUndefined();
    expect(pre.session.sim.body.health).toBeLessThanOrEqual(perTickSuffocation);
    expect(pre.session.sim.compress().ok).toBe(true);
    const start = pre.session.snapshot({ worldId: 'burial-world', characterId: 'burial-char' });

    const recording: InputRecording = {
      recorder: new InputReplayRecorder(start, undefined, [], { contentLookup: burialLookup }),
      previous: undefined,
      stoppedReason: undefined,
    };
    let deathSnapshot: Readonly<SaveSnapshot> | undefined;
    let liveSession!: ReturnType<typeof createSession>;
    let liveStepper!: ReturnType<typeof createSimulationStepper>;
    // Uses production createCommandRouter + activeInputRecorder/activeTickInputRecorder just like play.ts.
    const liveRouter = createCommandRouter(
      burialRouterPorts(() => liveSession, {
        recorder: () => activeInputRecorder(recording, Boolean(liveSession.sim.dead), deathSnapshot !== undefined),
        tickRecorder: () => activeTickInputRecorder(recording, deathSnapshot !== undefined),
        stopRecordingForColumnOverflow: () => liveStepper.stopRecordingForColumnOverflow(),
      }),
    );
    const live = makeBurialSession(start, liveRouter.controls);
    liveSession = live.session;
    live.session.sim.onFrameAdvance = (event) => {
      if (deathSnapshot === undefined) {
        recordFrameAdvance(recording, event);
      }
    };
    const ticksBeforeStart = live.session.sim.scheduler.tickCounts().get('player') ?? 0;
    liveStepper = createSimulationStepper({
      sim: live.session.sim,
      advance: (simDt, until) => live.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording,
      captureSnapshot: () =>
        deathSnapshot ?? live.session.snapshot({ worldId: 'burial-world', characterId: 'burial-char' }),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    for (let i = 0; !live.session.sim.dead && i < 20; i += 1) {
      liveStepper.step(realDuration(1 / 30), { menuPaused: false });
    }
    expect(live.session.sim.dead?.cause).toBe(suffocationCause);
    expect(recording.frozen).toBe(true);
    expect(activeInputRecorder(recording, true, false)).toBeUndefined();
    deathSnapshot = live.session.snapshot({ worldId: 'burial-world', characterId: 'burial-char' });
    expect(deathSnapshot.character.simulation.compression.c).toBe(1);
    const livePlayerTicks = (live.session.sim.scheduler.tickCounts().get('player') ?? 0) - ticksBeforeStart;
    expect(recording.recorder!.tickCount).toBe(livePlayerTicks);
    const recordedInputs = recording.recorder!.copyInputs();
    expect(sampleFromReplayFrame(recordedInputs.frames.at(-1)!).compression).toBeGreaterThan(1);

    // Post-death streaming must still be excluded once frozen.
    recordStreamedColumnChange(recording, {
      cx: 42,
      cz: 42,
      generated: true,
      simTimestamp: deathSnapshot.character.simulation.time,
      simCompression: live.session.sim.lastFrameCompression,
    });
    expect(recording.recorder!.copyInputs().columnChanges).toEqual([]);

    const bytes = await encodeInputReplay(
      start,
      { ...recordedInputs, endCompression: recording.frozenEndCompression },
      formatWorldOptions,
      deathSnapshot,
    );
    const decoded = await decodeInputReplay(bytes, { contentLookup: burialLookup });

    let replaySession!: ReturnType<typeof createSession>;
    let currentReplaySample: ReplayControlSample | undefined;
    const replayPlayer = new InputReplayPlayer(decoded.inputs, () => undefined);
    const replayRouter = createCommandRouter(
      burialRouterPorts(() => replaySession, {
        replaying: () => true,
        replayPlayer: () => replayPlayer,
        replaySample: () => currentReplaySample,
        setReplaySample: (sample) => {
          currentReplaySample = sample;
        },
      }),
    );
    replaySession = makeBurialSession(decoded.snapshot, replayRouter.controls).session;
    const replayDriver = new InputReplayDriver({
      player: replayPlayer,
      terrain: {
        publishReplayColumn: () => true,
        unloadForReplay: () => undefined,
        isReady: () => true,
      },
      onColumnLoad: () => undefined,
      onColumnUnload: () => undefined,
      simulation: {
        currentSimSeconds: () => replaySession.sim.time,
        nextPlayerTickEnd: () => {
          const cursor = replaySession.sim.scheduler.snapshotState().systems.find(({ id }) => id === 'player')!;
          return cursor.done + replaySession.sim.scheduler.stepOf('player', replaySession.sim.compression.c);
        },
        playerTicks: () => replaySession.sim.scheduler.tickCounts().get('player') ?? 0,
        compression: replaySession.sim.compression,
      },
      frameReplay: (realSeconds) => replaySession.frameReplay(realSeconds),
      playerPosition: () => replaySession.body.pos,
    });
    const replayStepper = createSimulationStepper({
      sim: replaySession.sim,
      advance: (simDt, until) => replaySession.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer,
      replayDriver,
      replay: {
        endStateFingerprint: decoded.endStateFingerprint,
        endSimTimestamp: decoded.endSimTimestamp,
        endCompression: decoded.endCompression,
      },
      recording: { recorder: undefined, previous: undefined, stoppedReason: undefined },
      captureSnapshot: () => replaySession.snapshot({ worldId: 'burial-world', characterId: 'burial-char' }),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    for (let i = 0; !replayPlayer.finished && i < livePlayerTicks + 10; i += 1) {
      replayStepper.step(realDuration(1 / 60), { menuPaused: false });
    }
    expect(replayPlayer.finished).toBe(true);
    await vi.waitFor(() => {
      expect(replayStepper.replayVerification).toBe('matched');
    });
    expect(replaySession.sim.dead).toEqual(live.session.sim.dead);
    expect(replaySession.sim.compression.c).toBe(1);
    expect(
      await replayStateFingerprint(replaySession.snapshot({ worldId: 'burial-world', characterId: 'burial-char' })),
    ).toBe(await replayStateFingerprint(deathSnapshot));
  });

  it('rejects an oversized or unreachable end remainder with bounded work and records replayVerificationTick', () => {
    const playerStep = 1 / PHYSICS_RATE;
    const makeDriver = (
      options: {
        readonly paused?: boolean;
        readonly runIdlePlayerTickAtEnd?: boolean;
        readonly subTickColumnAtTickEnd?: boolean;
      } = {},
    ) => {
      const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
      if (options.subTickColumnAtTickEnd) {
        recorder.queueColumnChange({ cx: 1, cz: 2, generated: true, simTimestamp: playerStep, simCompression: 1 });
      }
      recorder.recordTick(replaySample);
      const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
      let simTime = 0;
      let playerDone = 0;
      let playerTicks = 0;
      const frameReplay = vi.fn((realSeconds: number) => {
        if (options.paused && player.finished) {
          return;
        }
        simTime += realSeconds;
        if (simTime >= playerDone + playerStep - 1e-9 && (player.next() || options.runIdlePlayerTickAtEnd)) {
          playerDone += playerStep;
          playerTicks += 1;
        }
      });
      const driver = new InputReplayDriver({
        player,
        terrain: {
          publishReplayColumn: () => true,
          unloadForReplay: () => undefined,
          isReady: () => true,
        },
        onColumnLoad: () => undefined,
        onColumnUnload: () => undefined,
        simulation: {
          currentSimSeconds: () => simTime,
          nextPlayerTickEnd: () => playerDone + playerStep,
          playerTicks: () => playerTicks,
          compression: { c: 1, limits: { maxSimPerFrame: 1 } },
        },
        frameReplay,
        playerPosition: () => [0, 0, 0],
      });
      return { player, driver, frameReplay };
    };

    // Sub-tick column event at tickEnd that consumes the pending player sample without halting is rejected.
    const consumedBySubTick = makeDriver({ subTickColumnAtTickEnd: true });
    expect(consumedBySubTick.driver.advanceFrame(playerStep).kind).toBe('unavailable');

    // Oversized endSimTimestamp through createSimulationStepper: zero extra frameReplay calls and defined tick count.
    const runtime = createRuntime();
    const oversized = makeDriver();
    const stepper = createSimulationStepper({
      sim: runtime.sim,
      advance: (simDt, until) => runtime.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: oversized.player,
      replayDriver: oversized.driver,
      replay: { endStateFingerprint: '0'.repeat(64), endSimTimestamp: 1_000_000, endCompression: 1 },
      recording: { recorder: undefined, previous: undefined, stoppedReason: undefined },
      captureSnapshot: () => capture(runtime),
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    stepper.step(realDuration(playerStep), { menuPaused: false });
    expect(oversized.frameReplay).toHaveBeenCalledTimes(1);
    expect(stepper.replayVerification).toBe('unavailable');
    expect(stepper.replayVerificationTick).toBe(1);
    const status = inputReplayStatus({
      replayPlayer: oversized.player,
      inputRecorder: undefined,
      previousRecorder: undefined,
      total: 1,
      verification: stepper.replayVerification,
      verificationTick: stepper.replayVerificationTick,
      stoppedReason: undefined,
    });
    expect(status).toContain('1');
    expect(status).not.toContain('undefined');

    // End timestamp earlier than current sim time rejects without stepping.
    const earlier = makeDriver();
    expect(earlier.driver.advanceFrame(playerStep).kind).toBe('finished');
    earlier.frameReplay.mockClear();
    expect(earlier.driver.advanceEndRemainder(0, 1)).toBe(false);
    expect(earlier.frameReplay).not.toHaveBeenCalled();

    // Unreachable remainder (paused / zero progress) propagates failure.
    const stuck = makeDriver({ paused: true });
    expect(stuck.driver.advanceFrame(playerStep).kind).toBe('finished');
    stuck.frameReplay.mockClear();
    expect(stuck.driver.advanceEndRemainder(playerStep + 0.005, 1)).toBe(false);
    expect(stuck.frameReplay).toHaveBeenCalledTimes(1);

    // End timestamp at the next player tick that runs an unrecorded idle player tick is rejected.
    const idleTick = makeDriver({ runIdlePlayerTickAtEnd: true });
    expect(idleTick.driver.advanceFrame(playerStep).kind).toBe('finished');
    expect(idleTick.driver.advanceEndRemainder(playerStep * 2, 1)).toBe(false);
  });
});
