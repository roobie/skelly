import type { Inventory } from '@skelly/engine/inventory';
import type { DebugNoclipStep, RealFrameObserver, SeatAim, Session } from '@skelly/engine/session';
import type {
  ActorAim,
  ActorSystem,
  Character,
  EffectStep,
  FirearmsSkillZeroHandling,
  MeleeResult,
  RealTimestamp,
  Simulation,
} from '@skelly/engine/sim';
import type { Weather } from '@skelly/engine/sky';
import type { HeardSound } from '@skelly/engine/sound';
import type { ActionRefusal } from '@skelly/engine/text';
import type { Body, RayAt, SolidAt, Vec3 } from '@skelly/engine/world';
import type { CapsuleShadows } from '../render/capsuleShadows.ts';
import type { DrawSubmission } from '../render/drawCounters.ts';
import type { FrameSummary } from '../render/frameTimes.ts';
import type { ActorRenderer } from '../render/mobActors.ts';
import type { GpuTimeResult } from '../render/mood.ts';
import type { FigureSeat } from '../render/playerFigure.ts';
import type { DetachedView } from '../render/playView.ts';
import type { ShadowFrameTimes } from '../render/shadowFrameTimes.ts';
import type { VehicleMeshes } from '../render/vehicles.ts';
import type { VehicleVoiceFeed } from './audio.ts';
import type { DebugGunPoseMode } from './debugGunPose.ts';
import type { CarContext } from './driverConsumer.ts';
import type { Engine } from './engine.ts';
import type { FramePhaseTimes } from './framePhases.ts';
import type { KeyboardInput } from './inputBindings.ts';

export type SkyRouteAttachment = (hooks: {
  engine: Engine;
  session: Session;
  debug: DebugRuntime;
  active: () => boolean;
  keyboard: KeyboardInput;
}) => RealFrameObserver | undefined;

import type { SnapshotMeasurement } from './playtestTools.ts';

export type InputReplayStatusState =
  | 'idle'
  | 'recording'
  | 'stopped'
  | 'playing'
  | 'verified'
  | 'diverged'
  | 'unavailable';

export interface DebugHooks {
  readonly engine: Engine;
  /** The page's keyboard; the panel shows its keys and traces its presses. */
  readonly keyboard: KeyboardInput;
  readonly admitMenu: () => boolean;
  /** The weather play renders with; the debug look controls set all three levels from the hash. */
  readonly weather: Weather;
  /** The held light's beam; the debug look controls set its strength multiplier. */
  readonly flashlight: { strength: number };
  readonly capsuleShadows?: CapsuleShadows;
  readonly itemLightSlots?: () => readonly {
    readonly carried: boolean;
    readonly intensity: number;
    readonly position: readonly number[];
  }[];
  readonly fixtureLightSlots?: () => readonly { readonly intensity: number; readonly position: readonly number[] }[];
  /** The session's solid and sight rule, which counts parked vehicles; the engine's own queries do not. */
  readonly solidity: { readonly isSolid: SolidAt; readonly isOpaque: SolidAt; readonly rayCells: RayAt };
  /** The controlled character's body and character; read them at each use, since a new character replaces both. */
  readonly body: Body;
  readonly inventory: Inventory;
  readonly character: Character;
  readonly newGame: boolean;
  readonly sim: Simulation;
  /** Debug tools may set the look direction (hash `cam` restore, debug/camUrl.ts). */
  readonly input: { yaw: number; pitch: number };
  readonly debugModifierHeld: () => boolean;
  /** The camera's current roll in radians (damage feedback; 0 otherwise). */
  readonly roll: () => number;
  readonly actors: () => ActorSystem | undefined;
  readonly actorRenderer: ActorRenderer;
  readonly feet: () => Vec3;
  readonly showNotice: (text: string) => void;
  readonly strikeTerrainCell: Session['strikeTerrainCell'];
  readonly igniteTerrainCell: Session['igniteTerrainCell'];
  /** Starts mending the damaged terrain cell with the player's known recipe that names its block; returns why not. */
  readonly repairCell: (cell: Vec3) => ActionRefusal | undefined;
  /** Starts clearing the aimed rubble cell; returns why not, so the panel can say it. */
  readonly takeApartCell: (cell: Vec3) => ActionRefusal | undefined;
  readonly compress: () => void;
  /** Fast-forwards through compression; real interruptions still end the skip. */
  readonly skipGameHours: (hours: number) => void;
  readonly setTimeOfDay: (hour: number, minute: number) => void;
  /** Sets one of the character's innate attributes through its owner; false when refused, so the panel keeps the old value. */
  readonly setAttribute: (id: string, value: number) => boolean;
  readonly revealActors: (enabled: boolean) => void;
  readonly measureSnapshot: () => SnapshotMeasurement;
  readonly impactLaser: { enabled: () => boolean; toggle: () => void };
  readonly reviewMap: { isOpen: () => boolean; toggle: () => void };
  readonly spectatorCamera: {
    enabled: () => boolean;
    toggle: () => void;
    /** Moves the avatar under the camera; `blocked` when that spot is inside solid terrain, undefined unless detached. */
    teleport: () => 'moved' | 'blocked' | undefined;
  };
  readonly thirdPerson: { enabled: () => boolean; toggle: () => void };
  /** The seat the player's body rides in; the drive spike seats it in the build it takes and gets it out again. */
  readonly seat: Session['seat'];
  readonly drive: Session['drive'];
  /** Whether the player's own driving is open, so a tool leaves a seat the player gets into to it. */
  readonly drivingOpen: () => boolean;
  /** The parked builds as drawn, which the drive spike carries to its car's physics pose. */
  readonly vehicleMeshes: Pick<VehicleMeshes, 'carry'>;
  /** The voices of the vehicles the debug tools drive, set each frame; the game's audio sounds them as it does its own. */
  readonly vehicleAudio: { readonly feed: (feeds: readonly VehicleVoiceFeed[]) => void };
  readonly gunPose: { mode: () => DebugGunPoseMode | 'live'; toggle: (mode: DebugGunPoseMode) => void };
  /** The debug mannequin, present only when the page asked for one (`src/render/avatarMannequin.ts`). */
  readonly mannequin?:
    | { step: (delta: number) => void; place: () => void; readonly pose: { readonly name: string } }
    | undefined;
  readonly perceptionLabels: { enabled: () => boolean; toggle: () => void };
  /** Emits the existing `player_hurt_light` sound and its player-noise event; this debug action changes simulation state. */
  readonly emitTestNoise: () => boolean;
  readonly takeApartTarget: () => ActionRefusal;
  readonly exportMetrics: () => void;
  readonly inputReplay: {
    readonly status: () => string;
    readonly state: () => InputReplayStatusState;
    readonly export: () => Promise<Uint8Array>;
    /** Starts recording afresh from now, dropping earlier windows and a stop; returns why it cannot, if it cannot. */
    readonly restart: () => string | undefined;
    readonly import: (bytes: Uint8Array) => void;
  };
  readonly firearmsSkillZeroHandling: () => FirearmsSkillZeroHandling;
  readonly firearmsSkillZeroTarget: () => string | undefined;
  readonly setFirearmsSkillZeroHandling: (value: FirearmsSkillZeroHandling) => void;
}

export interface DebugReadout {
  readonly drawSubmission: DrawSubmission | null;
  readonly fps: number;
  /** Time between frames, median and 95th percentile over the last couple of seconds. */
  readonly frame: FrameSummary;
  /** Time the frame callback itself took (CPU submit), same window. */
  readonly work: FrameSummary;
  readonly seed: number;
  readonly radius: number;
  readonly movement: string;
  readonly position: Vec3;
  readonly chunks: number;
  readonly pending: number;
  readonly holes: number;
  /** The whole view radius is meshed: `pending` never reaches zero because the preload rings stay queued, so scripts wait on this. */
  readonly meshingDone: boolean;
  readonly actors: number;
  /** Held-up actors' way-past probes per second, so a crowd's probe rate is visible without a profiler (#1957). */
  readonly wayAroundProbesPerSecond: number;
  readonly sounds: readonly HeardSound[];
  readonly simulationMs: number;
  readonly renderMs: number | null;
  readonly meshingQueueMs: number;
  readonly entities: number;
  readonly memoryBytes: number;
  readonly clock: string;
  readonly compression: number;
  readonly snapshotLastMs: number;
  readonly snapshotP95Ms: number;
  readonly snapshotCount: number;
  readonly revealedActors: readonly string[];
  /** The character's attributes, then each effect they last resolved, with the sources that moved it. */
  readonly effects: readonly EffectReadout[];
}

/** What the world held around the player, which changes slowly enough to read about once a second. */
export interface WorldCounts {
  readonly position: Vec3;
  readonly pending: number;
  readonly holes: number;
  readonly entities: number;
  readonly actors: number;
}

/**
 * One drawn frame of play as it ran, handed over once its work is measured. A frame's interval to the next is not known
 * here; the observer takes it from the next frame's `startRealMs`. All times are real time, for measuring only.
 * `simulationRealMs`, `meshingQueueRealMs` and `renderRealMs` lie within `workRealMs`, and each phase lies within the
 * one that runs it: the actor ticks within the simulation, the sync and pose phases within the work, the shadow maps
 * within the render, and the item shadows within the shadow maps.
 */
export interface FrameObservation {
  /** `Mood.drawCount` after this frame's draw, so a GPU timing that resolves later can be matched to it; null when no draw began. */
  readonly drawId: number | null;
  /** The renderer was there but began no draw this frame, as while its context is lost; false for play without a renderer. */
  readonly drawSkipped: boolean;
  /** The frame callback's own timestamp, on the clock the page's events are read from. */
  readonly startRealMs: number;
  /** Whether the simulation stood still this frame, for any reason: the menu, a debug freeze or a replay that ended. */
  readonly paused: boolean;
  readonly renderScale: number;
  /** Whether the adaptive scale, not a fixed choice, was steering the render scale. */
  readonly adaptiveScale: boolean;
  /** What the draw submitted; null without a renderer. */
  readonly draws: DrawSubmission | null;
  readonly workRealMs: number;
  readonly simulationRealMs: number;
  readonly renderRealMs: number | null;
  readonly meshingQueueRealMs: number;
  readonly phases: FramePhaseTimes & ShadowFrameTimes;
  /** Present on the frames where the world was read, about once a second. */
  readonly world: WorldCounts | undefined;
}

/** One attribute or effect as it last resolved, so a tester sees why a number is what it is. */
export interface EffectReadout {
  readonly name: string;
  readonly base: number;
  readonly value: number;
  readonly sources: readonly EffectStep[];
}

export interface DebugRuntime {
  readonly menuOpen: boolean;
  readonly aimEnabled: boolean;
  updateAim: (aim: ActorAim | undefined) => void;
  setCrosshairVisible: (visible: boolean) => void;
  /** Names the block or furniture under the crosshair in the aim readout; call after `updateAim`, which wins when an actor is aimed at. */
  updateLookedAt: (eye: Vec3, dir: Vec3, active: boolean) => void;
  readonly interactionRayEnabled: boolean;
  drawInteractionRay: (options: {
    readonly origin: Vec3;
    readonly direction: Vec3;
    readonly reachMetres: number;
    readonly frame: number;
    readonly interactionDistanceBlocks?: number;
  }) => void;
  updateTransientDraw: (nowMs: number) => void;
  /** Call once per drawn frame, loading frames included, after its shadow maps are drawn. */
  frameDrawn: (now: RealTimestamp) => void;
  /** Whether `observeFrame` is wanted, so a frame builds its observation only for an observer that reads it. */
  readonly observesFrames: boolean;
  /** Call once per frame of play, after the world is drawn and the frame's work is measured; loading frames are not observed. */
  observeFrame: (frame: FrameObservation) => void;
  /** Call as each GPU timing resolves, which is frames after the draw it measured. */
  observeGpuResult: (result: GpuTimeResult) => void;
  advanceRagdollSweep: (realDt: number) => void;
  /** Call once per frame, right after the simulation stepped, for debug tools that follow the simulation clock. */
  afterSimulationStep: () => void;
  recordMeleeResult: (result: MeleeResult) => void;
  readonly buildOn: boolean;
  readonly noclip: boolean;
  readonly spectatorCamera: boolean;
  /**
   * How the avatar sits in a car a debug tool holds, right now. It is the one answer both for routing `drive.*`
   * commands to the tool and for choosing the input context, so no car key shows without a consumer; a seat still
   * being taken up has none.
   */
  readonly carContext: CarContext | undefined;
  /** What the player aims along from a seat of that car, as `DriverConsumer.seatAim`. */
  readonly seatAim: SeatAim | undefined;
  /** Whether the tools open the player's own driving for this run, whatever its start says. */
  readonly opensDriving: boolean;
  /** The camera while a debug tool holds the view away from the avatar, which silences the avatar; undefined otherwise. */
  readonly detachedView: DetachedView | undefined;
  /** The seat a debug tool draws the avatar in while it carries the avatar about; undefined otherwise. */
  readonly avatarSeat: FigureSeat | undefined;
  /** Turns the detached view by raw pointer movement in pixels, as its tool's own free look. */
  lookDetached: (movementX: number, movementY: number) => void;
  readonly perceptionLabels: boolean;
  /** The whole simulation is stopped (M): the game combines this with the pause menu's pause. */
  readonly frozen: boolean;
  readonly spawnOpen: boolean;
  readonly revealActors: boolean;
  handleAction: (action: string) => boolean;
  /** Takes a key's release for a tool that acts on it; false for any other action. */
  handleRelease: (action: string) => boolean;
  closeMenus: () => void;
  target: (eye: Vec3, dir: Vec3, active: boolean) => string;
  click: (button: number, eye: Vec3, dir: Vec3) => void;
  wheel: (delta: number) => void;
  stepNoclip: (step: DebugNoclipStep) => void;
  update: (readout: DebugReadout) => void;
}

export interface DebugModule {
  measureSnapshotForSession: (snapshot: () => unknown, session: Session) => SnapshotMeasurement;
  attachDebugTools: (hooks: DebugHooks) => DebugRuntime;
}
