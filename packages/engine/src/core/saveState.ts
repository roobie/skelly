// Step 1's in-memory boundary: immutable plain data rooted at a world, with its
// one bound character nested underneath. Storage/version identity arrive later.

import type { VocalNoise } from './actorSense.ts';
import type { ActorSpawner } from './actorSpawns.ts';
import type { ActorSystem, ActorSystemState } from './actorSystem.ts';
import type { AimSnapshotState } from './aim.ts';
import type { SavedBlockDamage } from './blockDamage.ts';
import type { Character, CharacterState } from './character.ts';
import type { SavedDug } from './dugCells.ts';
import type { SavedFire } from './fire.ts';
import type { RustleClock } from './foliageRustle.ts';
import { assertFoodExposure, foodMillisecondsAt } from './food.ts';
import type { FootstepClock } from './footsteps.ts';
import { type GlassPulse, validGlassOrigin } from './glassHearing.ts';
import type { HandlingQueue, HandlingQueueState } from './handling.ts';
import type { Inventory, InventoryState } from './inventory.ts';
import type { LongActionState } from './longAction.ts';
import type { PlayerCombat, PlayerCombatState } from './playerCombat.ts';
import type { PlayerState } from './playerState.ts';
import type { SavedRubble } from './rubble.ts';
import { assertPartReferences } from './saveFormat.ts';
import type { ScenarioRunState } from './scenarioRun.ts';
import type { Simulation, SimulationState } from './sim.ts';
import type { SimulationWorld } from './simulationTerrain.ts';
import type { SavedSitePower, SitePower } from './sitePower.ts';
import { freezeSnapshot } from './snapshotData.ts';
import type { SoundPickerState } from './soundPicker.ts';
import type { SavedSupport } from './structureSupport.ts';
import type { SavedVehiclesState, VehicleInstances } from './vehicleInstances.ts';
import type { VehicleMotionState } from './vehicleMotionPort.ts';
import type { SavedColumn } from './world.ts';

export interface SaveSnapshot {
  world: {
    id: string;
    name?: string;
    columns: SavedColumn[];
    blockDamage: SavedBlockDamage;
    fire: SavedFire;
    rubble: SavedRubble;
    support: SavedSupport;
    dug: SavedDug;
    vehicles: SavedVehiclesState;
    /** The one moving vehicle's motion; present only while one is moving. */
    vehicleMotion?: VehicleMotionState;
    power?: SavedSitePower;
    actors: ActorSystemState;
    spawned: readonly string[];
    actorSpawnEligibility: ReturnType<ActorSpawner['snapshotEligibility']>;
    rolledColumns: readonly string[];
  };
  character: {
    id: string;
    scenarioRun: ScenarioRunState | null;
    progression: CharacterState;
    simulation: SimulationState;
    player: PlayerState;
    aim: AimSnapshotState;
    inventory: InventoryState;
    longAction: LongActionState;
    playerCombat: PlayerCombatState;
    lightUid: number | null;
    quickbar: readonly (number | null)[];
    handling: HandlingQueueState;
    playerAudio: PlayerAudioSnapshot;
  };
}

export interface PlayerAudioSnapshot {
  glassPulses: GlassPulse[];
  vocalNoiseId: number;
  vocalNoise: VocalNoise | null;
  footstepClock: FootstepClock;
  airbornePeakY: number | null;
  rustleClock: { cells: readonly string[]; nextSimTimestamp: number };
  soundPicker: SoundPickerState;
}

export interface SnapshotSessionInput {
  vehicleMotion?: VehicleMotionState;
  worldId: string;
  power?: SitePower;
  characterId: string;
  scenarioRun: Readonly<ScenarioRunState> | null;
  world: SimulationWorld;
  /** Runtime block number to stable content id. */
  blockContentId: (blockId: number) => string;
  inventory: Inventory;
  character: Character;
  simulation: Simulation;
  player: PlayerState;
  aim: { snapshotState: () => Readonly<AimSnapshotState> };
  survival: { snapshotState: () => Readonly<{ litUid?: number }> };
  quickbar: readonly (number | null)[];
  actors: ActorSystem;
  playerCombat: PlayerCombat;
  spawner: ActorSpawner;
  rolledColumns: ReadonlySet<string>;
  handling: HandlingQueue;
  vocalNoiseId: number;
  vocalNoise?: VocalNoise | undefined;
  glassPulses?: GlassPulse[];
  footstepClock: FootstepClock;
  airbornePeakY?: number | undefined;
  rustleClock: RustleClock;
  audio: { snapshotState: () => Readonly<SoundPickerState> };
}

/**
 * Takes isolated component copies synchronously without advancing any owner, so saving never changes the run;
 * pending handling jobs are omitted only in this copy.
 */
export const snapshotSession = ({
  worldId,
  power,
  vehicleMotion,
  characterId,
  scenarioRun,
  world,
  blockContentId,
  inventory,
  character,
  simulation,
  player,
  aim,
  survival,
  quickbar,
  actors,
  playerCombat,
  spawner,
  rolledColumns,
  handling,
  vocalNoiseId,
  glassPulses = [],
  vocalNoise,
  footstepClock,
  airbornePeakY,
  rustleClock,
  audio,
}: SnapshotSessionInput): Readonly<SaveSnapshot> => {
  const foodTimestamp = foodMillisecondsAt(simulation.calendar);
  for (const { item } of inventory.items()) {
    assertFoodExposure(inventory.registry, item);
  }
  const lightUid = survival.snapshotState().litUid ?? null;
  // Check non-owning references at the synchronous snapshot barrier, not only during restore.
  for (const uid of [lightUid, ...quickbar]) {
    if (uid !== null && !inventory.itemByUid(uid)) {
      throw new Error(`Snapshot contains dangling item UID ${uid}`);
    }
  }
  const snapshot: SaveSnapshot = {
    world: {
      id: worldId,
      ...(power ? { power: power.snapshot() } : {}),
      columns: world.snapshotColumns(blockContentId) as SavedColumn[],
      blockDamage: world.blockDamage.snapshotState() as SavedBlockDamage,
      fire: world.fire.snapshotState() as SavedFire,
      rubble: world.rubble.snapshotState() as SavedRubble,
      support: world.support.snapshotState() as SavedSupport,
      dug: world.dug.snapshotState() as SavedDug,
      vehicles: inventory.vehicles.saveState(simulation.time, foodTimestamp) as SavedVehiclesState,
      ...(vehicleMotion && { vehicleMotion: structuredClone(vehicleMotion) }),
      actors: actors.snapshotState(foodTimestamp) as ActorSystemState,
      spawned: [...spawner.snapshotState()],
      actorSpawnEligibility: spawner.snapshotEligibility(),
      rolledColumns: [...rolledColumns],
    },
    character: {
      id: characterId,
      scenarioRun: structuredClone(scenarioRun),
      progression: character.snapshotState(),
      simulation: simulation.snapshotState() as SimulationState,
      player: structuredClone(player),
      aim: structuredClone(aim.snapshotState()) as AimSnapshotState,
      inventory: inventory.snapshotState(foodTimestamp) as InventoryState,
      longAction: simulation.actions.snapshotState(),
      playerCombat: playerCombat.snapshotState(),
      lightUid,
      quickbar: [...quickbar],
      handling: handling.snapshotCancelled() as HandlingQueueState,
      playerAudio: {
        glassPulses: structuredClone(glassPulses.filter((pulse) => pulse.expiresAt >= simulation.time)),
        vocalNoiseId,
        vocalNoise:
          vocalNoise === undefined || simulation.time > vocalNoise.expiresAt
            ? null
            : {
                id: vocalNoise.id,
                pos: [...vocalNoise.pos],
                radiusMetres: vocalNoise.radiusMetres,
                expiresAt: vocalNoise.expiresAt,
              },
        footstepClock: structuredClone(footstepClock),
        airbornePeakY: airbornePeakY ?? null,
        rustleClock: { cells: [...rustleClock.cells].sort(), nextSimTimestamp: rustleClock.nextSimTimestamp },
        soundPicker: audio.snapshotState() as SoundPickerState,
      },
    },
  };
  // The save worker has no content to build left-out parts from, so what reads them is checked here.
  assertLivePartReferences(snapshot, inventory.vehicles);
  return freezeSnapshot(snapshot);
};

/** The checks that read vehicle parts, over a snapshot with what it leaves out taken from the builds it stands for. */
export const assertLivePartReferences = (snapshot: SaveSnapshot, live: VehicleInstances): void => {
  const vehicles = live.completed(snapshot.world.vehicles);
  assertPartReferences({ ...snapshot, world: { ...snapshot.world, vehicles } });
};

export const restorePlayerAudioState = (state: PlayerAudioSnapshot): Readonly<PlayerAudioSnapshot> => {
  if (
    !(state && Number.isSafeInteger(state.vocalNoiseId)) ||
    state.vocalNoiseId < 0 ||
    !state.soundPicker ||
    !Array.isArray(state.soundPicker.events) ||
    !state.footstepClock ||
    !['still', 'walking', 'jogging', 'sprinting'].includes(state.footstepClock.gait) ||
    !Number.isFinite(state.footstepClock.distanceUntilStep) ||
    state.footstepClock.distanceUntilStep < 0 ||
    !Number.isFinite(state.footstepClock.stridePhase) ||
    state.footstepClock.stridePhase < 0 ||
    state.footstepClock.stridePhase >= 1 ||
    !Number.isSafeInteger(state.footstepClock.stepIndex) ||
    state.footstepClock.stepIndex < 0 ||
    (state.airbornePeakY !== null && !Number.isFinite(state.airbornePeakY)) ||
    !state.rustleClock ||
    !Array.isArray(state.rustleClock.cells) ||
    state.rustleClock.cells.some((cell) => typeof cell !== 'string') ||
    !Number.isFinite(state.rustleClock.nextSimTimestamp)
  ) {
    throw new Error('Invalid player audio state');
  }
  if (
    !(
      Array.isArray(state.glassPulses) &&
      state.glassPulses.every(
        (pulse, i, pulses) =>
          validGlassOrigin(pulse) &&
          Number.isSafeInteger(pulse.id) &&
          pulse.id > (pulses[i - 1]?.id ?? 0) &&
          pulse.id <= state.vocalNoiseId &&
          Number.isFinite(pulse.radiusMetres) &&
          pulse.radiusMetres > 0 &&
          Number.isFinite(pulse.expiresAt),
      )
    )
  ) {
    throw new Error('Invalid glass pulses');
  }
  const noise = state.vocalNoise;
  if (
    noise !== null &&
    (!(noise && Number.isSafeInteger(noise.id)) ||
      noise.id < 1 ||
      noise.id > state.vocalNoiseId ||
      !Array.isArray(noise.pos) ||
      noise.pos.length !== 3 ||
      noise.pos.some((value) => !Number.isFinite(value)) ||
      !Number.isFinite(noise.radiusMetres) ||
      noise.radiusMetres <= 0 ||
      !Number.isFinite(noise.expiresAt))
  ) {
    throw new Error('Invalid active vocal noise');
  }
  return freezeSnapshot({
    glassPulses: structuredClone(state.glassPulses),
    vocalNoiseId: state.vocalNoiseId,
    vocalNoise:
      noise === null
        ? null
        : {
            id: noise.id,
            pos: [...noise.pos],
            radiusMetres: noise.radiusMetres,
            expiresAt: noise.expiresAt,
          },
    footstepClock: { ...state.footstepClock },
    airbornePeakY: state.airbornePeakY,
    rustleClock: { cells: [...state.rustleClock.cells], nextSimTimestamp: state.rustleClock.nextSimTimestamp },
    soundPicker: structuredClone(state.soundPicker),
  });
};
