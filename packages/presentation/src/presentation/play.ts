// Normal play: walk, look, loot, manage what you carry, eat, drink and light your way.
// The simulation core runs the clock, the player's physics, needs and the handling
// queue; Esc pauses it. When health runs out, the death screen offers a new character in the running world.

import {
  type ActorFigureFiles,
  type BodyTuningDef,
  loadActorFigureFiles,
  type RecipeDef,
  type ReentryDef,
  repairTargetName,
} from '@skelly/engine/content';
import {
  type ActionText,
  actionText,
  CrouchProneInput,
  createReplayPlayStateBinding,
  encodeInputReplay,
  ForwardReleaseWatch,
  fillText,
  type InputContext,
  InputReplayDriver,
  type InputReplayDriverPorts,
  InputReplayPlayer,
  InputReplayRecorder,
  type inventoryTabForAction,
  isForwardButton,
  joinInputReplayWindows,
  PressDedupe,
  PressHoldInput,
  RELOAD_GESTURE_MS,
  type ReplayAction,
  type ReplayActionPayload,
  type ReplayControlSample,
  type ReplayGeneratedColumn,
  type ReplayInputData,
  type ReplayStartState,
  stashInputReplay,
  withReplayExportGuard,
} from '@skelly/engine/input';
import {
  chargeShare,
  claimed,
  conditionBand,
  defOf,
  doorOptions,
  doorPlan,
  type HandSide,
  heldDoorBar,
  type Inventory,
  type Item,
  type ItemAction,
  offHandUse,
  type Pile,
  pileScatterPlacements,
  wornNightVision,
} from '@skelly/engine/inventory';
import { getBuildRevision } from '@skelly/engine/packs';
import {
  aimDirection,
  heldFirearmTransform,
  NEUTRAL_AIM,
  playerAdsPose,
  playerEyePosition,
  playerHeldSeatFrame,
  playerLookPose,
} from '@skelly/engine/pose';
import type { SaveSnapshot, SaveWorldOptions } from '@skelly/engine/save';
import {
  activeInputRecorder,
  activeTickInputRecorder,
  createCommandRouter,
  createSession,
  createSimulationStepper,
  freezeInputRecording,
  type InputRecording,
  type InputReplayVerification,
  inputReplayStoppedStatus,
  observeRealFrame,
  recordFrameAdvance,
  recordStreamedColumnChange,
  requireStart,
  type SeatAim,
} from '@skelly/engine/session';
import {
  ActionMenu,
  type Actor,
  type BodyRegion,
  type ClockSettings,
  cellActionsFor,
  clearedBore,
  crosshairTarget,
  DOWNED_BODY_WAYS,
  discoveryForPlan,
  dominantSide,
  EmotePress,
  type EntityId,
  elapsedGameSeconds,
  emoteRadialEntries,
  firearmBoreRay,
  firearmBoreTarget,
  firearmsCombatTuning,
  formatClock,
  furnitureActionsFor,
  gameSecondsOver,
  HeldActionPress,
  type HeldActionTrigger,
  heldRadialEntries,
  heldUsePressTaken,
  type InteractionTarget,
  interactionAffordance,
  isDownedBodyWay,
  type LongJob,
  nextTimeOfDay,
  offSide,
  type PinState,
  PLAYER_CHEST_METRES,
  PlayerTickActions,
  playerTuning,
  pryPlan,
  type RadialAction,
  type RealSeconds,
  type RealTimestamp,
  radialEntries,
  reachTuning,
  realSeconds as realDuration,
  realTimestamp,
  restKindForFurniture,
  selectPrimaryAction,
  stageMarkArea,
  terrainFloorOf,
  unarmedMeleeWeapon,
  windowOperation,
} from '@skelly/engine/sim';
import {
  caseLandingCue,
  createRefusalPresenter,
  handlingMoveCompleteCue,
  handlingMoveStartCue,
  type SoundEmission,
  soundVariantKey,
} from '@skelly/engine/sound';
import {
  type ActionRefusal,
  coreLabel,
  fillText as fillScreenText,
  type Refusal,
  refusalText,
} from '@skelly/engine/text';
import {
  fillerBounds,
  fittedOpening,
  projectedPiece,
  starterRefusalMessage,
  vehicleFillers,
  vehicleName,
} from '@skelly/engine/vehicles';
import {
  AuthoredSite,
  type BlockEntity,
  boardingFits,
  CitySite,
  cablePartsOf,
  cellCondition,
  columnArrival,
  type DoorSide,
  doorBoardingBoxes,
  type Facing,
  faceCell,
  NOT_LOADED,
  OutwardSearch,
  type PoweredSound,
  panelFor,
  pickFace,
  placementCells,
  playerStartFromWorld,
  raycast,
  registerLayoutVehicles,
  rotatedSize,
  rotationOf,
  socketOf,
  standingPosition,
  type Vec3,
  type WorldDestination,
  windowParts,
} from '@skelly/engine/world';
import { Matrix4 } from 'three';
import { cableReach } from '../render/cableReach.ts';
import { FrameTimes } from '../render/frameTimes.ts';
import { programsByName } from '../render/gpuPrograms.ts';
import { worldGrabProgress } from '../render/grabPose.ts';
import { handlingLook, handlingRotation, handlingShift } from '../render/handlingTurn.ts';
import { markInteractionTarget } from '../render/interactionMarker.ts';
import { renderMeleePose } from '../render/meleePose.ts';
import { placementPieceGhost } from '../render/placementGhost.ts';
import {
  createPlayView,
  type DetachedView,
  type PlayCameraFrame,
  type PlayHeldFrame,
  type ViewProbes,
} from '../render/playView.ts';
import { housingFrame } from '../render/powerInstruments.ts';
import type { RagdollConfig } from '../render/ragdoll.ts';
import { createRemoteLamps } from '../render/remoteLamp.ts';
import { SignLettering } from '../render/signLettering.ts';
import { facingYaw, vehicleDrawing } from '../render/vehicles.ts';
import { mountActionRadial } from '../ui/actionRadial.ts';
import { renderAudioOptions } from '../ui/audioOptions.ts';
import { cableHint } from '../ui/cableHint.ts';
import { type CharacterCreation, characterCreation } from '../ui/characterCreation.ts';
import { chargerPanel } from '../ui/chargerPanel.ts';
import { mountCraftPanel } from '../ui/craftController.ts';
import { runningCraftPresentation } from '../ui/craftReadout.ts';
import { showDeath } from '../ui/death.ts';
import { appendError } from '../ui/errorLog.ts';
import { type ErrorReportContext, setErrorReportContext } from '../ui/errorReport.ts';
import { fireControlPanel, fireHint } from '../ui/fireControlPanel.ts';
import { firstFocusable } from '../ui/focus.ts';
import { mountGameCursor } from '../ui/gameCursor.ts';
import { renderGraphicsOptions } from '../ui/graphicsOptions.ts';
import { mountGuidance } from '../ui/guidedSteps.ts';
import { housingFaults } from '../ui/housingFaults.ts';
import { housingSites } from '../ui/housingSites.ts';
import {
  type HandlingPresentationSource,
  quickbarKey,
  renderQuickbar,
  type TimedActionPresentation,
  timedActionHandlingPresentation,
} from '../ui/hud.ts';
import {
  type HudOptionsState,
  hudVisibility,
  readHudOptions,
  renderHudOptions,
  writeHudOptions,
} from '../ui/hudOptions.ts';
import { InventoryScreen, type ScreenHooks } from '../ui/inventoryScreen.ts';
import type { WorldOperation } from '../ui/inventoryTabs.ts';
import { fillHint, type HintText, hintHtml as html, type KeyLabels, keyCap } from '../ui/keyCap.ts';
import { shouldConfirmPageLeave } from '../ui/leaveConfirmation.ts';
import { mountMenuPointer } from '../ui/menuPointer.ts';
import { computeMenuState } from '../ui/menuState.ts';
import { askBeforePageLeave, reloadPage } from '../ui/pageLoad.ts';
import {
  conditionedName,
  heldPoolsStatus,
  type PlayStatus,
  playCarryText,
  playCrosshairFrame,
  playHudText,
  playInteractionText,
  playNeedsText,
  playPickingText,
  playPromptText,
  projectCrosshairScreenPosition,
  renderPlayHandling,
  renderPlayHud,
} from '../ui/playHud.ts';
import { playReadout } from '../ui/playReadout.ts';
import { pourHint } from '../ui/pourHint.ts';
import { powerControlPanel } from '../ui/powerControlPanel.ts';
import { primaryActionHint } from '../ui/primaryActionHint.ts';
import { processControlPanel, processHint } from '../ui/processPanel.ts';
import { mountReading } from '../ui/reading.ts';
import { renderRest, type WaitViewAction } from '../ui/rest.ts';
import { contentLookup, type SaveController } from '../ui/saveController.ts';
import { tankDraws } from '../ui/tankPours.ts';
import {
  doorwayHintLine,
  refusableEntries,
  type TankDrawMenu,
  tankDrawMenu,
  targetKit,
  vehicleChoicePayload,
  vehicleHeldEntries,
  vehicleOffers,
  vehiclePartHintLine,
  vehiclePress,
  vehicleRingAim,
} from '../ui/vehicleActions.ts';
import { vehicleSiteSource, vehicleSites } from '../ui/vehicleSites.ts';
import { showWin } from '../ui/win.ts';
import { eitherSites, type WorkTarget } from '../ui/workSite.ts';
import { mountWorldLoading } from '../ui/worldLoading.ts';
import { GameAudio, type VehicleVoiceFeed, type WorldLoop } from './audio.ts';
import { BackquoteOrbitGesture } from './backquoteOrbitGesture.ts';
import { bundledAssetUrl, type PackAssetFiles, type PresentationAssets } from './bundledAssets.ts';
import { DebugGunPose } from './debugGunPose.ts';
import type {
  DebugHooks,
  DebugModule,
  DebugRuntime,
  InputReplayStatusState,
  SkyRouteAttachment,
  WorldCounts,
} from './debugInterface.ts';
import { debugTargetRay } from './debugTargetRay.ts';
import { drawnFirearm } from './drawnFirearm.ts';
import { createDriver, type Driver } from './driver.ts';
import { isDriverCommandFor } from './driverConsumer.ts';
import type { Engine } from './engine.ts';
import { FrameObserver } from './frameObserver.ts';
import { FramePhases } from './framePhases.ts';
import { GuidedSteps } from './guidedSteps.ts';
import { Input, isOwnInputUnlock } from './input.ts';
import {
  type InputCancellationReason,
  type InputCommand,
  type KeyboardInput,
  shouldCancelInputForViewerFocus,
} from './inputBindings.ts';
import { OpticZoom } from './opticZoom.ts';
import { PlacementPicking } from './placementPicking.ts';
import { bleedingStatusRows } from './playStatus.ts';
import { createAttemptRecording, type PlaytestObserver } from './playtestObserver.ts';
import { createSnapshotHistory, downloadFile, type HandBackFile, replayFile } from './playtestTools.ts';
import { QuickbarInput } from './quickbarInput.ts';
import { realNow, startRealFrames } from './realFrames.ts';
import { SpectatorCamera, silenceAvatar } from './spectatorCamera.ts';
import {
  isOrbitResetMovementAction,
  isPlayerFigureWhole,
  isPlayerThirdPersonView,
  ThirdPersonOrbit,
  type ThirdPersonOrbitAngle,
} from './thirdPersonOrbit.ts';
import { TierNotice } from './tierNotice.ts';
import { finishLoadingFrame, WorldLoading } from './worldLoading.ts';
import { type PressPlace, pressPlace, pressStands, type WorldPress } from './worldPress.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const bindMetricsExport = (
  file: (() => HandBackFile) | undefined,
  handBack: (file: () => HandBackFile) => Promise<void>,
): (() => void) => {
  const button = $<HTMLButtonElement>('playtest-metrics-export');
  button.disabled = !file;
  button.onclick = file ? () => handBack(file) : null;
  return () => {
    if (file) {
      downloadFile(file());
    }
  };
};

const caseLandingWorldPosition = ([x, y, z]: Vec3, blockSize: number, liftMetres: number): Vec3 => [
  (x + 0.5) * blockSize,
  y * blockSize + liftMetres,
  (z + 0.5) * blockSize,
];

const scenarioDiscovery = (site: Engine['site']) =>
  site instanceof CitySite ? discoveryForPlan(site.plan, site.registry) : undefined;

const scenarioObjective = (site: Engine['site']): Readonly<Vec3> | undefined =>
  site instanceof CitySite ? site.plan.composition?.objective : undefined;

const sessionChildSource = (site: Engine['site']) =>
  site instanceof AuthoredSite ? { compoundChild: site.compoundChild } : {};

const sessionOutfitSource = (site: Engine['site']) =>
  site?.outfitMixAt === undefined ? {} : { outfitMixAt: site.outfitMixAt };

interface PlayErrorReportPorts {
  readonly config: Engine['config'];
  readonly sim: ReturnType<typeof createSession>['sim'];
  readonly input: Input;
  readonly metricsFile: (() => HandBackFile) | undefined;
  readonly exportReplay: () => Promise<Uint8Array>;
  readonly halted: { value: boolean };
  readonly saveController: SaveController | undefined;
}

const stopPlayAfterError = (
  sim: PlayErrorReportPorts['sim'],
  input: Input,
  halted: PlayErrorReportPorts['halted'],
  saveController: SaveController | undefined,
): void => {
  halted.value = true;
  sim.paused = true;
  saveController?.halt();
  input.unlock();
  input.controls.cancel();
};

const bindPlayErrorReport = ({
  config,
  sim,
  input,
  metricsFile: exportMetricsFile,
  exportReplay,
  halted,
  saveController,
}: PlayErrorReportPorts): void => {
  const context: ErrorReportContext = {
    seed: config.seed,
    site: config.site,
    clockText: () => formatClock(sim.calendar),
    stop: () => stopPlayAfterError(sim, input, halted, saveController),
    ...(exportMetricsFile ? { metricsFile: exportMetricsFile } : {}),
    replayFile: async () => replayFile(await exportReplay(), new Date()),
  };
  setErrorReportContext(context);
};

const guardDebugErrorFrame = (
  frame: (now: RealTimestamp) => boolean,
  enabled: boolean,
  pointerLocked: () => boolean,
): ((now: RealTimestamp) => boolean) => {
  let pending = enabled;
  return (now) => {
    if (pending && pointerLocked()) {
      pending = false;
      throw new Error('Debug-triggered game-loop error');
    }
    return frame(now);
  };
};
const PIN_LINES: Readonly<Record<PinState, string>> = {
  in: 'Pin: in',
  pulled: 'Pin: pulled',
  burning: 'Fuse: burning',
};
const pinDescription = (state: PinState | undefined): string[] => (state ? [PIN_LINES[state]] : []);
const resetOrbitOnLocomotion = (action: string, orbit: ThirdPersonOrbit): void => {
  if (isOrbitResetMovementAction(action)) {
    orbit.movementInput();
  }
};

const thirdPersonOrbitFrame = (angle: ThirdPersonOrbitAngle | undefined) => (angle ? { thirdPersonOrbit: angle } : {});

const cancelBackquoteGesture = (gesture: BackquoteOrbitGesture | undefined): void => gesture?.cancel();
const updateBackquoteGesture = (gesture: BackquoteOrbitGesture | undefined, at: number): void => gesture?.update(at);
const toggleBackquoteDebugPanel = (debugTools: DebugRuntime | undefined, sync: () => unknown): void => {
  debugTools?.handleAction('debug.panel-toggle');
  sync();
};
const routeBackquoteInput = (
  gesture: BackquoteOrbitGesture | undefined,
  action: string,
  options: Parameters<BackquoteOrbitGesture['routeInput']>[1],
): boolean => Boolean(gesture?.routeInput(action, options));

const dispatchDebugCommand = (
  action: string,
  at: number,
  options: {
    readonly backquoteGesture: BackquoteOrbitGesture | undefined;
    readonly debugTools: DebugRuntime | undefined;
    readonly facingYaw: number;
    readonly thirdPerson: boolean;
    readonly toggleReviewMap: () => void;
    readonly syncMenuState: () => void;
  },
): boolean => {
  if (!(action.startsWith('debug.') || action.startsWith('spawn.'))) {
    return false;
  }
  if (action === 'debug.review-map-toggle') {
    options.toggleReviewMap();
    return true;
  }
  options.backquoteGesture?.routeDebugAction({
    action,
    at,
    thirdPerson: options.thirdPerson,
    facingYaw: options.facingYaw,
    handleAction: () => options.debugTools?.handleAction(action),
  });
  options.syncMenuState();
  return true;
};

const createReviewMapFrame = (debug: boolean): HTMLIFrameElement | undefined => {
  if (!debug) {
    return;
  }
  const frame = document.createElement('iframe');
  frame.title = 'Current-world review map';
  frame.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:var(--ui-layer-review-map);background:#d7ddd4';
  frame.hidden = true;
  document.body.append(frame);
  return frame;
};

const installReviewMapMessageListener = (
  frame: HTMLIFrameElement | undefined,
  onKey: (message: Record<string, unknown>) => void,
  onClose: () => void,
): void => {
  if (!frame) {
    return;
  }
  globalThis.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (
      event.origin !== globalThis.location.origin ||
      event.source !== frame.contentWindow ||
      typeof event.data !== 'object' ||
      event.data === null ||
      !('type' in event.data)
    ) {
      return;
    }
    const message = event.data;
    if (message.type === 'skelly-review-map-key') {
      onKey(message as Record<string, unknown>);
    } else if (message.type === 'skelly-review-map-close') {
      onClose();
    }
  });
};

const INPUT_RECORDING_IDLE_STATUS = 'Recording starts when play begins';

interface InputReplayStatusOptions {
  readonly replayPlayer: InputReplayPlayer | undefined;
  readonly inputRecorder: InputReplayRecorder | undefined;
  readonly previousRecorder: InputReplayRecorder | undefined;
  readonly total: number;
  readonly verification: InputReplayVerification;
  readonly verificationTick: number | undefined;
  readonly stoppedReason?: string | undefined;
}

export const inputReplayStatus = ({
  replayPlayer,
  inputRecorder,
  previousRecorder,
  total,
  verification,
  verificationTick,
  stoppedReason,
}: InputReplayStatusOptions): string => {
  if (replayPlayer) {
    if (verification === 'matched') {
      return `Replay verified at ${verificationTick} ticks`;
    }
    if (verification === 'diverged') {
      return `Replay end state differs after ${verificationTick} ticks`;
    }
    if (verification === 'unavailable') {
      return `Replay could not be verified after ${verificationTick} ticks`;
    }
    return `Replay ${Math.min(replayPlayer.tickCount, total)} / ${total} ticks`;
  }
  if (inputRecorder) {
    const ticks = inputRecorder.tickCount + (previousRecorder?.tickCount ?? 0);
    const bytes = inputRecorder.retainedBufferBytes + (previousRecorder?.retainedBufferBytes ?? 0);
    return `Recording ${ticks} ticks · ${bytes} buffer bytes`;
  }
  if (stoppedReason) {
    return inputReplayStoppedStatus(stoppedReason);
  }
  return INPUT_RECORDING_IDLE_STATUS;
};

const encodeRecentInputReplay = (
  recording: {
    readonly previousRecorder: InputReplayRecorder | undefined;
    readonly recorder: InputReplayRecorder | undefined;
    readonly stoppedReason: string | undefined;
    readonly endCompression?: number | undefined;
  },
  worldOptions: SaveWorldOptions,
  endSnapshot: Readonly<SaveSnapshot>,
): Promise<Uint8Array> => {
  const { previousRecorder, recorder, stoppedReason, endCompression } = recording;
  if (stoppedReason) {
    throw new Error(inputReplayStoppedStatus(stoppedReason));
  }
  if (!recorder) {
    throw new Error('Input recording has not started');
  }
  const joined = joinInputReplayWindows(previousRecorder?.copyInputs(), recorder.copyInputs());
  const inputs = endCompression === undefined ? joined : { ...joined, endCompression };
  return encodeInputReplay(
    previousRecorder?.startSnapshot ?? recorder.startSnapshot,
    inputs,
    worldOptions,
    endSnapshot,
  );
};

const createInputReplayPlayer = (
  inputs: ReplayInputData | undefined,
  dispatch: (action: ReplayAction, sample: ReplayControlSample) => void,
): InputReplayPlayer | undefined => {
  if (!inputs) {
    return undefined;
  }
  return new InputReplayPlayer(inputs, dispatch);
};

const createInputReplayRecorder = (
  replaying: boolean,
  snapshot: () => Readonly<SaveSnapshot>,
  generatedColumns: readonly ReplayGeneratedColumn[],
  { startState, registry }: { readonly startState: () => ReplayStartState; readonly registry: Engine['registry'] },
): InputReplayRecorder | undefined => {
  if (replaying) {
    return undefined;
  }
  return new InputReplayRecorder(snapshot(), undefined, generatedColumns, {
    startState: startState(),
    nowRealMilliseconds: () => performance.now(),
    contentLookup: (...query) => contentLookup(registry, ...query),
  });
};

/**
 * Debug: begins a fresh recording from the current state, so a column-overflow stop no longer ends recording for
 * the session and a repro segment can start where the player chooses. Returns why it cannot, if it cannot.
 */
export const restartInputRecording = (
  recording: InputRecording,
  { replaying, worldReady }: { readonly replaying: boolean; readonly worldReady: boolean },
  startRecorder: () => InputReplayRecorder | undefined,
): string | undefined => {
  if (replaying) {
    return 'Recording cannot restart while a replay plays';
  }
  if (recording.frozen) {
    return 'Recording cannot restart while dead';
  }
  if (!worldReady) {
    return INPUT_RECORDING_IDLE_STATUS;
  }
  recording.previous = undefined;
  recording.stoppedReason = undefined;
  recording.frozen = false;
  recording.frozenEndCompression = undefined;
  recording.recorder = startRecorder();
  return undefined;
};

const createInputReplayDriver = (
  player: InputReplayPlayer | undefined,
  ports: Omit<InputReplayDriverPorts, 'player'>,
): InputReplayDriver | undefined => (player ? new InputReplayDriver({ ...ports, player }) : undefined);

const syncReadingProgress = (
  bookUid: number | undefined,
  action: TimedActionPresentation | undefined,
  setProgress: (progress: { readonly value: number; readonly max: number } | undefined) => void,
  bookIsComplete: (bookUid: number) => boolean,
): void => {
  if (bookUid === undefined) {
    return;
  }
  if (action?.kind === 'reading' && action.ownerUid === bookUid) {
    setProgress({ value: action.elapsedGameSeconds, max: action.durationGameSeconds });
    return;
  }
  setProgress(bookIsComplete(bookUid) ? { value: 1, max: 1 } : undefined);
};

type TimedLongJob = Extract<LongJob, { jobType: 'reading' | 'forceDoor' | 'treatment' }>;

const isTimedLongJob = (job: Readonly<LongJob>): job is TimedLongJob =>
  job.jobType === 'reading' || job.jobType === 'forceDoor' || job.jobType === 'treatment';

const timedActionLabel = (job: TimedLongJob, inventory: Inventory): string => {
  const labels = actionText(inventory.registry).longActions;
  switch (job.jobType) {
    case 'reading': {
      const book = inventory.itemByUid(job.bookUid);
      return book ? fillText(labels.reading, { item: inventory.name(book) }) : labels.readingUnnamed;
    }
    case 'forceDoor':
      return labels.forcingPadlock;
    case 'treatment': {
      const item = inventory.itemByUid(job.itemUid);
      return item ? fillText(labels.treating, { item: inventory.name(item) }) : labels.treatingUnnamed;
    }
    default: {
      const unhandled: never = job;
      return unhandled;
    }
  }
};

const elapsedForPresentation = (
  job: TimedLongJob,
  simTime: number,
  clock: ClockSettings,
  compressionActive: boolean,
): number => {
  if (!compressionActive) {
    return job.elapsed;
  }
  const span = Math.max(0, simTime - job.last);
  const accrued = job.jobType === 'reading' ? gameSecondsOver(clock, span, simTime) : span;
  return Math.min(job.duration, job.elapsed + accrued);
};

interface HandlingPresentationOptions {
  readonly job: Readonly<LongJob> | undefined;
  readonly queue: HandlingPresentationSource;
  readonly pour?: HandlingPresentationSource['pour'];
  readonly inventory: Inventory;
  readonly simSeconds: number;
  readonly clock: ClockSettings;
  readonly compressionActive: boolean;
  readonly throwCharge?: HandlingPresentationSource['throwCharge'];
  readonly castCharge?: HandlingPresentationSource['castCharge'];
  readonly keys: KeyLabels;
}

const screenTextOf = (registry: Engine['registry']) => claimed(registry.ui, 'interface')!.screenText;

const handlingPresentationFor = ({
  job,
  queue,
  pour,
  inventory,
  simSeconds,
  clock,
  compressionActive,
  throwCharge,
  castCharge,
  keys,
}: HandlingPresentationOptions): HandlingPresentationSource => {
  if (throwCharge) {
    return { jobs: [], throwCharge };
  }
  if (castCharge) {
    return { jobs: [], castCharge };
  }
  const { cancel } = actionText(inventory.registry).hints;
  const inactive = {
    ...queue,
    pour,
    cancelLabel: queue.cancelLabel ?? fillHint(cancel, { key: keyCap(keys, 'handling.stop') }),
  };
  const craft = runningCraftPresentation(inventory, job, { simSeconds, clock, compressionActive });
  if (craft) {
    return timedActionHandlingPresentation(craft, screenTextOf(inventory.registry).handling, keys);
  }
  if (job?.jobType === 'cutCell' && !job.stopped) {
    const cell = inventory.cellRepair?.state(job.cell);
    const action: TimedActionPresentation = {
      kind: 'cutCell',
      share: cell ? cell.damage / cell.durability : 0,
      label: actionText(inventory.registry).longActions.cutting,
      stopped: false,
    };
    return timedActionHandlingPresentation(action, screenTextOf(inventory.registry).handling, keys);
  }
  if (!job || job.stopped || !isTimedLongJob(job)) {
    return inactive;
  }
  const accrued = elapsedForPresentation(job, simSeconds, clock, compressionActive);
  const progress =
    job.jobType === 'reading'
      ? { kind: job.jobType, durationGameSeconds: job.duration, elapsedGameSeconds: accrued }
      : { kind: job.jobType, durationSimSeconds: job.duration, elapsedSimSeconds: accrued };
  const action: TimedActionPresentation = {
    ...progress,
    ...(job.jobType === 'reading' ? { ownerUid: job.bookUid } : {}),
    label: timedActionLabel(job, inventory),
    stopped: job.stopped,
  };
  return timedActionHandlingPresentation(action, screenTextOf(inventory.registry).handling, keys);
};

const createPlayRefusalPresenter = (
  registry: Engine['registry'],
  audio: GameAudio,
  showNotice: (text: string) => void,
) => {
  const event = claimed(registry.ui, 'interface')!.refusalSound;
  const nope = registry.sounds.get(event)!;
  const present = createRefusalPresenter(
    showNotice,
    () => audio.preview(event, soundVariantKey(event, nope.variants[0]!)),
    nope.minIntervalSimSeconds,
  );
  return (refusal: ActionRefusal, at: number): void => present(refusalText(refusal), at);
};

/**
 * What play asks of the page it runs in. The product owns the page URL, so presentation never reads it; see
 * `docs/decisions/0006-url-mods-and-hash-state.md`, "Decision".
 */
export interface PlayPage {
  /** A debug run's harness asked for the deliberate error frame. */
  readonly debugError: boolean;
  /** Loads a new world from `seed`, keeping the page's content and developer state. */
  readonly newWorld: (seed: number) => void;
  /** Reloads in debug so the stashed input replay starts. */
  readonly reloadForReplay: () => void;
  /** The review map page, which the debug overlay opens with its own parameters. */
  readonly reviewMapHref: string;
  readonly probes: ViewProbes;
}

const restoredDeathCheckpoint = (snapshot: Readonly<SaveSnapshot> | undefined): Readonly<SaveSnapshot> | undefined =>
  snapshot?.character.simulation.dead ? snapshot : undefined;

const createInitialInputRecording = (deathSnapshot: Readonly<SaveSnapshot> | undefined): InputRecording => {
  const recording: InputRecording = { recorder: undefined, previous: undefined, stoppedReason: undefined };
  if (deathSnapshot !== undefined) {
    freezeInputRecording(recording, deathSnapshot.character.simulation.compression.c);
  }
  return recording;
};

/** The physics that drives a run's vehicles, as the product makes it for an engine; its binary is loaded already. */
export type VehiclePhysics = (engine: Engine) => NonNullable<Parameters<typeof createSession>[0]['vehicleMotion']> & {
  readonly colliderLines: DebugHooks['colliderLines'];
};

export interface StartPlayOptions {
  readonly vehiclePhysics: VehiclePhysics;
  readonly assets: PresentationAssets;
  readonly page: PlayPage;
  /** The page's keyboard, which play drives and whose keys its hints show. */
  readonly keyboard: KeyboardInput;
  /** The product's corpse physics tuning. */
  readonly ragdoll: RagdollConfig;
  readonly tutorial?: boolean;
  readonly skyRoute?: SkyRouteAttachment;
  readonly handedness?: HandSide;
  readonly restore?: Readonly<SaveSnapshot>;
  readonly saveController?: SaveController;
  readonly loading?: { readonly owner: WorldLoading; readonly draw: () => void };
  /** Product-owned startup diagnostics receive the first frame that draws a ready world. */
  readonly onFirstPlayableFrame?: () => void;
  readonly replay?: {
    readonly inputs: ReplayInputData;
    readonly endStateFingerprint: string;
    readonly endSimTimestamp: number;
    readonly endCompression: number;
    readonly startState: ReplayStartState;
  };
}

const playLoadingFor = (engine: Engine, options: StartPlayOptions) => {
  if (options.loading) {
    return options.loading;
  }
  const owner = new WorldLoading(
    engine,
    claimed(engine.registry.graphics, 'graphics')!.loadingRealSecondsPerWorkUnit,
    options.replay?.inputs.generatedColumns,
  );
  return { owner, draw: mountWorldLoading(owner, screenTextOf(engine.registry).worldLoading) };
};

const configureReplayStreaming = (engine: Engine, replay: StartPlayOptions['replay']): void => {
  if (replay) {
    engine.streamer.setReplayControlled();
    engine.skylight?.setRecordedTerrain();
  }
};

const configureRestoreFailure = (streamer: Engine['streamer'], saveController: SaveController | undefined): void => {
  if (saveController) {
    streamer.onGenerationError = (error) => {
      if (!saveController.refuseRestore(error)) {
        throw error;
      }
    };
  }
};

const autosaveTuning = (registry: Engine['registry']) => {
  const autosave = claimed(registry.saves, 'autosave');
  if (!autosave) {
    throw new Error('Missing autosave tuning');
  }
  return autosave;
};

/** A replay restores its own recorded world without a save, so it is the one restore practice admits. */
const assertPracticeIsolation = (options: StartPlayOptions, guided: boolean): void => {
  if (guided && (options.saveController || (options.restore && !options.replay))) {
    throw new Error('Practice cannot bind a save or restore a world');
  }
};

/**
 * Practice is its own page, which the player leaves with the browser, so its only end control loads the page again;
 * why: `packages/deadvox/docs/tutorial.md`, "Disposable practice".
 */
const restartPractice = reloadPage;

const createPlayGuidance = (engine: Engine, keys: KeyLabels) => {
  const definition = engine.site?.guidance;
  if (!definition) {
    return {};
  }
  const marks = engine.site?.playtestMarks;
  const exitMark = engine.site?.practiceExitMark;
  if (!(marks && exitMark)) {
    throw new Error('Guidance requires authored stage marks');
  }
  const guide = new GuidedSteps(
    engine.spawn.pos.map((coordinate) => coordinate / engine.config.scale.blockSize) as Vec3,
    engine.spawn.yaw,
    stageMarkArea(marks.beats, exitMark),
    definition,
  );
  const drawGuidance = mountGuidance(guide, restartPractice, keys);
  return { guide, drawGuidance };
};

/** Says once, on the first live frame, that a focus fell back; loading and the main menu would use up its time. */
const focusNoticeOnce = (lines: ActionText, unknownFocus: string | undefined) => {
  let text = unknownFocus === undefined ? undefined : fillText(lines.play.focusUnknown, { focus: unknownFocus });
  return (live: boolean, show: (notice: string) => void): void => {
    if (live && text !== undefined) {
      show(text);
      text = undefined;
    }
  };
};

/** The figure files the stack's rows name, fetched before the session exists so no tick ever waits on a fetch. */
export const fetchActorFigureFiles = (
  registry: Engine['registry'],
  figures: PackAssetFiles,
): Promise<ActorFigureFiles> =>
  loadActorFigureFiles(registry, async (contentFile, path) => {
    const url = bundledAssetUrl(figures, contentFile, path);
    if (url === undefined) {
      throw new Error(`No bundled figure file ${path} for ${contentFile}`);
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Figure file ${path}: HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  });

/** Runs in place of one real frame, given play's own frame to call or skip; its result keeps frames coming. */
type PlayFrameIntercept = (now: RealTimestamp, frame: (now: RealTimestamp) => boolean) => boolean;

export const startPlay = async (engine: Engine, debugModule: DebugModule | undefined, options: StartPlayOptions) => {
  assertPracticeIsolation(options, Boolean(engine.site?.guidance));
  const figureFetchStart = 'deadvox load: figure asset fetch and decode start';
  performance.mark(figureFetchStart);
  const [actorFigureFiles, lettering] = await Promise.all([
    fetchActorFigureFiles(engine.registry, options.assets.figures),
    SignLettering.forStack(engine.registry, options.assets.fonts),
  ]);
  const figureFetchEnd = 'deadvox load: figure asset fetch and decode end';
  performance.mark(figureFetchEnd);
  performance.measure('deadvox load: figure asset fetch and decode', figureFetchStart, figureFetchEnd);
  const sessionSetupStart = 'deadvox load: session setup start';
  performance.mark(sessionSetupStart);
  const started = startPlayWith(engine, debugModule, options, { actorFigureFiles, lettering });
  const sessionSetupEnd = 'deadvox load: session setup end';
  performance.mark(sessionSetupEnd);
  performance.measure('deadvox load: session setup', sessionSetupStart, sessionSetupEnd);
  return started;
};

/**
 * Calls `release` when the forward button lets go. Cancelling the side button's pointerdown suppresses its mouseup,
 * so pointer events are read too, and a release under another held button arrives only as a pointermove.
 */
const listenForwardRelease = (release: (at: number) => void): void => {
  const watch = new ForwardReleaseWatch();
  for (const type of ['pointerdown', 'mousedown', 'pointermove', 'pointerup', 'mouseup']) {
    document.addEventListener(
      type,
      (e) => {
        if (watch.released(e as MouseEvent)) {
          release(e.timeStamp);
        }
      },
      true,
    );
  }
};

/**
 * The ring choices that pin the world-work review instead of dispatching a replayable payload. Continue opens its
 * job's review rather than resuming (`packages/deadvox/docs/crafting-layout.md`, "Continue reopens the pinned review").
 */
const isWorldWorkChoice = (action: ItemAction): action is ItemAction & { id: WorldOperation } =>
  action.id === 'repair' || action.id === 'take_apart' || action.id === 'continue';

/** A chosen furniture ring entry as the replayable payload it dispatches, or the world-work review it opens. */
const furnitureChoicePlanner =
  (owners: {
    screen: { openWorldWork: (uid: number, operation: WorldOperation) => void };
    cancelQuickbar: () => void;
    closeMainMenu: () => void;
    enterPlacementPicking: (recipeId: string, chosenUid: number) => void;
  }) =>
  (entity: BlockEntity, selected: ItemAction): ReplayActionPayload | undefined => {
    if (selected.placementRecipe !== undefined) {
      owners.cancelQuickbar();
      owners.enterPlacementPicking(selected.placementRecipe, entity.uid);
      owners.closeMainMenu();
      return undefined;
    }
    if (isWorldWorkChoice(selected)) {
      owners.cancelQuickbar();
      owners.screen.openWorldWork(entity.uid, selected.id);
      owners.closeMainMenu();
      return undefined;
    }
    if (selected.id === 'fire') {
      return { kind: 'furniture.fire', entityUid: entity.uid, lit: !entity.fire?.lit };
    }
    if (selected.id === 'lift' || selected.id === 'lift_bar') {
      return { kind: 'furniture.lift', entityUid: entity.uid };
    }
    return selected.id === 'drag'
      ? { kind: 'furniture.lift', entityUid: entity.uid, floorLocked: true }
      : { kind: 'furniture.slide', entityUid: entity.uid, way: 'push' };
  };

const observeDebugOverlayBottom = (debugTools: DebugRuntime | undefined, quickbar: HTMLElement): void => {
  const debugOverlayRoot = document.getElementById('debug-overlay-root');
  if (!(debugTools && debugOverlayRoot)) {
    return;
  }
  const syncDebugOverlayBottom = () => {
    const box = quickbar.getBoundingClientRect();
    const style = getComputedStyle(quickbar);
    if (quickbar.hidden || style.display === 'none' || box.height === 0) {
      debugOverlayRoot.style.removeProperty('--debug-overlay-bottom');
      debugOverlayRoot.style.setProperty('--debug-overlay-gap', '0px');
      return;
    }
    debugOverlayRoot.style.setProperty('--debug-overlay-bottom', `${window.innerHeight - box.top}px`);
    debugOverlayRoot.style.removeProperty('--debug-overlay-gap');
  };
  const quickbarObserver = new ResizeObserver(syncDebugOverlayBottom);
  quickbarObserver.observe(quickbar);
  syncDebugOverlayBottom();
  globalThis.addEventListener('pagehide', () => quickbarObserver.disconnect(), { once: true });
};

const startPlayWith = (
  engine: Engine,
  debugModule: DebugModule | undefined,
  options: StartPlayOptions,
  {
    actorFigureFiles,
    lettering,
  }: { readonly actorFigureFiles: ActorFigureFiles; readonly lettering: SignLettering | undefined },
) => {
  const keyboardInput = options.keyboard;
  const inputBindings = keyboardInput.registry;
  const { config, registry, streamer, renderer, camera, meshes } = engine;
  const lines = actionText(registry);
  const autosave = autosaveTuning(registry);
  const inputTarget = renderer?.domElement ?? $('view');
  const { owner: worldLoading, draw: drawWorldLoading } = playLoadingFor(engine, options);
  configureRestoreFailure(streamer, options.saveController);
  configureReplayStreaming(engine, options.replay);
  const { scale } = config;
  const s = scale.blockSize;
  const worldOptions: SaveWorldOptions = {
    startId: config.startId,
    blockSize: s,
    site: config.site,
    storeys: config.storeys,
    density: config.density,
  };
  const { guide, drawGuidance } = createPlayGuidance(engine, inputBindings);

  const playerStart = playerStartFromWorld(engine, scale, config.debugStart, {
    restoring: options.restore !== undefined,
    focus: config.focus,
  });
  let debugTools: DebugRuntime | undefined;
  const framePhases = new FramePhases(() => realNow());
  const spectator = new SpectatorCamera();
  /** The player's own drive; made once the session and the view are. */
  let driver: Driver | undefined;
  /**
   * Whether the camera has left the player's eyes: the avatar stands whole where it was left, and every input that
   * would act for it, through the session's controls or straight from the page, is silenced.
   */
  const cameraDetached = (): boolean =>
    spectator.enabled || debugTools?.detachedView !== undefined || driver?.detachedView !== undefined;
  let replayPlayer: InputReplayPlayer | undefined;
  const shouldCancelForViewerFocus = (reason: InputCancellationReason): boolean =>
    shouldCancelInputForViewerFocus(reason, replayPlayer !== undefined);
  const input = new Input(inputTarget, keyboardInput, {
    dominantUseAllowed: () => !(debugTools?.buildOn || cameraDetached()),
    cancelOnBlurAllowed: () => shouldCancelForViewerFocus('window-blur'),
    viewerInputAllowed: () => worldLoading.ready && replayPlayer === undefined,
  });
  input.controls.yaw = playerStart.yaw;
  const playerSenseTuning = claimed(registry.senses, 'player');
  if (!playerSenseTuning) {
    throw new Error('Missing player sense tuning');
  }
  const {
    throwMaxDistanceMetres,
    throwChargeSimSeconds,
    throwMinimumHoldSimSeconds,
    throwStanceDropHoldRealSeconds,
    wornLightToggleHoldRealSeconds,
    throwArmSpeedMetresPerRealSecond,
    throwArmEnergyJoules,
  } = playerSenseTuning.light;
  const itemThrowTuning = {
    maximumDistanceMetres: throwMaxDistanceMetres,
    chargeSimSeconds: throwChargeSimSeconds,
    armSpeedMetresPerRealSecond: throwArmSpeedMetresPerRealSecond,
    armEnergyJoules: throwArmEnergyJoules,
  };
  const pendingPlayerTickActions = new PlayerTickActions();
  let interactionPress: WorldPress | undefined;
  const actionMenu = new ActionMenu();
  const furnitureActions = (entity: BlockEntity): ItemAction[] =>
    furnitureActionsFor(inventory, entity, session.character.knownRecipes);
  const actionMenuTuning = claimed(registry.ui, 'interface')!.actionMenu;
  const furnitureMenuEntries = (entity: BlockEntity): RadialAction[] =>
    radialEntries(furnitureActions(entity), actionMenuTuning.directions.furniture);
  const heldMenuEntries = (item: Item): RadialAction[] =>
    heldRadialEntries(survival.availableItemActions(item), screenText.actionMenu.treat, actionMenuTuning.directions);
  const emoteMenuEntries = (): RadialAction[] =>
    emoteRadialEntries(router.emotes, screenText.emote, actionMenuTuning.directions);
  /** Each way of clearing a downed body, labelled by its plan; a way it can't take now shows why, unchosen. */
  const downedBodyMenuEntries = (id: EntityId): RadialAction[] => {
    const plans = DOWNED_BODY_WAYS.map((way) => session.downedBodyPlan(id, way));
    return radialEntries(
      DOWNED_BODY_WAYS.map((way, index) => {
        const plan = plans[index]!;
        return { id: way, label: plan.ok ? plan.label : plan.reason };
      }),
      actionMenuTuning.directions.body,
    ).map((entry, index) => (plans[index]!.ok ? entry : { ...entry, unavailable: true }));
  };
  const aimedTankDraws = ({ vehicleId, filler }: Extract<InteractionTarget, { kind: 'vehicle' }>): TankDrawMenu =>
    tankDrawMenu(
      () => {
        const tank = inventory.vehicles.get(vehicleId)?.fittings.find(({ id }) => id === filler?.tankId)?.item;
        return tank
          ? tankDraws(
              {
                inventory,
                pourRefusal: (sourceUid, receiverUid) => session.pours.vesselRefusal(sourceUid, receiverUid),
              },
              tank,
            )
          : [];
      },
      { blocked: screenText.interaction.blocked, directions: actionMenuTuning.directions.filler },
    );
  /**
   * A vehicle part's held actions: a filler cap draws from its tank with a vessel in hand, a seat with a way in, or its
   * backrest, offers getting in, and stowed kit the choices of `vehicleHeldEntries`, which says how a refused seat
   * is offered.
   */
  const vehicleMenuEntries = (
    target: Extract<InteractionTarget, { kind: 'vehicle' }>,
    draws: TankDrawMenu = aimedTankDraws(target),
    offers?: ReturnType<typeof vehicleOffers>,
  ): RadialAction[] => {
    if (target.filler) {
      return draws.entries;
    }
    // The hint hands over its own offer: an admission traces the way in, and the hint is drawn every frame.
    const { admission, kit, verbs, open } = offers ?? vehicleOffers(inventory, session.seat, target);
    return vehicleHeldEntries(
      { admission, kit: kit !== undefined, operate: verbs?.[open ? 'close' : 'open'] },
      {
        take: screenText.actionMenu.wield,
        getIn: screenText.vehicle.getIn,
        work: screenText.vehicle.workOn,
        inventory: screenText.vehicle.openInventory,
        blocked: screenText.interaction.blocked,
      },
      actionMenuTuning.directions.vehicle,
    );
  };
  /** A plug's one held action, greyed out with the reason when the unplug is refused. */
  const plugMenuEntries = ({ entityUid, socket }: { entityUid: number; socket: number }): RadialAction[] => {
    const entity = entities.byUid(entityUid);
    if (!(entity && entities.plugAt(entity, socket))) {
      return [];
    }
    const work = session.cables.unplugAdmission(entity, socket);
    return refusableEntries(
      {
        id: 'unplug',
        label: actionText(registry).cables.unplug,
        refusal: 'refusal' in work ? work.refusal : undefined,
      },
      { blocked: screenText.interaction.blocked, directions: actionMenuTuning.directions.plug },
    );
  };
  /** The plug whose ring is open. */
  let plugMenu: { entityUid: number; socket: number } | undefined;
  /**
   * The part or filler cap whose held actions the open ring offers, the draw as it shows it, and what it was opened at
   * (`vehicleRingAim`).
   */
  let vehicleMenu:
    | { part: Extract<InteractionTarget, { kind: 'vehicle' }>; draws: TankDrawMenu; aim: string | undefined }
    | undefined;
  /**
   * A world item's held actions when it has more than wielding: a placed charge with its pin in offers pulling it.
   * Without that, the hold wields at once and no ring opens.
   */
  const itemMenuEntries = (item: Item): RadialAction[] =>
    session.placedPin.offered(item)
      ? radialEntries(
          [
            { id: 'wield', label: screenText.actionMenu.wield },
            { id: 'pull-pin', label: screenText.actionMenu.pullPin },
          ],
          actionMenuTuning.directions.item,
        )
      : [];
  const emotePress = new EmotePress({
    menu: actionMenu,
    entries: emoteMenuEntries,
    perform: (emote) => router.emotes.perform(emote),
  });
  const openTarget = (
    source: 'furniture' | 'held' | 'body' | 'vehicle' | 'filler' | 'item' | 'plug',
  ): number | undefined => {
    const { opened } = actionMenu;
    return opened?.source === source ? opened.uid : undefined;
  };
  const vehicleRingOpen = (): boolean =>
    vehicleMenu !== undefined && (openTarget('vehicle') ?? openTarget('filler')) !== undefined;
  const openHeldItem = (): Item | undefined => {
    const uid = openTarget('held');
    return uid === undefined ? undefined : inventory.itemByUid(uid);
  };
  /** The open menu's entries, or nothing once its target has gone. */
  const openMenuEntries = (): RadialAction[] | undefined => {
    if (actionMenu.opened?.source === 'emote') {
      return emoteMenuEntries();
    }
    const item = openHeldItem();
    return item ? heldMenuEntries(item) : targetMenuEntries();
  };
  /** The entries of a menu on something aimed at. */
  const targetMenuEntries = (): RadialAction[] | undefined => {
    const bodyId = openTarget('body');
    if (bodyId !== undefined) {
      return downedBodyMenuEntries(bodyId);
    }
    if (openTarget('plug') !== undefined) {
      return plugMenu && plugMenuEntries(plugMenu);
    }
    if (openTarget('vehicle') !== undefined || openTarget('filler') !== undefined) {
      return vehicleMenu && vehicleMenuEntries(vehicleMenu.part, vehicleMenu.draws);
    }
    const itemUid = openTarget('item');
    if (itemUid !== undefined) {
      const placed = inventory.itemByUid(itemUid);
      return placed && itemMenuEntries(placed);
    }
    const uid = openTarget('furniture');
    const entity = uid === undefined ? undefined : entities.byUid(uid);
    return entity && furnitureMenuEntries(entity);
  };
  let audio: GameAudio;
  /** Nothing of a vehicle sounds while the game is paused, so an engine does not idle under the menu. */
  const heardVehicleVoices = (): readonly VehicleVoiceFeed[] => (sim.paused ? [] : (driver?.voices ?? []));
  const playSessionSound = (sound: Readonly<SoundEmission>): void =>
    audio.play(sound, sound.position.map((v) => v * s) as Vec3);

  // ---- simulation ----

  let playtestObserver: PlaytestObserver | undefined;
  let debugLaserEnabled = true;
  /** World activity before successor entry must not rewrite the death checkpoint. */
  let deathSnapshot = restoredDeathCheckpoint(options.restore);
  const inputRecording = createInitialInputRecording(deathSnapshot);
  let replaySample: ReplayControlSample | undefined;
  let dispatchReplayAction: (action: ReplayAction, sample: ReplayControlSample) => void = () => undefined;
  replayPlayer = createInputReplayPlayer(options.replay?.inputs, (action, sample) =>
    dispatchReplayAction(action, sample),
  );
  const debugGunPose = new DebugGunPose(config.debug);
  let thirdPersonViewEnabled = false;
  const thirdPersonOrbit = new ThirdPersonOrbit();
  let backquoteGesture: BackquoteOrbitGesture | undefined;
  let perceptionLabelsEnabled = false;
  const router = createCommandRouter({
    controls: input.controls,
    registry,
    session: () => session,
    inventory: () => inventory,
    sim: () => sim,
    presentation: {
      refusal: (reason, atSimSeconds) => showRefusal(reason, atSimSeconds),
      noPrimaryAction: (item, atSimSeconds) => showRefusal(primaryActionHint(registry, item), atSimSeconds),
      notice: (text) => showNotice(text),
      closeInventoryScreen: () => closeInventoryScreen(),
      syncMenuState: () => syncMenuState(),
      openInventory: (tab) => openInventory(tab),
      openFurnitureChoices: (entity, actions) => {
        const direct = actionMenu.open(
          'furniture',
          entity,
          radialEntries(actions, actionMenuTuning.directions.furniture),
        );
        const payload = direct && furnitureChoicePayload(entity, direct);
        if (payload) {
          const reason = router.dispatchScreenCommand(payload);
          if (reason) {
            showRefusal(reason, sim.time);
          }
        }
      },
      beginSearch: (entity) => playtestObserver?.beginSearch(entity, nameOf(entity)),
      weaponInspected: (item) => guide?.weapons.inspected(item, registry),
      throwVisual: (launch, owner) => itemThrows.spawn(launch, owner),
      spectatorAllows: (action) =>
        spectator.allowsCommand(action) ||
        isDriverCommandFor(driver, action) ||
        // In a car the use key is the seat's, as the driving keys are.
        (action === 'world.interact' && driver?.carContext !== undefined),
      screenInputCommand: (command) => screen.onInputCommand(command),
      locomotionPressed: (action) => resetOrbitOnLocomotion(action, thirdPersonOrbit),
      modal: {
        toggleMainMenu: () => {
          mainMenuOpen = !mainMenuOpen;
          syncMenuState();
        },
        mainMenuOpen: () => !currentMenuState().overlayHidden,
        readingOpen: () => reading.isOpen,
        readingAction: (command) => reading.onAction(command),
        readingMovementAction: () => {
          if (reading.bookUid === undefined) {
            return false;
          }
          reading.close();
          return true;
        },
        toggleInventory: () => toggleInventory(),
        screenOpen: () => screen.isOpen,
        screenAction: (command) => screen.onAction(command),
      },
      debugCommand: (action, at) => handleDebugCommand(action, at),
      debugRelease: (action) => handleDebugRelease(action),
      hintCommand: (action, phase, at) => handleHintCommand(action, phase, at),
      pickingCommand: (action) => placementPicking.command(action),
      pickHeldPlacement: (itemUid) => enterHeldPlacementPicking(itemUid),
    },
    active: () => worldLoading.ready && (Boolean(options.replay) || (input.locked && !input.menuPointer)),
    worldReady: () => worldLoading.ready,
    pointerLocked: () => input.locked,
    menuPointer: () => input.menuPointer,
    beforeSleep: () => {
      if (deathSnapshot === undefined) {
        options.saveController?.beforeSleep();
      }
    },
    replaying: () => replayPlayer !== undefined,
    replayPlayer: () => replayPlayer,
    replaySample: () => replaySample,
    setReplaySample: (sample) => {
      replaySample = sample;
    },
    recorder: () => activeInputRecorder(inputRecording, Boolean(sim.dead), deathSnapshot !== undefined),
    tickRecorder: () => activeTickInputRecorder(inputRecording, deathSnapshot !== undefined),
    stopRecordingForColumnOverflow: () => stepper.stopRecordingForColumnOverflow(),
    inputContext: () => inputContext(),
    pendingPlayerTickActions,
    gunPose: debugGunPose,
    buildMode: () => Boolean(debugTools?.buildOn),
    handlingBusy: () => queue.busy,
    sprinting: () => session.sprinting,
    itemThrowTuning,
    throwMinimumHoldSimSeconds,
    scale,
    pick: {
      worldSeed: config.seed,
      isSolid: (x, y, z) => session.terrainRayCells(x, y, z),
      isOpaque: engine.isOpaque,
    },
    advanceHeldStrip: (uid, time, held) => magazines.advanceHeldStrip(uid, time, held),
    selectedMagazineAction: (item) => survival.selectedItemAction(item)?.magazine,
    firearmShotInput: (uid, atSimSeconds) => session.firearmShotInput(uid, atSimSeconds),
    fire: (shot) => firearms.fire(shot),
    fireReason: (uid) => firearms.fireReason(uid),
    descending: () => keyboardInput.held('noclip.descend'),
    liveGestures: {
      crouchProne: {
        keyDown: (action, at) => crouchProneInput.keyDown(action, at),
        keyUp: (action, at) => crouchProneInput.keyUp(action, at),
      },
      throwStance: {
        keyDown: (action, at) => throwStanceInput.keyDown(action, at),
        keyUp: (action, at) => throwStanceInput.keyUp(action, at),
      },
      wornLight: {
        keyDown: (action, at) => wornLightInput.keyDown(action, at),
        keyUp: (action, at) => wornLightInput.keyUp(action, at),
      },
      interact: {
        keyDown: (action, at) => {
          actionMenu.sync('furniture', undefined);
          actionMenu.sync('body', undefined);
          actionMenu.sync('vehicle', undefined);
          actionMenu.sync('filler', undefined);
          actionMenu.sync('item', undefined);
          actionMenu.sync('plug', undefined);
          interactionPress = pressedNow();
          interactInput.keyDown(action, at);
        },
        keyUp: (action, at) => {
          // The press that held a furniture, body, vehicle or item menu open confirms what it points at on release.
          const confirming =
            openTarget('furniture') !== undefined ||
            openTarget('body') !== undefined ||
            openTarget('vehicle') !== undefined ||
            openTarget('filler') !== undefined ||
            openTarget('item') !== undefined ||
            openTarget('plug') !== undefined;
          interactInput.keyUp(action, at);
          if (confirming) {
            interactionPress = pressedNow();
            completeWorldInteraction('pocket');
          }
          interactionPress = undefined;
        },
      },
      offHandUse: {
        keyDown: (at) => pressHeldUse('off', at),
        keyUp: (at) => heldActionPress.release('off', at),
      },
      quickbar: {
        keyDown: (slot, at) => quickbarInput.keyDown(slot, at),
        keyUp: (slot, at) => quickbarInput.keyUp(slot, at),
      },
      emote: {
        keyDown: () => emotePress.press(),
        keyUp: () => emotePress.release(),
      },
      cancelHeld: () => cancelHeldInput(),
    },
  });
  const startDef = requireStart(config.content, config.startId, config.debug);
  const vehiclePhysics = options.vehiclePhysics(engine);
  const session = createSession({
    registry,
    vehicleMotion: vehiclePhysics,
    actorFigureFiles,
    aroundActorTick: framePhases.actorTick,
    ...(options.restore
      ? {}
      : {
          startState: {
            def: startDef,
            ...sessionChildSource(engine.site),
            debugStartKit: config.debug,
            loseSupport: (cell: Vec3) => engine.simulationWorld.support.lost(registry, cell, s),
          },
        }),
    scenario: engine.scenario,
    powerDevices: engine.powerDevices,
    powerRegions: engine.powerRegions,
    siteSpills: engine.siteSpills,
    objective: scenarioObjective(engine.site),
    discovery: scenarioDiscovery(engine.site),
    ...sessionOutfitSource(engine.site),
    handedness: options.handedness,
    world: engine.simulationWorld,
    terrainDestruction: { terrain: engine.canonicalTerrain, source: engine },
    isSolid: engine.isSolid,
    isOpaque: engine.isOpaque,
    isLightBlocking: engine.isLightBlocking,
    scale,
    seed: config.seed,
    voicePitchOverrides: config.debugVoicePitch,
    wobbleFlatOverride: config.debugWobbleFlat,
    wobbleNoiseScaleOverride: config.debugWobbleNoiseScale,
    start: config.start,
    spawn: playerStart.position,
    entities: engine.entities,
    skyFields: engine.skyFields,
    registerVehicles: (owner) => registerLayoutVehicles(owner, engine.vehicles),
    terrainFloor: terrainFloorOf(engine.groundAt, s),
    ...(options.restore ? { restore: options.restore } : {}),
    ready: (x, z) => engine.simulationWorld.ready(x, z),
    actorReady: (x, z) => engine.simulationWorld.ready(x, z),
    controls: Object.assign(debugGunPose.guard(silenceAvatar(spectator.guard(router.controls), cameraDetached)), {
      drive: () => driver?.driveKeys,
      gripTaken: () => cancelHeldInput(),
    }),
    // The session works in blocks; playback is in metres.
    audio: {
      play: playSessionSound,
      onMoveStart: (move, ownerLocation, position, time) => {
        const takeSound =
          move.from.kind === 'pocket' ? defOf(registry, move.from.owner.type).container?.takeSound : undefined;
        const cue = handlingMoveStartCue(move, ownerLocation, position, takeSound);
        if (cue) {
          session.playPlayerSound(cue.event, time);
        }
      },
      onMoveComplete: (move, time) => {
        const cue = handlingMoveCompleteCue(move, registry, dropReceivers);
        if (cue) {
          session.playWorldSound(cue.event, cue.position, time);
        }
      },
    },
    notice: (text) => showNotice(text),
    refusal: (text) => showRefusal(text, sim.time),
    onRead: (request) => {
      reading.open(request);
      if (request.itemType) {
        playtestObserver?.readItem(request.itemType, sim.calendar);
      }
    },
    onHandlingOutcomes: (result) => playtestObserver?.handlingOutcomes(result),
    onConsumed: (type) => guide?.consumed(type),
    onHandlingOutcome: (item, outcome) => guide?.weapons.handling(item, outcome, registry),
    onDischarge: (item, sighted) => guide?.weapons.discharged(item, sighted, registry),
    onCompletedSwing: (isFist) => {
      if (isFist) {
        guide?.unarmedHit();
      }
    },
    onConsumableSwapped: (deviceType) => guide?.consumableSwapped(deviceType),
    onOpened: (type) => guide?.opened(type),
    onUnpacked: (type) => guide?.weapons.unpackedAmmo(type),
    onFirearmEjection: (effect) =>
      caseEffects.spawn({
        ...effect,
        landingPosition: caseLandingWorldPosition(
          effect.landingPosition,
          s,
          firearmsCombatTuning(registry).caseEjection.landingLiftMetres,
        ),
      }),
    onFirearmCaseLanded: (seed, item, instanceIndex, time) => {
      const location = inventory.locate(item);
      if (location?.kind !== 'pile') {
        return;
      }
      const cue = caseLandingCue(item.type, location.pile.pos, registry, dropReceivers);
      if (cue) {
        session.playWorldSound(cue.event, cue.position, time);
      }
      const placement = pileScatterPlacements({
        registry,
        pile: location.pile,
        worldSeed: config.seed,
        blockSize: s,
        floor: session.pileFloor,
      }).filter(({ item: placed }) => placed.uid === item.uid)[instanceIndex];
      if (placement) {
        caseEffects.retarget(seed, placement.position);
      }
    },
    onFirearmTrajectory: ({ traces }) => view.impactEffects.fire(traces, config.debug && debugLaserEnabled),
    onTerrainEdited: (chunks, source) => streamer.markEdited(chunks, source),
    onDetonation: (at, radiusMetres) => view.blastFlashes.spawn(at, radiusMetres),
    onFuseLit: (item) => {
      const model = registry.items.get(item.type)?.model;
      const lever = model ? registry.models.get(model)?.lever : undefined;
      if (lever) {
        view.leverProps.lit(item.uid, lever);
      }
    },
    onBlock: (jolt) => view.block(jolt),
    onAcidImpact: (position, type) => view.acidEffects.splash(position, type.acidSpit!.presentation),
    onCastShotEnd: (end) => view.castShots.ended(end),
    onTurretShot: (shot) => view.turretFired(shot),
    debug: () => debugTools,
    // Presentation only: what the simulation decided (a part severed, an actor dead) drawn as debris and a
    // corpse, blood for every wound, and flesh chunks for a carve or a hard hit. Only MobActorMeshes implements the actor-effect hooks; ActorMeshes leaves
    // them undefined.
    actorEffects: {
      onWound: (id, _actor, hit, damage) => {
        actorMeshes.actorWounded?.(id, hit);
        view.gore.spray(hit, damage);
        view.gore.wounded(hit, damage);
      },
      onSever: (id, actor, part, hit) => {
        const launchVelocity = actorMeshes.actorSevered?.(id, part, hit, actor);
        view.gore.severed(hit, launchVelocity, actor.type.severedSpurt);
      },
      onCarve: (id, actor, cells, hit) => {
        actorMeshes.actorCarved?.(id, actor);
        view.gore.carved(hit, cells.length);
      },
      onIncapacitated: (id, actor) => actorMeshes.actorIncapacitated?.(id, actor),
      onDeath: (id, actor) => actorMeshes.actorDied?.(id, actor, [...body.pos]),
      ...(config.debug ? { onMeleeResult: (result) => debugTools?.recordMeleeResult(result) } : {}),
      onMeleeContact: (impulse) => view.recoil(impulse),
    },
  });
  audio = new GameAudio({
    registry,
    blockSize: s,
    isSolid: session.isSoundBlocking,
    tuning: playerSenseTuning,
    files: options.assets.audio,
    report: appendError,
  });
  document.addEventListener('pointerdown', () => audio.unlock(), { once: true });

  const { sim, inventory, entities, feet, pileDistance, entityDistance, nameOf } = session;
  sim.onFrameAdvance = (event) => {
    if (!replayPlayer && deathSnapshot === undefined) {
      recordFrameAdvance(inputRecording, event);
    }
  };
  let { queue, firearms, magazines, aim, quickbar, survival, rest, body, playerCombat } = session;
  /** A new character after death brings its own owners, while the world's owners above stay. */
  const bindControlledCharacter = (): void => {
    ({ queue, firearms, magazines, aim, quickbar, survival, rest, body, playerCombat } = session);
  };
  // What a pile settles on, for the sound its arrival makes.
  const dropReceivers = {
    blockIdAt: (x: number, y: number, z: number) => engine.simulationWorld.getBlock(x, y, z),
    entities: inventory.entities,
    vehicles: inventory.vehicles,
    blockSize: s,
  };
  const playHalted = { value: false };
  const opticZoom = new OpticZoom(registry);
  const zoomFirearm = () => session.raisableFirearm();
  const { hasGunPoseInput, isFirearmReady, isAimingDownSights, shouldPlayerBlock } = router.readiness;
  /** Effective ADS: wanted and, for a long gun, acquired through its Combat-owned acquisition time. */
  const isAimedDownSights = (): boolean => {
    const gun = session.raisableFirearm();
    return gun !== undefined && isAimingDownSights() && firearms.isAdsAcquired(gun.uid);
  };
  /**
   * The view's share of the aim from hip to sights: it rides the sim's acquisition progress while the
   * sights are wanted and settles back over the content blend once they are not. Presentation state
   * only; it reads the simulation and never writes it (`packages/deadvox/DESIGN.md`, "Combat and noise").
   */
  const adsViewBlend = claimed(registry.figures, 'player')!.aimPose.ads.viewBlend;
  let adsAimShown = 0;
  const adsAimTarget = (): number => {
    const gun = session.raisableFirearm();
    if (!(gun && isAimingDownSights())) {
      return 0;
    }
    const progress = firearms.adsAcquisitionProgress(gun.uid);
    const eased = adsViewBlend.easing === 'smoothstep' ? progress * progress * (3 - 2 * progress) : progress;
    return eased;
  };
  const advanceAdsAim = (dt: number): void => {
    const target = adsAimTarget();
    adsAimShown =
      target >= adsAimShown
        ? target
        : Math.max(target, adsAimShown - dt / Math.max(adsViewBlend.blendBackRealSeconds, Number.EPSILON));
  };
  /** The aim is in view while it is wanted or still settling back; the pose blends by the share shown. */
  const adsViewActive = (): boolean => isAimingDownSights() || adsAimShown > 0;
  const adsViewPose = () => playerAdsPose(inventory, adsViewActive(), aim.frame, adsAimShown);
  const { lookSensitivityRadiansPerPixel, freeLook } = playerTuning(registry).aim;
  input.controls.setFreeLook(freeLook, () => spectator.enabled || isAimingDownSights());
  input.setLookSensitivity(
    lookSensitivityRadiansPerPixel,
    () => 1 + (opticZoom.appliedPower(zoomFirearm(), adsViewActive()) - 1) * adsAimShown,
  );
  const { compression } = sim;
  if (session.restoredLook) {
    input.controls.yaw = session.restoredLook.yaw;
    input.controls.pitch = session.restoredLook.pitch;
    input.controls.walking = session.restoredLook.walk;
  }
  let snapshotIds = {
    worldId: options.restore?.world.id ?? '',
    characterId: options.restore?.character.id ?? '',
  };
  const captureSnapshot = () => deathSnapshot ?? session.snapshot(snapshotIds);
  const snapshotHistory = createSnapshotHistory();
  if (!(options.saveController || options.restore)) {
    snapshotIds = { worldId: crypto.randomUUID(), characterId: crypto.randomUUID() };
  }
  const { actors: actorSystem, actorStore } = session;
  const { load: applyColumnLoad, unload: applyColumnUnload } = columnArrival(session, engine);
  const replayDriver = createInputReplayDriver(replayPlayer, {
    terrain: {
      publishReplayColumn: (cx, cz) => streamer.publishReplayColumn(cx, cz),
      unloadForReplay: (cx, cz) => streamer.unloadForReplay(cx, cz),
      isReady: (x, z) => engine.simulationWorld.ready(x, z),
    },
    onColumnLoad: applyColumnLoad,
    onColumnUnload: applyColumnUnload,
    simulation: {
      currentSimSeconds: () => sim.time,
      nextPlayerTickEnd: () => {
        const player = sim.scheduler.snapshotState().systems.find(({ id }) => id === 'player');
        if (!player) {
          throw new Error('Replay simulation has no player scheduler cursor');
        }
        return player.done + sim.scheduler.stepOf('player', sim.compression.c);
      },
      playerTicks: () => sim.scheduler.tickCounts().get('player') ?? 0,
      compression: sim.compression,
    },
    frameReplay: (realSeconds) => session.frameReplay(realSeconds),
    playerPosition: () => body.pos,
  });
  streamer.onColumn = (cx, cz) => {
    if (replayPlayer) {
      return;
    }
    applyColumnLoad(cx, cz);
    if (!(deathSnapshot || sim.dead)) {
      recordStreamedColumnChange(inputRecording, {
        cx,
        cz,
        generated: true,
        simTimestamp: sim.time,
        simCompression: sim.lastFrameCompression,
      });
    }
  };
  streamer.onColumnUnload = (cx, cz) => {
    if (replayPlayer) {
      return;
    }
    applyColumnUnload(cx, cz);
    if (!(deathSnapshot || sim.dead)) {
      recordStreamedColumnChange(inputRecording, {
        cx,
        cz,
        generated: false,
        simTimestamp: sim.time,
        simCompression: sim.lastFrameCompression,
      });
    }
  };
  streamer.warmColumn = session.warmGround;
  const view = createPlayView(engine, inventory, appendError, {
    models: options.assets.models,
    lettering,
    actorFigureFiles,
    ragdoll: options.ragdoll,
    probes: options.page.probes,
    poweredLights: () => session.power?.lights() ?? [],
    instrumentRead: (entity) => session.power?.instruments(entity),
    lampReach: session.lampReach,
    physicalSolid: session.physicalSolid,
    pointSolids: session.pointSolids,
    slopes: session.slopes,
    pileGround: { floor: session.pileFloor, version: session.restingGroundVersion },
    restingGround: {
      isSolid: session.physicalSolid,
      slopes: session.restingSlopes,
      version: session.lieSupportVersion,
    },
    phases: worldLoading.phases,
  });
  input.setMouseLookOverride((movementX, movementY) => {
    // Look holds while a menu is open, so choosing cannot lose its target.
    const entries = openMenuEntries();
    if (entries) {
      actionMenu.point(entries, { x: movementX, y: movementY }, actionMenuTuning);
      return true;
    }
    // A debug tool's camera takes the mouse as its own look, leaving the avatar's untouched.
    if (debugTools?.detachedView) {
      debugTools.lookDetached(movementX, movementY);
      return true;
    }
    if (driver?.look(movementX, movementY)) {
      return true;
    }
    return thirdPersonOrbit.rotate(
      movementX,
      movementY,
      isPlayerThirdPersonView(thirdPersonViewEnabled, cameraDetached()),
    );
  });
  input.setHeldUseOverride({
    press: (at) => pressHeldUse('dominant', at),
    release: (at) => heldActionPress.release('dominant', at),
  });
  const { weather, caseEffects, itemThrows, impactEffects, flashlight, actorMeshes } = view;
  const damageEvents = sim.events.reader();

  // ---- UI ----

  const overlay = $('overlay');
  const gameCursor = mountGameCursor($('game-cursor-root'));
  const inventoryPanel = $('inventory');
  const { screenText } = claimed(registry.ui, 'interface')!;
  const reading = mountReading($('reading'), screenText.reading, inputBindings, {
    changed: () => syncMenuState(),
    closing: () => router.readingClosed(),
  });
  const isBookComplete = (bookUid: number): boolean => {
    const book = inventory.itemByUid(bookUid);
    const definition = book && registry.items.get(book.type);
    return Boolean(definition?.book?.recipes.every((recipe) => session.character.knownRecipes.has(recipe)));
  };
  const hud = $('hud');
  const hudOptions = readHudOptions();
  const hudOptionsText = {
    labels: screenText.hudOptionLabels,
    heading: screenText.options.hudHeading,
    showHud: screenText.options.showHud,
  };
  const drawHudOptions = () =>
    renderHudOptions($('hud-options'), { text: hudOptionsText, keys: inputBindings }, hudOptions, (key, value) => {
      hudOptions[key] = value;
      writeHudOptions(hudOptions);
      drawHudOptions();
    });
  drawHudOptions();
  const prompt = $('prompt');
  const actionRadialRoot = $('action-radial');
  const drawActionRadial = mountActionRadial(actionRadialRoot, actionMenuTuning);
  /**
   * Draws the open menu's ring, which follows the interaction hints' visibility, or a child ring or the emote ring,
   * which own input with no ordinary action behind them and so always show.
   */
  const drawActionMenu = (ringVisible: boolean): void => {
    const entries = openMenuEntries() ?? [];
    const ownsInput = actionMenu.childOpen || actionMenu.opened?.source === 'emote';
    const ring = ringVisible || ownsInput ? (actionMenu.ring(entries) ?? []) : [];
    const centre = actionMenu.canReturn(entries) ? screenText.actionMenu.back : undefined;
    drawActionRadial(ring, actionMenu.choice(entries)?.id, actionMenu.pull, centre);
  };
  /** Closes the held menu once its item leaves the hands or its child ring has nothing left to offer. */
  const syncHeldActionMenu = (paused: boolean): void => {
    const item = openHeldItem();
    const inHand = item && survival.handOf(item) !== undefined ? item : undefined;
    actionMenu.sync('held', inHand?.uid, paused);
    if (actionMenu.childOpen && inHand) {
      actionMenu.ring(heldMenuEntries(inHand));
    }
  };
  const quickbarBox = $('quickbar');
  const handlingBox = $('handling');
  const restBox = $('rest');
  appendError(engine.contentErrors);
  renderAudioOptions(
    $('audio-options'),
    {
      labels: screenText.audioVolumeLabels,
      heading: screenText.options.audioHeading,
      volume: screenText.options.volume,
    },
    audio.settings,
    (category, value) => audio.setVolume(category, value),
  );
  renderGraphicsOptions($('graphics-options'), engine.graphics, screenText.options);

  /** A message that isn't an interruption, such as why a move was refused. */
  let notice = '';
  let noticeUntil = 0;
  const bleedingNotice = new TierNotice(sim.body.worstBleedingTier);
  const painNotice = new TierNotice(sim.body.pain.tier);
  const showNotice = (refusal: ActionRefusal) => {
    notice = refusalText(refusal);
    noticeUntil = realNow() + 3000;
  };
  const updateBodyNotices = (): void => {
    painNotice.update(sim.body.pain.tier, sim.body.tuning.pain.tiers, showNotice);
    // Bleeding speaks last, so on a shared frame its line, which asks for treatment, is the one shown.
    bleedingNotice.update(sim.body.worstBleedingTier, sim.body.tuning.bleeding.tiers, showNotice);
  };
  const painTierDef = (): BodyTuningDef['pain']['tiers'][number] | undefined => {
    const { tier } = sim.body.pain;
    return tier === undefined ? undefined : sim.body.tuning.pain.tiers[tier];
  };
  const showRefusal = createPlayRefusalPresenter(registry, audio, showNotice);

  let screen: InventoryScreen;
  let craftPanel: ReturnType<typeof mountCraftPanel>;
  const hooks: ScreenHooks = {
    bindings: inputBindings,
    activeFind: () => (screen.activeTab === 'crafting' ? craftPanel.find() : undefined),
    charger: (entity) => chargerPanel(entity, session.power, session.reach()),
    powerControl: (entity) =>
      powerControlPanel(entity, session.power, inventory) ??
      processControlPanel(entity, inventory, session.character.knownRecipes) ??
      fireControlPanel(entity, inventory),
    housingFaults: (entity) => housingFaults(registry, entity, session.power),
    chargerRevision: () => Math.floor(sim.time),
    pictures: view.pictures,
    itemView: view.pictures,
    feet,
    reach: session.reach,
    nearby: () => session.reach().piles,
    distance: (pile: Pile) => pileDistance(pile.pos),
    // A pocketless powered piece earns an entry only for its instruments.
    containers: () =>
      session
        .reach()
        .furniture.filter(
          (entity) => entity.pockets !== undefined || inventory.entities.defOf(entity).power?.instruments !== undefined,
        ),
    entityDistance,
    vehicleDistance: session.vehicleDistance,
    dispatch: router.dispatchScreenCommand,

    searching: session.searching,
    notice: showNotice,
    refusal: (text) => showRefusal(text, sim.time),
    describe: (item) => [
      ...survival.describe(item),
      ...firearms.describe(item),
      ...magazines.describe(item),
      ...pinDescription(session.fuses.state(item)),
    ],
    workOptions: (uid) => session.crafting.options(uid),
    recovery: (uid, choices) => session.crafting.recovery(uid, choices),
    character: () => session.character,
    body: () => sim.body,
    reviewControls: () => $('crafting'),
    needs: () => needsText(),
    wakeGameHour: () => (rest.canSetWakeTime ? { gameHour: rest.wakeGameHour } : undefined),
    actionRefusal: () => sim.body.actionRefusal,
    attachmentCandidates: (firearmUid, slotId) => session.firearmAttachments.offers(firearmUid, slotId),
  };
  screen = new InventoryScreen(inventoryPanel, inventory, () => queue, hooks);

  const vehicleDrawn = (vehicleId: number) =>
    vehicleDrawing(registry, vehicleId, inventory.vehicles.get(vehicleId)!, s);
  const sideFacingPlayer = (vehicleId: number): number => {
    const [x, y, z] = feet();
    return facingYaw(vehicleDrawn(vehicleId), [x * s, y * s, z * s], inventory.vehicles.carried(vehicleId)?.pose);
  };
  // Render-free play has no pictures, so the target keeps its name and rows without a second rendering path.
  const worldTargetView = () => {
    if (!view.pictures) {
      return;
    }
    return {
      pictures: view.pictures,
      depiction: (target: WorkTarget) =>
        target.kind === 'piece'
          ? view.pieceDepiction(target.piece, entities.defOf(target.piece))
          : view.vehicleDepiction([inventory.vehicles.get(target.id), inventory.version, view.modelsVersion()], () =>
              vehicleDrawn(target.id),
            ),
      version: (target: WorkTarget) => (target.kind === 'piece' ? undefined : view.modelsVersion()),
      openingYaw: (target: WorkTarget) => (target.kind === 'piece' ? undefined : sideFacingPlayer(target.id)),
      // A vehicle's sites are anchored where its depiction stands, so they need no frame of their own.
      frame: (target: WorkTarget) =>
        target.kind === 'piece' ? housingFrame(target.piece, entities.defOf(target.piece), s) : new Matrix4(),
    };
  };
  craftPanel = mountCraftPanel($('crafting'), session, {
    notice: (text) => showRefusal(text, sim.time),
    dispatch: router.dispatchScreenCommand,
    sites: eitherSites(
      housingSites(session),
      vehicleSites(vehicleSiteSource({ inventory, crafting: session.crafting }, { blockSize: s })),
    ),
    details: (itemUid, site) => screen.showDetails(itemUid, site),
    targetView: worldTargetView(),
    pickSpot: (recipeId) => enterPlacementPicking(recipeId),
  });
  const syncCraftPanel = () => {
    const reviewing = screen.activeTab === 'repair';
    craftPanel.update(
      screen.isOpen && !sim.dead,
      reviewing ? screen.worldWork : undefined,
      reviewing ? screen.cellWork : undefined,
    );
  };
  let revealActors = false;
  const recording = createAttemptRecording(
    engine.attemptPolicy,
    config.seed,
    () => localStorage,
    engine.site?.playtestMarks,
  );
  playtestObserver = recording?.observer;
  const scenarioAttemptFile = (): HandBackFile => {
    if (!session.scenarioRun) {
      throw new Error('Attempt reports require scenario run state');
    }
    const snapshot = captureSnapshot();
    return {
      name: `skelly-attempt-${snapshot.character.id}.json`,
      blob: new Blob(
        [
          JSON.stringify(
            {
              build: getBuildRevision(),
              saveWorldAddress: options.saveController?.worldKey || null,
              saveIdentity: options.saveController?.compatibilityDigest ?? null,
              site: config.site,
              seed: sim.seed,
              worldId: snapshot.world.id,
              characterId: snapshot.character.id,
              outcome: (sim.dead && 'dead') || (session.won && 'won') || 'running',
              death: sim.dead ?? null,
              run: session.scenarioRun,
              elapsedGameSeconds: sim.calendar - session.scenarioRun.startedAtGameTimestamp,
              searched: snapshot.character.inventory.entities.entities.filter((entity) => entity.searched).length,
              looted: snapshot.character.inventory.looted,
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    };
  };
  const attemptMetricsFile = recording?.file.bind(null, scenarioAttemptFile);
  const measureSnapshot = () => debugModule!.measureSnapshotForSession(captureSnapshot, session);
  const openInventoryScreen = (): void => {
    screen.open();
  };
  const closeInventoryScreen = (): void => {
    screen.close();
  };
  const replayPlayState = createReplayPlayStateBinding({
    getLeanAmount: () => session.leanAmount,
    setLeanAmount: (value) => session.restoreLean(value),
    getThrowingStance: () => router.throwingStance(),
    setThrowingStance: (value) => {
      router.setThrowingStance(value);
    },
    getReadyHeld: () => input.controls.rightMouseHeld,
    setReadyHeld: (value) => {
      input.controls.rightMouseHeld = value;
    },
    getAimingDownSights: () => input.controls.aimingDownSights,
    setAimingDownSights: (value) => {
      input.controls.aimingDownSights = value;
    },
    getInventoryOpen: () => screen.isOpen,
    setInventoryOpen: (value) => {
      if (value) {
        openInventoryScreen();
      } else {
        closeInventoryScreen();
      }
    },
  });
  const captureReplayStartState = (): ReplayStartState => replayPlayState.capture();
  const startInputRecorder = (): InputReplayRecorder | undefined => {
    // A recording's starting state holds no climb, so the live game drops one as its replay would.
    if (!options.replay) {
      session.ledge.drop();
    }
    return createInputReplayRecorder(Boolean(options.replay), captureSnapshot, streamer.generatedColumns(), {
      startState: captureReplayStartState,
      registry,
    });
  };
  const stepper = createSimulationStepper({
    sim,
    advance: (simDt, until) => session.frame(simDt, until),
    worldReady: () => worldLoading.ready,
    gameFrozen: () => debugTools?.frozen ?? false,
    replayPlayer,
    replayDriver,
    replay: options.replay,
    recording: inputRecording,
    captureSnapshot,
    generatedColumns: () => streamer.generatedColumns(),
    captureReplayStartState,
    // Read through the getter, which follows the controlled character.
    climb: {
      get pending() {
        return session.ledge.pending;
      },
      drop: () => session.ledge.drop(),
    },
  });

  const importReplay = (bytes: Uint8Array): void => {
    stashInputReplay(() => sessionStorage, bytes);
    options.page.reloadForReplay();
  };
  const inputReplayHooks: DebugHooks['inputReplay'] = {
    state: (): InputReplayStatusState => {
      if (!replayPlayer) {
        if (inputRecording.recorder) {
          return 'recording';
        }
        return inputRecording.stoppedReason ? 'stopped' : 'idle';
      }
      const verification = stepper.replayVerification;
      switch (verification) {
        case 'matched':
          return 'verified';
        case 'diverged':
        case 'unavailable':
          return verification;
        default:
          return 'playing';
      }
    },
    status: () =>
      inputReplayStatus({
        replayPlayer,
        inputRecorder: inputRecording.recorder,
        previousRecorder: inputRecording.previous,
        total: options.replay?.inputs.frames.length ?? 0,
        verification: stepper.replayVerification,
        verificationTick: stepper.replayVerificationTick,
        stoppedReason: inputRecording.stoppedReason,
      }),
    export: () => {
      if (inputRecording.stoppedReason) {
        throw new Error(inputReplayStoppedStatus(inputRecording.stoppedReason));
      }
      return withReplayExportGuard(session.hasFirearmHandlingOverrides(), () =>
        encodeRecentInputReplay(
          {
            previousRecorder: inputRecording.previous,
            recorder: inputRecording.recorder,
            stoppedReason: inputRecording.stoppedReason,
            endCompression: inputRecording.frozen ? inputRecording.frozenEndCompression : sim.lastFrameCompression,
          },
          worldOptions,
          captureSnapshot(),
        ),
      );
    },
    restart: () =>
      restartInputRecording(
        inputRecording,
        { replaying: replayPlayer !== undefined, worldReady: worldLoading.ready },
        startInputRecorder,
      ),
    import: importReplay,
  };
  bindPlayErrorReport({
    config,
    sim,
    input,
    metricsFile: attemptMetricsFile,
    exportReplay: inputReplayHooks.export,
    halted: playHalted,
    saveController: options.saveController,
  });
  const handBackStatus = $('playtest-export-status');
  const handBack = async (file: () => HandBackFile | Promise<HandBackFile>): Promise<void> => {
    try {
      const saved = await file();
      downloadFile(saved);
      handBackStatus.textContent = `Saved ${saved.name}`;
    } catch (error) {
      handBackStatus.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  // Assigned, not added: a later world on this page must not save each file twice.
  const exportMetrics = bindMetricsExport(attemptMetricsFile, handBack);
  $('playtest-replay-export').onclick = () =>
    handBack(async () => replayFile(await inputReplayHooks.export(), new Date()));
  $('playtest-export').hidden = false;
  let reviewMapOpen = false;
  const reviewMapFrame = createReviewMapFrame(config.debug);
  const toggleReviewMap = (open = !reviewMapOpen): void => {
    if (open === reviewMapOpen || !reviewMapFrame) {
      return;
    }
    reviewMapOpen = open;
    reviewMapFrame.hidden = !open;
    if (open) {
      debugTools?.closeMenus();
      const mapUrl = new URL(options.page.reviewMapHref);
      mapUrl.searchParams.set('overlay', '1');
      mapUrl.searchParams.set('seed', String(config.seed));
      mapUrl.searchParams.set('site', config.site);
      mapUrl.searchParams.set('start', config.startId);
      mapUrl.searchParams.set('storeys', String(config.storeys));
      if (config.density !== null) {
        mapUrl.searchParams.set('density', String(config.density));
      }
      const x = body.pos[0] * s;
      const z = body.pos[2] * s;
      mapUrl.searchParams.set('centerX', String(x));
      mapUrl.searchParams.set('centerZ', String(z));
      mapUrl.searchParams.set('playerX', String(x));
      mapUrl.searchParams.set('playerZ', String(z));
      mapUrl.searchParams.set('playerYaw', String(input.controls.yaw));
      reviewMapFrame.src = mapUrl.href;
      input.unlock();
      input.controls.cancel();
    } else {
      reviewMapFrame.src = 'about:blank';
    }
    syncMenuState();
    if (!open && started && !input.locked) {
      resume();
    }
    keyboardInput.sync();
  };
  const routeReviewMapKey = (message: Record<string, unknown>) => {
    if (typeof message.code !== 'string' || (message.phase !== 'down' && message.phase !== 'up')) {
      return;
    }
    const keyEvent = {
      code: message.code,
      shiftKey: message.shiftKey === true,
      altKey: message.altKey === true,
      ctrlKey: message.ctrlKey === true,
      metaKey: message.metaKey === true,
      repeat: message.repeat === true,
      isComposing: message.isComposing === true,
    };
    if (message.phase === 'down') {
      keyboardInput.pressForwarded(keyEvent);
    } else {
      keyboardInput.releaseForwarded(keyEvent);
    }
  };
  installReviewMapMessageListener(reviewMapFrame, routeReviewMapKey, () => toggleReviewMap(false));
  const thirdPerson = {
    enabled: () => thirdPersonViewEnabled,
    toggle: () => {
      thirdPersonViewEnabled = !thirdPersonViewEnabled;
      thirdPersonOrbit.reset();
      cancelBackquoteGesture(backquoteGesture);
    },
  };
  driver = createDriver({
    registry,
    blockSize: s,
    vehicles: inventory.vehicles,
    seat: session.seat,
    drive: session.drive,
    nowSimSeconds: () => sim.time,
    // Ground not published is heard as none.
    blockAt: (x, y, z) => {
      const block = engine.simulationWorld.getBlock(x, y, z);
      return block === NOT_LOADED ? 0 : block;
    },
    meshes: view.vehicles,
    keyHeld: (action) => keyboardInput.held(action),
    admitted: () => router.keyAdmitted(),
    keysRefused: () => !router.admitsKey(),
    lookSensitivityRadiansPerPixel: playerTuning(registry).aim.lookSensitivityRadiansPerPixel,
    viewRadiusChunks: () => config.radiusChunks,
  });
  debugTools = debugModule?.attachDebugTools({
    engine,
    keyboard: keyboardInput,
    admitMenu: (): boolean => currentMenuState().allowsDebugMenus,
    weather,
    flashlight,
    solidity: { isSolid: session.physicalSolid, isOpaque: session.isOpaque, rayCells: session.rayCells },
    get body() {
      return body;
    },
    inventory,
    get character() {
      return session.character;
    },
    newGame: options.restore === undefined,
    sim,
    input: input.controls,
    debugModifierHeld: () => keyboardInput.held('debug.gate'),
    reviewMap: { isOpen: () => reviewMapOpen, toggle: () => toggleReviewMap() },
    impactLaser: {
      enabled: () => debugLaserEnabled,
      toggle: () => {
        debugLaserEnabled = !debugLaserEnabled;
        if (!debugLaserEnabled) {
          impactEffects.update(0, false);
        }
      },
    },
    roll: () => view.cameraRoll,
    actors: () => actorSystem,
    actorRenderer: actorMeshes,
    seat: session.seat,
    drive: session.drive,
    driveLook: driver.driveLook,
    colliderLines: vehiclePhysics.colliderLines,
    capsuleShadows: view.capsuleShadows,
    fixtureLightSlots: () =>
      view.lightPool.lights.slice(view.lightPool.itemSlots).map((light) => ({
        intensity: light.intensity,
        position: light.position.toArray(),
      })),
    itemLightSlots: () =>
      view.lightPool.lights.slice(0, view.lightPool.itemSlots).map((light) => ({
        carried: light.userData.carried === true,
        intensity: light.intensity,
        position: light.position.toArray(),
      })),
    spectatorCamera: {
      enabled: () => spectator.enabled,
      toggle: () => {
        cancelHeldInput();
        spectator.toggle(body, eye(), input.controls.yaw, input.controls.pitch);
      },
      teleport: () => spectator.teleport(body, session.playerEyeHeightMetres / s, session.physicalSolid),
    },
    thirdPerson,
    gunPose: { mode: () => debugGunPose.mode, toggle: (mode) => debugGunPose.toggle(mode) },
    mannequin: view.avatarMannequin,
    perceptionLabels: {
      enabled: () => perceptionLabelsEnabled,
      toggle: () => {
        perceptionLabelsEnabled = !perceptionLabelsEnabled;
      },
    },
    emitTestNoise: () =>
      !replayPlayer &&
      session.playPlayerSound(
        (engine.scenario ? registry.body.get(engine.scenario.body)! : claimed(registry.body, 'player')!).sounds.hurt
          .light,
        sim.time,
        { sourceLabel: 'debug test noise' },
      ),
    takeApartTarget: () => {
      const target = interactionTargetAt();
      if (target?.kind !== 'furniture') {
        return 'No piece under the crosshair';
      }
      const { entity } = target;
      const name = registry.furniture.get(entity.type)?.name ?? entity.type;
      return (
        router.dispatchScreenCommand({ kind: 'craft.take-apart-entity', entityUid: entity.uid }) ??
        `Taking apart ${name}`
      );
    },
    feet,
    showNotice,
    strikeTerrainCell: (cell, blow, origin) => !replayPlayer && session.strikeTerrainCell(cell, blow, origin),
    igniteTerrainCell: (cell, strength) => !replayPlayer && session.igniteTerrainCell(cell, strength),
    repairCell: (cell) => {
      if (replayPlayer) {
        return 'Input replay owns this run';
      }
      const blockId = engine.simulationWorld.getBlock(...cell);
      const block = blockId === NOT_LOADED ? undefined : registry.blocks[blockId];
      const recipe = [...session.character.knownRecipes]
        .map((id) => registry.recipes.get(id))
        .find((candidate) => candidate?.kind === 'repair' && candidate.repair?.block === block?.id);
      if (!(block && recipe)) {
        return `No known repair recipe for ${block?.name ?? 'that block'}`;
      }
      const preview = session.crafting.previewCellRepair(recipe.id, cell);
      if (!preview.identity) {
        return preview.refusal;
      }
      return router.dispatchScreenCommand({
        kind: 'craft.repair-cell',
        expected: preview.identity,
        recipeId: recipe.id,
        cell: [cell[0], cell[1], cell[2]],
        preference: {},
      });
    },
    takeApartCell: (cell) => {
      if (replayPlayer) {
        return 'Input replay owns this run';
      }
      const preview = session.crafting.previewTakeApartCell(cell);
      return preview.identity
        ? router.dispatchScreenCommand({ kind: 'craft.take-apart-cell', cell: [...cell], expected: preview.identity })
        : preview.refusal;
    },
    compress: () => router.compress(),
    skipGameHours: (hours) => skipGameHours(hours),
    setTimeOfDay: (hour, minute) => {
      const timeOfDay = hour * 3600 + minute * 60;
      session.jumpToCalendarGameSeconds(nextTimeOfDay(sim.calendar, timeOfDay));
      options.saveController?.rearmAutosaveAfterTimeSeek();
    },
    setAttribute: (id, value) => !replayPlayer && session.character.setAttribute(id, value),
    revealActors: (enabled) => {
      revealActors = enabled;
    },
    measureSnapshot,
    exportMetrics,
    inputReplay: inputReplayHooks,
    firearmsSkillZeroHandling: () => session.firearmsSkillZeroHandling,
    firearmsSkillZeroTarget: () => session.firearmsSkillZeroTarget,
    setFirearmsSkillZeroHandling: (value) => session.setFirearmsSkillZeroHandling(value),
  });
  observeDebugOverlayBottom(debugTools, quickbarBox);

  let started = options.restore !== undefined;
  askBeforePageLeave(() =>
    shouldConfirmPageLeave({
      gameRunning: started,
      gameDead: sim.dead !== undefined,
      mainMenuOpen,
      replaying: options.replay !== undefined,
      savingEnabled: options.saveController?.savesEnabled ?? true,
      saveAvailable: options.saveController?.canSaveCurrentGame ?? false,
      lastSaveCompletedAtRealTimestamp: options.saveController?.lastCompletedSaveRealTimestamp,
      nowRealTimestamp: realTimestamp(performance.now() / 1000),
      confirmationWindowRealSeconds: autosave.leaveConfirmationRealSeconds,
    }),
  );
  let mainMenuOpen = !options.replay;
  let resumeRequested = false;
  const titleMenuOptions = () =>
    started || !options.saveController ? {} : { titleNewWorldLabel: options.saveController.titleNewWorldLabel };
  const closeMenusFor = ({ paused, closeOtherMenus }: { paused: boolean; closeOtherMenus: boolean }): void => {
    if (paused || closeOtherMenus) {
      actionMenu.close();
    }
    if (closeOtherMenus) {
      reading.close();
      closeInventoryScreen();
      debugTools?.closeMenus();
    }
  };
  const currentMenuState = (pointerLockChanged = false) =>
    computeMenuState({
      started,
      mainMenuOpen,
      inventoryOpen: screen.isOpen,
      readingOpen: reading.isOpen,
      debugMenuOpen: debugTools?.menuOpen ?? false,
      spawnMenuOpen: debugTools?.spawnOpen ?? false,
      reviewMapOpen,
      pointerLocked: input.locked || Boolean(options.replay),
      dead: sim.dead !== undefined || session.won,
      pointerLockChanged,
      resumeRequested,
      ...titleMenuOptions(),
      goLabels: screenText.menu,
      titleActive: Boolean(options.saveController && !options.saveController.isEntered),
      loading: !worldLoading.ready,
    });
  const syncMenuState = (pointerLockChanged = false) => {
    const state = currentMenuState(pointerLockChanged);
    ({ started, mainMenuOpen } = state);
    if (pointerLockChanged || state.closeOtherMenus) {
      resumeRequested = false;
    }
    closeMenusFor(state);
    input.menuPointer = state.menuPointer;
    keyboardInput.sync();
    const overlayOpened = overlay.hidden && !state.overlayHidden;
    overlay.hidden = state.overlayHidden;
    $('go').hidden = state.showGo === false;
    if (options.saveController) {
      options.saveController.setGoLabel(state.goLabel);
    } else {
      $('go').textContent = state.goLabel;
    }
    if (overlayOpened) {
      // Only on opening, so a sync during play never takes focus.
      firstFocusable(overlay)?.focus({ preventScroll: true });
    }
    return state;
  };
  const loseAttention = () => {
    if (currentMenuState().pauseOnAttentionLoss) {
      closeMenusFor({ paused: true, closeOtherMenus: true });
      syncMenuState();
    }
  };
  let preparingDraw = false;
  const updateWorldLoading = (now: RealTimestamp) => {
    const wasReady = worldLoading.ready;
    const [viewX, viewZ] = viewCentre() ?? [body.pos[0], body.pos[2]];
    worldLoading.check([viewX, body.pos[1], viewZ], now, {
      lightingPosition: [camera.position.x / s, camera.position.y / s, camera.position.z / s],
      warmUp: () => view.startWarmUp(),
      drawProgress: () => view.loadingProgress(),
      prepareDraw: () => {
        preparingDraw = true;
        return view.prepareFirstFrame();
      },
    });
    drawWorldLoading();
    if (worldLoading.state === 'failed' || worldLoading.state === 'slow') {
      input.unlock();
    } else if (worldLoading.ready && !wasReady) {
      input.controls.cancel();
      keyboardInput.cancel();
      sim.paused = syncMenuState().paused || (debugTools?.frozen ?? false);
      replayPlayState.restore(options.replay?.startState);
      if (!inputRecording.frozen) {
        inputRecording.recorder = startInputRecorder();
      }
    }
  };
  const resume = () => {
    if (replayPlayer || sim.dead || session.won || playHalted.value) {
      return;
    }
    resumeRequested = true;
    if (input.locked) {
      syncMenuState();
      resumeRequested = false;
    } else {
      input.lock();
    }
  };
  overlay.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : undefined;
    if (target?.closest('a')) {
      return;
    }
    if (target?.closest('#go') || target?.closest('#save-replace-confirm') || (!input.locked && target === overlay)) {
      resume();
    }
  });
  const menuPointer = mountMenuPointer({ input, canvas: inputTarget, cursor: gameCursor });
  inputTarget.addEventListener('click', () => {
    if (!currentMenuState().overlayHidden) {
      resume();
      return;
    }
    if (input.locked || screen.isOpen || reading.isOpen || debugTools?.menuOpen || sim.dead) {
      return;
    }
    resume();
  });
  document.addEventListener('pointerlockchange', (event) => {
    const leftDebugPanelField =
      !(input.locked || document.hidden || isOwnInputUnlock(event)) &&
      document.hasFocus() &&
      keyboardInput.debugPanelPointerUnlocked();
    if (!input.locked) {
      menuPointer.releaseCaptures();
    }
    syncMenuState(!leftDebugPanelField);
  });
  document.addEventListener('pointerlockerror', () => {
    resumeRequested = false;
  });

  /**
   * Debug: fast-forwards the real clock by `hours` game hours through the same compressed
   * stepping as rest (needs, scheduler and actors all run). Another call
   * during a skip pushes the target out. It replaces a rest/sleep in progress.
   */
  const skipGameHours = (hours: number): void => {
    if (sim.actions.job?.jobType === 'forceDoor' || sim.actions.job?.jobType === 'wait') {
      sim.actions.stop();
    } else {
      rest.stop();
    }
    queue.cancel();
    stepper.skipGameHours(hours);
  };

  const openInventory = (tab?: NonNullable<ReturnType<typeof inventoryTabForAction>>) => {
    quickbarInput.cancel();
    if (tab) {
      screen.openOnTab(tab);
    } else {
      openInventoryScreen();
    }
    mainMenuOpen = false;
    syncMenuState();
  };
  const toggleInventory = () => {
    if (screen.isOpen) {
      quickbarInput.cancel();
      closeInventoryScreen();
      syncMenuState();
    } else {
      openInventory();
    }
  };

  const quickbarInput = new QuickbarInput({ tap: router.quickbarTap, hold: router.quickbarHold });
  const crouchProneInput = new CrouchProneInput({
    holdRealMs: () => playerSenseTuning.crouchProneHoldRealSeconds * 1000,
    action: router.requestStanceAction,
  });
  const throwStanceInput = new PressHoldInput<string>({
    holdRealMs: () => throwStanceDropHoldRealSeconds * 1000,
    tap: () => router.toggleThrowingStance(),
    hold: () => router.dropHeldItemForThrowingStance(),
  });
  const interactInput = new PressHoldInput<string>({
    holdRealMs: () => RELOAD_GESTURE_MS.hold,
    tap: () => completeWorldInteraction('pocket'),
    hold: () => completeWorldInteraction('wield'),
  });
  const dispatchHeldAction = (item: Item, actionId: string): void => {
    const reason = router.dispatchScreenCommand({ kind: 'hand.action', itemUid: item.uid, actionId });
    if (reason) {
      showRefusal(reason, sim.time);
    }
  };
  const heldActionPress = new HeldActionPress({
    menu: actionMenu,
    item: (hand) => inventory.hands[hand],
    actions: (item) => survival.availableItemActions(item),
    menuActions: (item) => heldMenuEntries(item),
    holdRealMs: RELOAD_GESTURE_MS.hold,
    tap: (_hand, trigger) => {
      if (trigger === 'dominant') {
        input.controls.pressDominantUse();
        input.controls.releaseDominantUse();
      } else if (trigger === 'off') {
        input.controls.useOff();
      } else {
        router.useForwardButton();
      }
    },
    act: dispatchHeldAction,
  });
  /** Hands a use press to the held item's action press, unless something else owns the hands or the input. */
  const pressHeldUse = (trigger: HeldActionTrigger, at: number): boolean => {
    const hand = trigger === 'dominant' ? dominantSide(inventory.character) : offSide(inventory.character);
    const taken = heldUsePressTaken(trigger, {
      replaying: Boolean(replayPlayer),
      throwingStance: router.throwingStance(),
      inputLocked: compression.locksInput,
      actionRefused: Boolean(sim.body.actionRefusal),
      building: Boolean(debugTools?.buildOn),
      enGarde: router.readiness.shouldPlayerBlock(),
      offHandUse: Boolean(offHandUse(registry, inventory)),
      casts: selectPrimaryAction(inventory, hand).kind === 'cast',
    });
    return taken && heldActionPress.press(hand, trigger, at);
  };
  const wornLightInput = new PressHoldInput<string>({
    holdRealMs: () => wornLightToggleHoldRealSeconds * 1000,
    tap: () => undefined,
    hold: () => router.toggleWornLights(),
  });
  const toggleHud = (): void => {
    hudOptions.shown = !hudOptions.shown;
    writeHudOptions(hudOptions);
    drawHudOptions();
  };
  backquoteGesture = new BackquoteOrbitGesture({
    holdRealMs: keyboardInput.registry.binding('hud.toggle')?.holdMs ?? 0,
    orbit: thirdPersonOrbit,
    canToggleHud: () => sim.body.actionRefusal === undefined,
    toggleHud,
    toggleDebugPanel: () => toggleBackquoteDebugPanel(debugTools, syncMenuState),
  });
  globalThis.addEventListener('blur', () => {
    quickbarInput.cancel();
    crouchProneInput.cancel();
    throwStanceInput.cancel();
    interactInput.cancel();
    heldActionPress.cancel();
    emotePress.cancel();
    wornLightInput.cancel();
    interactionPress = undefined;
    cancelBackquoteGesture(backquoteGesture);
  });

  const activePlayContext = (): InputContext => {
    if (compression.interruption !== undefined) {
      return 'interrupted';
    }
    const carContext = driver?.carContext;
    if (carContext) {
      return carContext;
    }
    if (debugTools?.buildOn) {
      return 'build';
    }
    return debugTools?.noclip || spectator.enabled ? 'noclip' : footContext();
  };
  const footContext = (): InputContext => {
    if (placementPicking.current) {
      return 'picking';
    }
    return entities.carrying() ? 'carrying' : 'play';
  };
  const inputContext = (): InputContext => currentMenuState().inputContext ?? activePlayContext();
  keyboardInput.context = () => ({ debug: config.debug, context: inputContext() });
  keyboardInput.cancelled = (preservePointer, reason) => {
    if (reason === 'window-blur' || reason === 'document-hidden') {
      loseAttention();
    }
    if (!shouldCancelForViewerFocus(reason ?? 'manual')) {
      return;
    }
    input.controls.cancel(preservePointer);
    screen.cancelInput();
    cancelBackquoteGesture(backquoteGesture);
    router.cancelItemThrow();
    router.cancelCast();
    throwStanceInput.cancel();
    crouchProneInput.cancel();
    quickbarInput.cancel();
    heldActionPress.cancel();
    emotePress.cancel();
    // A dropped press never sees its release, and a press left pending refuses the key's next press.
    if (!keyboardInput.held('world.interact')) {
      interactInput.cancel();
      interactionPress = undefined;
    }
  };
  const escapeClosesDebugMenu = (): boolean =>
    Boolean(debugTools?.menuOpen && (!input.locked || document.fullscreenElement));
  keyboardInput.escape = () => {
    if (actionMenu.opened) {
      heldActionPress.cancel();
      actionMenu.close();
    } else if (sim.dead) {
      if (reviewMapOpen) {
        toggleReviewMap(false);
      }
      router.modalCommand('ui.main-menu-toggle');
    } else if (reviewMapOpen) {
      toggleReviewMap(false);
    } else if (escapeClosesDebugMenu()) {
      debugTools?.closeMenus();
      syncMenuState();
    } else {
      reading.close();
      if (document.fullscreenElement) {
        input.unlock();
      }
    }
  };
  const handleDebugRelease = (action: string): boolean =>
    isDriverCommandFor(driver, action) && driver?.handleRelease(action) === true;
  const handleDebugCommand = (action: string, at: number): boolean => {
    if (driver?.handleAction(action)) {
      syncMenuState();
      return true;
    }
    return dispatchDebugCommand(action, at, {
      backquoteGesture,
      debugTools,
      facingYaw: input.controls.yaw,
      thirdPerson: isPlayerThirdPersonView(thirdPersonViewEnabled, cameraDetached()),
      toggleReviewMap,
      syncMenuState,
    });
  };
  const handleHintCommand = (action: string, phase: InputCommand['phase'], at: number): boolean =>
    routeBackquoteInput(backquoteGesture, action, {
      phase,
      at,
      thirdPerson: isPlayerThirdPersonView(thirdPersonViewEnabled, cameraDetached()),
      debugPanelAvailable: keyboardInput.held('debug.gate'),
      facingYaw: input.controls.yaw,
    });
  const cancelHeldInput = (): void => {
    screen.cancelInput();
    input.controls.reload.cancel();
    crouchProneInput.cancel();
    throwStanceInput.cancel();
    router.cancelItemThrow();
    router.cancelCast();
    quickbarInput.cancel();
    interactInput.cancel();
    heldActionPress.cancel();
    emotePress.cancel();
    wornLightInput.cancel();
    // A ring left open would still act when its key comes up.
    actionMenu.close();
    interactionPress = undefined;
    cancelBackquoteGesture(backquoteGesture);
  };
  keyboardInput.command = (command) => router.dispatchInputCommand(command);
  ({ dispatchReplayAction } = router);
  keyboardInput.install();
  keyboardInput.sync();
  const stepActionMenu = (direction: number): boolean => {
    const entries = openMenuEntries();
    return entries !== undefined && actionMenu.step(entries, Math.sign(direction));
  };
  keyboardInput.choiceStep = stepActionMenu;
  globalThis.addEventListener(
    'wheel',
    (e) => {
      if (input.locked && !currentMenuState().overlayHidden) {
        $('overlay').querySelector<HTMLElement>('.card')!.scrollTop += e.deltaY;
        e.preventDefault();
      } else if (input.locked && !input.menuPointer && !cameraDetached()) {
        if (stepActionMenu(e.deltaY) || opticZoom.wheel(zoomFirearm(), isAimedDownSights(), e.deltaY)) {
          e.preventDefault();
        } else {
          debugTools?.wheel(e.deltaY);
        }
      }
    },
    { passive: false },
  );

  const lookDir = (): Vec3 =>
    aimDirection(replaySample?.yaw ?? input.controls.yaw, replaySample?.pitch ?? input.controls.pitch, NEUTRAL_AIM);
  /** The way the listener faces: where a drawn detached view looks, else the way the player looks. */
  const listenerForward = (): Vec3 => {
    const detached = detachedViewOf();
    return detached ? aimDirection(detached.yaw, detached.pitch, NEUTRAL_AIM) : lookDir();
  };
  const clearHeldPoint = (point: Vec3): Vec3 => session.clearPlayerPoint(point, 'held');
  /** The ground the drawn avatar lies along, read as the session reads it so the view's eye is the simulation's. */
  const avatarLie = () => session.playerLie(spectator.avatarYaw(input.controls.yaw));
  /** The view's eye, kept from walls by the session's own clamp so its picks agree with the simulation's. */
  const eye = (): Vec3 =>
    session.clearPlayerPoint(
      playerEyePosition({
        feet: session.playerFigureFeet,
        blockSize: s,
        yaw: spectator.avatarYaw(input.controls.yaw),
        pitch: spectator.avatarPitch(input.controls.pitch),
        stance: session.stance,
        stancePose: session.stancePose,
        stanceValue: session.stanceValue,
        lean: session.lean,
        figure: claimed(registry.figures, 'player')!,
        models: registry.models,
        ads: adsViewPose(),
        lie: avatarLie(),
      }),
      'eye',
    );

  const heldBodyPose = () =>
    playerLookPose({
      figure: claimed(registry.figures, 'player')!,
      models: registry.models,
      pitch: spectator.avatarPitch(input.controls.pitch),
      stance: session.stance,
      stancePose: session.stancePose,
      stanceValue: session.stanceValue,
      lean: session.lean,
      ads: adsViewPose(),
      lying: { lie: avatarLie(), yaw: spectator.avatarYaw(input.controls.yaw) },
    });
  /** The body's seats and eyes a held firearm is placed from, so the shot leaves the drawn gun. */
  const heldBodyInput = (side: HandSide) => {
    const pose = heldBodyPose();
    return {
      stockSeat: pose.stockSeats[side],
      seatFrame: playerHeldSeatFrame(pose),
      leanRollRadians: session.lean.rollRadians,
      adsEyes: pose.eyes,
    };
  };

  /** What the player aims along from the seat they are in; undefined on foot and while not seeing from its eyes. */
  const seatAim = (): SeatAim | undefined => (debugTools?.detachedView ? debugTools.seatAim : driver?.seatAim);
  /**
   * The view's pick for the affordance, the interact press and the debug ray; hand use picks from the session's eye.
   * From a seat it is another seat or a doorway of the player's own, aimed at from the seated eye.
   */
  const interactionTargetAt = (): InteractionTarget | undefined => {
    if (!session.seat.occupied) {
      return router.interactionTargetAt(eye(), lookDir());
    }
    const fromSeat = seatAim();
    return fromSeat && session.seat.aimed(fromSeat);
  };
  const pressedFrom = (): PressPlace => pressPlace(session.seat.occupied, seatAim() !== undefined);
  const pressedNow = (): WorldPress => ({ target: interactionTargetAt(), place: pressedFrom() });
  /**
   * What the use key does from a seat, on what is aimed at and nothing else: at a doorway of the player's own a tap
   * works its door, if it has one, and a hold gets out through it; at another seat a hold moves there.
   */
  const seatedPayload = (
    target: InteractionTarget | undefined,
    mode: 'pocket' | 'wield',
  ): ReplayActionPayload | undefined => {
    const { occupied } = session.seat;
    if (occupied && target?.kind === 'vehicle' && mode === 'wield') {
      const { vehicleId, fittingId } = target;
      return { kind: 'vehicle.move', vehicleId, from: occupied.fittingId, to: fittingId };
    }
    if (target?.kind !== 'doorway') {
      return undefined;
    }
    const { vehicleId, seat, owner, opening } = target;
    if (mode === 'pocket' && !session.seat.doorway(target)?.closures.length) {
      return undefined;
    }
    return { kind: 'vehicle.doorway', vehicleId, seat, owner, opening, act: mode === 'wield' ? 'leave' : 'door' };
  };

  /** The open cell in front of the surface in the crosshair, or at the end of reach when none is near. */
  const aimedCell = (): [number, number, number] => {
    const origin = eye();
    const direction = lookDir();
    const reach = reachTuning(registry).useReachMetres / s;
    const hit = raycast(origin, direction, reach, session.rayCells);
    const cell = hit
      ? faceCell(hit)
      : origin.map((coordinate, axis) => Math.floor(coordinate + direction[axis]! * reach));
    return [cell[0]!, cell[1]!, cell[2]!];
  };

  const keyLockHint = (entity: BlockEntity): string | undefined => {
    if (!entities.defOf(entity).door) {
      return undefined;
    }
    const heldKeys = [
      inventory.hands[dominantSide(inventory.character)],
      inventory.hands[offSide(inventory.character)],
    ].filter((item): item is Item => item !== undefined && registry.items.get(item.type)?.key !== undefined);
    const heldKey =
      heldKeys.find((item) => registry.items.get(item.type)?.key?.lock === entity.lock?.id) ?? heldKeys[0];
    const keyLock = heldKey && registry.items.get(heldKey.type)?.key?.lock;
    if (keyLock === undefined) {
      return undefined;
    }
    const operation = entity.lock?.locked ? 'unlock' : 'lock';
    const plan = doorPlan(inventory, entity, operation, [keyLock]);
    const hint = operation === 'lock' ? lines.doors.lockHint : lines.doors.unlockHint;
    return plan.ok ? hint : fillText(lines.doors.refusedHint, { hint, reason: plan.reason });
  };

  const barHint = (entity: BlockEntity): string | undefined => {
    if (!heldDoorBar(inventory)) {
      return undefined;
    }
    const plan = doorPlan(inventory, entity, 'bar');
    return plan.ok
      ? screenText.interaction.bar
      : fillScreenText(screenText.interaction.blocked, { action: screenText.interaction.bar, reason: plan.reason });
  };

  const pryHint = (entity: BlockEntity): string | undefined => {
    if (!(entity.lock?.locked && Object.keys(entities.defOf(entity).door?.methods ?? {}).length > 0)) {
      return undefined;
    }
    const plan = pryPlan(inventory, entity, undefined, session.character);
    const { doors } = lines;
    if (plan.ok) {
      return fillText(doors.pryWith, { tool: inventory.name(plan.tool).toLowerCase() });
    }
    const tools = plan.toolNames.map((name) => name.toLowerCase()).join(doors.toolSeparator) || doors.anyTool;
    return fillText(doors.pryWithAny, { tools, reason: plan.reason });
  };

  const downedBodyHint = (id: EntityId): HintText | undefined => {
    const actor = session.actorStore.get(id);
    if (!actor) {
      return undefined;
    }
    const key = keyCap(inputBindings, 'world.interact');
    const { name } = actor.type;
    const tap = fillHint(lines.hints.activate, {
      key,
      name: actor.searched ? name : fillText(lines.play.search, { furniture: name }),
    });
    return html`${tap} · ${fillHint(screenText.interaction.hold, { key, action: screenText.interaction.actions })}`;
  };

  const conditionOf = (entity: BlockEntity) => conditionBand(registry, entities.conditionOf(entity));
  /** The piece's name with its condition, as every hint naming the looked-at piece shows it. */
  const pieceName = (entity: BlockEntity): HintText =>
    conditionedName(screenText.interaction, conditionOf(entity), nameOf(entity));
  /** A fitted vehicle part's name with its condition, as every hint naming the looked-at part shows it. */
  const partName = (vehicleId: number, fittingId: string): HintText | undefined => {
    // A fitted part is read from the build's record: projecting a moving car's parts for its name costs every frame.
    const item = inventory.vehicles.get(vehicleId)?.fittings.find(({ id }) => id === fittingId)?.item;
    if (!item) {
      return undefined;
    }
    // Two front seats share one item, so the seat that drives is named for what it does.
    const drives = session.seat.driverOf(vehicleId) === fittingId;
    return conditionedName(
      screenText.interaction,
      conditionBand(registry, item.condition),
      drives ? screenText.vehicle.driverSeat : inventory.name(item).toLowerCase(),
    );
  };

  /** What a tap and a hold on the aimed part or stowed kit do, and why its seat refuses; see `vehiclePartHintLine`. */
  const vehiclePartHint = (
    target: Extract<InteractionTarget, { kind: 'vehicle' }>,
  ): { readonly hint: HintText | undefined; readonly refusal?: string | undefined } | undefined => {
    const key = keyCap(inputBindings, 'world.interact');
    const { vehicleId, fittingId } = target;
    const vehicle = session.vehicles.get(vehicleId);
    const name = vehicle && vehicleName(registry, vehicle);
    const part = partName(vehicleId, fittingId);
    if (!(name && part)) {
      return undefined;
    }
    const offers = vehicleOffers(inventory, session.seat, target);
    const { admission, kit, verbs, open } = offers;
    const presses = vehiclePartHintLine({
      kit: kit !== undefined,
      verbs,
      open,
      held: vehicleMenuEntries(target, undefined, offers),
      // A filler cap's presses are the tank's, so no seat's refusal is said over it.
      admission: target.filler ? undefined : admission,
    });
    if (presses.line === 'stowed') {
      return {
        hint: kit && fillHint(screenText.vehicle.stowed, { key, item: inventory.name(kit.item), vehicle: name }),
        refusal: presses.refusal,
      };
    }
    const hint =
      'action' in presses
        ? fillHint(screenText.vehicle[presses.line], { key, action: presses.action, part, vehicle: name })
        : fillHint(screenText.vehicle[presses.line], { key, part, vehicle: name });
    return { hint, refusal: presses.refusal };
  };

  type FurniturePart = Extract<InteractionTarget, { kind: 'furniture' }>['part'];
  /** The window hint names what use and hold do to the aimed part, so aiming at the curtain cloth shows its toggle. */
  const windowUseText = (entity: BlockEntity, part: FurniturePart | undefined): HintText => {
    const operation = coreLabel(registry, windowOperation(entities, entity, false, part));
    const held = coreLabel(registry, windowOperation(entities, entity, true, part));
    const key = keyCap(inputBindings, 'world.interact');
    return html`${pieceName(entity)} · ${fillHint(screenText.interaction.action, { key, action: operation })} · ${fillHint(screenText.interaction.hold, { key, action: held })}`;
  };

  /** Describes the displayed action for the selected target, and for a window, its aimed part. */
  const useText = (entity: BlockEntity, part?: FurniturePart): HintText => {
    if (session.isObjective(entity)) {
      return fillHint(lines.hints.activate, { key: keyCap(inputBindings, 'world.interact'), name: pieceName(entity) });
    }
    if (entity.window) {
      return windowUseText(entity, part);
    }
    const door = entities.defOf(entity).door ? doorOptions(inventory, entity)[0] : undefined;
    const prying = pryHint(entity);
    const doorReason = !prying && door?.plan.ok === false ? door.plan.reason : undefined;
    return playInteractionText(
      {
        doorReason,
        lock: keyLockHint(entity) ?? (entities.defOf(entity).door ? barHint(entity) : undefined),
        prying,
        door: Boolean(entities.defOf(entity).door),
        open: entity.open,
        container: Boolean(entity.pockets),
        readable: Boolean(entities.defOf(entity).readable),
        climbable: Boolean(entities.defOf(entity).climbable),
        restAction: restKindForFurniture(entities.defOf(entity)),
        searched: entity.searched,
        name: nameOf(entity),
        condition: conditionOf(entity),
      },
      screenText.interaction,
      inputBindings,
    );
  };

  const furnitureChoicePayload = furnitureChoicePlanner({
    screen,
    cancelQuickbar: () => quickbarInput.cancel(),
    closeMainMenu: () => {
      mainMenuOpen = false;
      syncMenuState();
    },
    enterPlacementPicking: (recipeId, chosenUid) => enterPlacementPicking(recipeId, chosenUid),
  });
  const confirmFurnitureAction = (entity: BlockEntity): ReplayActionPayload | undefined => {
    const selected = actionMenu.confirm(furnitureMenuEntries(entity));
    return selected && furnitureChoicePayload(entity, selected);
  };
  /** A window's input carries the aimed curtain cloth, since aim decides whether it works the curtain or the window. */
  const windowPayload = (entity: BlockEntity, part: FurniturePart, mode: 'pocket' | 'wield'): ReplayActionPayload => ({
    kind: 'furniture.interact',
    entityUid: entity.uid,
    ...(mode === 'wield' ? { alternatives: true } : {}),
    ...(part === 'curtain' ? { part } : {}),
  });
  /** A hold on a plug opens its ring, and the release confirms it; a tap on a plug is the piece's tap. */
  const plugPayload = (entity: BlockEntity, socket: number): ReplayActionPayload | undefined => {
    if (!actionMenu.isOpen('plug', entity.uid)) {
      plugMenu = { entityUid: entity.uid, socket };
      actionMenu.open('plug', entity, plugMenuEntries(plugMenu));
      return undefined;
    }
    const open = plugMenu!;
    if (actionMenu.confirm(plugMenuEntries(open))?.id !== 'unplug') {
      return undefined;
    }
    const plug = entities.plugAt(entity, open.socket)!;
    const itemUid = plug.kind === 'lead' ? plug.itemUid : plug.cable.item.uid;
    return { kind: 'cable.unplug', entityUid: entity.uid, itemUid, socket: open.socket };
  };
  const heldPlug = (
    part: Extract<InteractionTarget, { kind: 'furniture' }>['part'],
    mode: 'pocket' | 'wield',
  ): number | undefined => (mode === 'wield' && part?.startsWith('plug:') ? socketOf(part) : undefined);
  const furniturePayload = (
    { entity, part }: Extract<InteractionTarget, { kind: 'furniture' }>,
    mode: 'pocket' | 'wield',
  ): ReplayActionPayload | undefined => {
    const socket = actionMenu.isOpen('plug', entity.uid) ? plugMenu!.socket : heldPlug(part, mode);
    if (socket !== undefined) {
      return plugPayload(entity, socket);
    }
    if (entity.window) {
      return windowPayload(entity, part, mode);
    }
    if (actionMenu.isOpen('furniture', entity.uid)) {
      return confirmFurnitureAction(entity);
    }
    if (mode === 'wield' && furnitureActions(entity).length > 0) {
      return { kind: 'furniture.interact', entityUid: entity.uid, alternatives: true };
    }
    const control = session.power?.controlAt(entity, part);
    if (control) {
      return { kind: 'power.set', entityUid: entity.uid, enabled: !control.enabled };
    }
    const press = session.power?.startAt(entity, part);
    return press
      ? { kind: `charger.${press}`, entityUid: entity.uid }
      : { kind: 'furniture.interact', entityUid: entity.uid };
  };

  /**
   * A tap searches a downed body, or opens what is in reach once it is searched; a hold opens its choices, which the
   * release confirms.
   */
  const downedBodyPayload = (id: EntityId, mode: 'pocket' | 'wield'): ReplayActionPayload | undefined => {
    if (actionMenu.isOpen('body', id)) {
      const way = actionMenu.confirm(downedBodyMenuEntries(id))?.id;
      return way && isDownedBodyWay(way) ? { kind: 'actor.downed', actorId: id, way } : undefined;
    }
    if (mode === 'pocket') {
      return { kind: 'actor.search', actorId: id };
    }
    const direct = actionMenu.open('body', { uid: id }, downedBodyMenuEntries(id));
    return direct && isDownedBodyWay(direct.id) ? { kind: 'actor.downed', actorId: id, way: direct.id } : undefined;
  };

  /** What a choice from a world item's held actions does. */
  const itemChoicePayload = (item: Item, chosen: RadialAction | undefined): ReplayActionPayload | undefined => {
    if (chosen?.id === 'wield') {
      return { kind: 'item.pickup', itemUid: item.uid, mode: 'wield', feet: feet() };
    }
    return chosen?.id === 'pull-pin' ? { kind: 'item.pin', itemUid: item.uid } : undefined;
  };

  /**
   * A tap pockets an item; a hold wields it, or offers its held actions when it has more, as a placed charge with its
   * pin in does, and the release confirms the choice.
   */
  const itemPayload = (item: Item, mode: 'pocket' | 'wield'): ReplayActionPayload | undefined => {
    if (actionMenu.isOpen('item', item.uid)) {
      return itemChoicePayload(item, actionMenu.confirm(itemMenuEntries(item)));
    }
    const held = mode === 'wield' ? itemMenuEntries(item) : [];
    if (held.length === 0) {
      return { kind: 'item.pickup', itemUid: item.uid, mode, feet: feet() };
    }
    return itemChoicePayload(item, actionMenu.open('item', item, held));
  };

  /**
   * A tap pockets an item or searches a downed body; a hold wields the item or opens the item's, the body's or the
   * movable piece's action list.
   */
  function interactionPayload(
    target: Exclude<InteractionTarget, { kind: 'vehicle' }>,
    mode: 'pocket' | 'wield',
  ): ReplayActionPayload | undefined {
    switch (target.kind) {
      case 'item':
        return itemPayload(target.item, mode);
      case 'cell': {
        if (mode !== 'wield') {
          return undefined;
        }
        const actions = cellActionsFor(inventory, engine.simulationWorld, target.cell, {
          knownRecipes: session.character.knownRecipes,
          clock: sim.clock,
        });
        const selected = actionMenu.open('cell', undefined, radialEntries(actions, actionMenuTuning.directions.cell));
        if (selected?.id === 'cut') {
          return { kind: 'cell.cut', cell: [...target.cell] };
        }
        if (
          selected?.id === 'repair' ||
          selected?.id === 'take_apart' ||
          selected?.id === 'fell' ||
          selected?.id === 'dig'
        ) {
          quickbarInput.cancel();
          screen.openCellWork(target.cell, selected.id);
          mainMenuOpen = false;
          syncMenuState();
        }
        return undefined;
      }
      case 'deadBody':
        return { kind: 'body.search', bodyId: target.id };
      case 'body':
        return downedBodyPayload(target.id, mode);
      // Only a seated look finds one; see `seatedPayload`.
      case 'doorway':
        return undefined;
      default:
        return furniturePayload(target, mode);
    }
  }

  /** Opens the Work on screen for a vehicle at one of its parts, unless the body can't act now. */
  function openVehicle(vehicleId: number, fittingId: string): void {
    if (sim.body.actionRefusal) {
      showRefusal(sim.body.actionRefusal, sim.time);
      return;
    }
    quickbarInput.cancel();
    screen.openVehicleWork(vehicleId, fittingId);
    mainMenuOpen = false;
    syncMenuState();
  }

  /** What taking a vehicle part's press or choice does: opens its screen, or answers the command to send. */
  const takeVehicleChoice = (
    target: Extract<InteractionTarget, { kind: 'vehicle' }>,
    draws: TankDrawMenu,
    chosen: string | undefined,
  ): ReplayActionPayload | undefined => {
    const { vehicleId, fittingId } = target;
    if (chosen === 'work') {
      openVehicle(vehicleId, fittingId);
    } else if (chosen === 'inventory') {
      openInventory('items');
    }
    return vehicleChoicePayload(chosen, {
      vehicleId,
      fittingId,
      kit: targetKit(inventory, target)?.item,
      seatId: session.seat.seatOf(vehicleId, fittingId),
      draws,
      feet,
    });
  };

  /**
   * A tap takes stowed kit into the hands, else opens or shuts a part that opens, as a building's door does; a hold
   * offers the held actions of `vehicleMenuEntries` through the action menu. Any other press opens the Work on screen
   * at the part.
   */
  function vehiclePartPayload(
    target: Extract<InteractionTarget, { kind: 'vehicle' }>,
    mode: 'pocket' | 'wield',
  ): ReplayActionPayload | undefined {
    const { vehicleId } = target;
    const draws = aimedTankDraws(target);
    const held = vehicleMenuEntries(target, draws);
    const source = target.filler ? 'filler' : 'vehicle';
    const { kit, verbs } = vehicleOffers(inventory, session.seat, target);
    const press = vehiclePress({
      menuOpen: vehicleRingOpen(),
      kit: kit !== undefined,
      mode,
      opens: verbs !== undefined,
      held: held.length > 0,
    });
    switch (press) {
      case 'confirm': {
        const { part, draws: shown } = vehicleMenu!;
        return takeVehicleChoice(part, shown, actionMenu.confirm(vehicleMenuEntries(part, shown))?.id);
      }
      case 'menu':
        vehicleMenu = { part: target, draws, aim: vehicleRingAim(inventory, target) };
        return takeVehicleChoice(target, draws, actionMenu.open(source, { uid: vehicleId }, held)?.id);
      // The other presses are choices of their own.
      default:
        return takeVehicleChoice(target, draws, press);
    }
  }

  /** What the use key does on foot, a carried piece set down before anything aimed at. */
  const footPayload = (
    target: InteractionTarget | undefined,
    mode: 'pocket' | 'wield',
  ): ReplayActionPayload | undefined => {
    if (entities.carrying()) {
      return { kind: 'furniture.place', pos: aimedCell() };
    }
    if (target?.kind === 'vehicle') {
      return vehiclePartPayload(target, mode);
    }
    return target && interactionPayload(target, mode);
  };

  /**
   * A release can come before the frame that closes a ring the look has left. It chooses nothing, and what is now
   * looked at, of whatever kind, was not asked for either.
   */
  const closesLeftVehicleRing = (target: InteractionTarget | undefined): boolean => {
    const left = vehicleRingOpen() && vehicleMenu!.aim !== vehicleRingAim(inventory, target);
    if (left) {
      actionMenu.close();
    }
    return left;
  };

  /**
   * While a piece is carried, either press sets it down wherever the crosshair points. While a spot is picked, a tap
   * confirms it and a hold leaves picking for the aimed piece's choice list, so a hold reaches every piece's actions.
   */
  function completeWorldInteraction(mode: 'pocket' | 'wield'): void {
    const press = interactionPress;
    interactionPress = undefined;
    if (input.controls.freeLooking || !(press && pressStands(press.place, pressedFrom()))) {
      return;
    }
    const { target } = press;
    if (closesLeftVehicleRing(target)) {
      return;
    }
    if (!session.seat.occupied && placementPicking.current && mode === 'pocket') {
      confirmPlacementPicking();
      return;
    }
    placementPicking.end();
    const payload = session.seat.occupied ? seatedPayload(target, mode) : footPayload(target, mode);
    if (!payload) {
      return;
    }
    const reason = router.dispatchScreenCommand(payload);
    if (reason) {
      showRefusal(reason, sim.time);
    }
  }

  inputTarget.addEventListener('contextmenu', (e) => e.preventDefault());
  const meleeWeapon = () => router.meleeSelection().weapon;
  // Buttons 3 and 4 are the browser's history Back/Forward; swallow every phase of them so a press never navigates away.
  // Listened on the document (capture) in case the pointer-lock target isn't the canvas; the mouse and pointer
  // events can both arrive for one press, so the forward press is deduped.
  const swallowSideButton = (e: MouseEvent) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
    }
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'auxclick']) {
    document.addEventListener(type, (e) => swallowSideButton(e as MouseEvent), true);
  }

  const forwardPress = new PressDedupe();
  const onForwardPress = (e: MouseEvent) => {
    if (!(isForwardButton(e) && forwardPress.accept(e.timeStamp))) {
      return;
    }
    if (!input.locked || input.menuPointer || cameraDetached() || debugTools?.buildOn || !compression.admitKey()) {
      return;
    }
    if (router.refusePrimaryUseWhileHandling()) {
      return;
    }
    if (!pressHeldUse('forward', e.timeStamp)) {
      router.useForwardButton();
    }
  };
  document.addEventListener('pointerdown', onForwardPress, true);
  document.addEventListener('mousedown', onForwardPress, true);
  listenForwardRelease((at) => heldActionPress.release('forward', at));
  inputTarget.addEventListener('mousedown', (e) => {
    if (!input.locked || input.menuPointer || cameraDetached() || !debugTools?.buildOn || !compression.admitKey()) {
      return;
    }
    debugTools.click(e.button, eye(), lookDir());
  });

  // ---- loop ----

  let last = realNow();
  let lastDebugUpdate = 0;
  let fps = 0;
  // Debug readout: frame intervals and CPU work alongside simulation, rendering and mesh timings.
  const frameInterval = new FrameTimes();
  const frameWork = new FrameTimes();
  let simulationMs = 0;
  let renderMs: number | null = engine.renderer ? 0 : null;
  let meshingQueueMs = 0;

  const displayCalendar = (): number => sim.calendar;
  const throwStanceCueVisible = (interactionVisible: boolean): boolean =>
    router.throwingStance() &&
    interactionVisible &&
    input.locked &&
    !screen.isOpen &&
    !reading.isOpen &&
    currentMenuState().overlayHidden;

  /** A preparing cast's gauge; none while it waits for handling to finish, since nothing prepares yet. */
  const castChargePresentation = (): HandlingPresentationSource['castCharge'] => {
    const charge = session.castCharge;
    const progress = charge.progress(sim.time);
    return progress === undefined
      ? undefined
      : { spell: registry.abilities.get(charge.abilityId!)!.name, progress, ready: charge.ready(sim.time) };
  };
  const statusView = (): PlayStatus => {
    const { pain } = sim.body;
    return {
      calendar: displayCalendar(),
      speed: compression.c,
      paused: sim.paused,
      needs: sim.needs,
      exertion: sim.body.exertion,
      pain,
      painTier: pain.tier === undefined ? undefined : sim.body.tuning.pain.tiers[pain.tier]?.id,
      health: sim.body.health,
      blood: sim.body.blood,
      bleeding: bleedingStatusRows((region) => sim.body.bleedingTier(region)),
      lightCharge: survival.lit ? (chargeShare(registry, survival.lit) ?? 0) : undefined,
      pools: heldPoolsStatus(session.character, registry, sim.body.tuning.resources.exertion),
    };
  };
  const needsText = (): string => playNeedsText(statusView(), screenText.stats);
  const hudText = (looking: string, visible: Readonly<HudOptionsState>) =>
    playHudText(
      {
        ...statusView(),
        carriedGrams: inventory.carriedWeight(),
        fps,
        seed: config.seed,
        radiusMetres: config.radiusM,
        walking: input.controls.walking,
        positionMetres: body.pos.map((v) => v * s),
        meshed: meshes.count,
        pending: streamer.pending,
        looking: [
          looking,
          ...(visible.interaction && session.throwCharge.startedAt !== undefined
            ? ['Mouse-1 held · right-click cancels']
            : []),
        ]
          .filter(Boolean)
          .join(' · '),
      },
      visible,
      screenText.stats,
      inputBindings,
    );
  /** Where the carried piece would stand if set down now, for the ghost and the prompt. */
  const carryPreview = () => {
    const entity = entities.carrying();
    return entity && { entity, spot: session.furniturePlacement(aimedCell()) };
  };
  const carryFloorPlacement = (): Readonly<Vec3> | undefined => {
    const carry = carryPreview();
    return carry && 'pos' in carry.spot ? carry.spot.pos : undefined;
  };
  // ---- placement picking ----

  /** Each facing's own front in world x and z: a north-facing piece's front is its local −z (`packages/engine/src/core/orientation.ts`, `Tip`). */
  const FacingFronts: Readonly<Record<Facing, readonly [number, number]>> = {
    n: [0, -1],
    e: [1, 0],
    s: [0, 1],
    w: [-1, 0],
  };

  /** The facing whose front points nearest back along the look, so a new piece's front faces its builder. */
  const builderFacing = (): Facing => {
    const [dx, , dz] = lookDir();
    return (Object.keys(FacingFronts) as Facing[]).reduce((best, facing) => {
      const [fx, fz] = FacingFronts[facing];
      const [bx, bz] = FacingFronts[best];
      return fx * -dx + fz * -dz > bx * -dx + bz * -dz ? facing : best;
    }, 'n');
  };

  const placementPicking = new PlacementPicking(builderFacing, (reason) => showRefusal(reason, sim.time));

  /** The face a turn step flips a boarding to. */
  const flipSide = (side: DoorSide): DoorSide => (side === 'front' ? 'back' : 'front');

  /** The aimed coverable opening and the face that faces the builder, flipped by an odd number of turn steps. */
  const boardingDestination = (recipe: RecipeDef, turns: number): WorldDestination => {
    const target = interactionTargetAt();
    const boarding = 'boarding' in recipe.result ? registry.boardings.get(recipe.result.boarding) : undefined;
    const opening =
      target?.kind === 'furniture' && boarding && boardingFits(entities.defOf(target.entity), boarding)
        ? target.entity
        : undefined;
    const near = (opening && entities.sideOf(opening, body.pos)) ?? 'front';
    return { kind: 'opening', uid: opening?.uid ?? 0, side: turns % 2 === 1 ? flipSide(near) : near };
  };

  /** The aimed cell, with the result's front facing its builder and its box centred on the aim. */
  const pieceDestination = (entityId: string): WorldDestination => {
    const aimed = aimedCell();
    const facing = placementPicking.facing();
    const def = registry.furniture.get(entityId)!;
    const size = rotatedSize(def.size, rotationOf({ facing }));
    return {
      kind: 'entity',
      pos: [aimed[0] - Math.floor(size[0] / 2), aimed[1], aimed[2] - Math.floor(size[2] / 2)],
      facing,
    };
  };

  /**
   * Where the picked recipe would build now: the aimed cell with its ghost's front facing the builder, or the aimed
   * opening a cover fits, with the face that faces the builder. An item result is no placement recipe, so its destination
   * is the one the engine refuses as absent.
   */
  const placementDestination = (recipe: RecipeDef, turns: number): WorldDestination => {
    const { result } = recipe;
    if ('boarding' in result) {
      return boardingDestination(recipe, turns);
    }
    if ('block' in result) {
      if (recipe.facingBlocks) {
        const facing = placementPicking.facing();
        return session.crafting.beamRun(recipe.id, aimedCell(), facing === 'e' || facing === 'w' ? 'x' : 'z');
      }
      return { kind: 'cell', pos: aimedCell() };
    }
    if (!('entity' in result)) {
      return { kind: 'opening', uid: 0, side: 'front' };
    }
    return pieceDestination(result.entity);
  };

  /** The live pick: its recipe, where it aims, and the engine's own refusal for that destination. */
  const placementPick = ():
    | { recipe: RecipeDef; destination: WorldDestination; refusal: Refusal | undefined }
    | undefined => {
    const picking = placementPicking.current;
    if (picking?.kind !== 'recipe') {
      return undefined;
    }
    const recipe = registry.recipes.get(picking.recipeId);
    if (!recipe?.placementReviewOrder) {
      placementPicking.end();
      return undefined;
    }
    const destination = placementDestination(recipe, picking.turns);
    placementPicking.canTurn = session.crafting.pickingCanTurn(destination);
    return {
      recipe,
      destination,
      refusal: session.crafting.previewPlacement(picking.recipeId, destination).refusal,
    };
  };

  /** The screen closes only after the engine admits the chosen action. */
  const enterPlacementPicking = (recipeId: string, chosenUid?: number): void => {
    if (registry.recipes.get(recipeId)?.placementReviewOrder === undefined) {
      return;
    }
    const admission = session.crafting.pickingAdmission(recipeId, chosenUid);
    if (
      placementPicking.enter({ kind: 'recipe', recipeId, ...(chosenUid === undefined ? {} : { chosenUid }) }, admission)
    ) {
      closeInventoryScreen();
    }
  };

  const heldPlacementPick = () => {
    const active = placementPicking.current;
    if (active?.kind !== 'item') {
      return;
    }
    const item = inventory.itemByUid(active.itemUid);
    if (!item) {
      return;
    }
    const anchor = pickFace({
      entities,
      origin: eye(),
      direction: lookDir(),
      maxDistance: reachTuning(registry).useReachMetres / s,
      blockSize: s,
      isSolid: session.terrainSurfaceRayCells,
      blockers: session.rayCells,
    });
    return { item, anchor, ...session.facePlacement.preview(item.uid, anchor) };
  };
  const enterHeldPlacementPicking = (itemUid: number): void => {
    if (placementPicking.enter({ kind: 'item', itemUid }, session.facePlacement.admission(itemUid))) {
      closeInventoryScreen();
    }
  };

  const revalidatePlacementPicking = (): boolean => {
    const active = placementPicking.current;
    return (
      active !== undefined &&
      placementPicking.admit(
        active.kind === 'recipe'
          ? session.crafting.pickingAdmission(active.recipeId, active.chosenUid)
          : session.facePlacement.admission(active.itemUid),
      )
    );
  };

  const confirmHeldPlacement = (held: NonNullable<ReturnType<typeof heldPlacementPick>>): void => {
    if (held.refusal) {
      showRefusal(held.refusal.reason, sim.time);
      return;
    }
    const reason = router.dispatchScreenCommand({ kind: 'item.place', itemUid: held.item.uid, anchor: held.anchor! });
    if (reason) {
      showRefusal(reason, sim.time);
      return;
    }
    placementPicking.end();
  };

  /** Pins the picked spot and opens its review; a refused spot stays picked, with its reason. */
  const confirmPlacementPicking = (): void => {
    if (!revalidatePlacementPicking()) {
      return;
    }
    const held = heldPlacementPick();
    if (held) {
      confirmHeldPlacement(held);
      return;
    }
    const pick = placementPick();
    if (!pick) {
      return;
    }
    if (pick.refusal !== undefined) {
      showRefusal(pick.refusal, sim.time);
      return;
    }
    placementPicking.end();
    const leaf = pick.destination.kind === 'opening' ? entities.byUid(pick.destination.uid) : undefined;
    craftPanel.pinPlacement(pick.recipe.id, pick.destination, leaf && entities.defOf(leaf).name);
    screen.openOnTab('crafting');
  };

  /** The ghost's result model stood at its destination, for a recipe whose result is a piece. */
  const ghostPiece = (entityId: string, destination: Extract<WorldDestination, { kind: 'entity' }>, valid: boolean) => {
    const def = registry.furniture.get(entityId)!;
    return placementPieceGhost(def, destination, valid);
  };

  const blockGhost = (destination: Extract<WorldDestination, { kind: 'cell' | 'run' }>) => {
    const size: Vec3 =
      destination.kind === 'run'
        ? [
            destination.axis === 'x' ? s * destination.length : s * 0.3,
            s * 0.3,
            destination.axis === 'z' ? s * destination.length : s * 0.3,
          ]
        : [s, s, s];
    const center: Vec3 = [
      (destination.pos[0] + (destination.kind === 'run' && destination.axis === 'x' ? destination.length / 2 : 0.5)) *
        s,
      (destination.pos[1] + 0.5) * s,
      (destination.pos[2] + (destination.kind === 'run' && destination.axis === 'z' ? destination.length / 2 : 0.5)) *
        s,
    ];
    return [{ center, size }];
  };

  /** The ghost's boxes in view metres: a block result's aimed cell, or a boarding's boards on their leaf. */
  const ghostBoxes = (recipe: RecipeDef, destination: WorldDestination): { center: Vec3; size: Vec3 }[] => {
    const { result } = recipe;
    if ('block' in result && (destination.kind === 'cell' || destination.kind === 'run')) {
      return blockGhost(destination);
    }
    if (destination.kind !== 'opening' || !('boarding' in result)) {
      return [];
    }
    const leaf = entities.byUid(destination.uid);
    const boarding = registry.boardings.get(result.boarding);
    if (!(leaf && boarding)) {
      return [];
    }
    const boarded = { ...leaf, boarding: { side: destination.side, type: boarding.id } };
    const definition = entities.defOf(boarded);
    if (definition.window) {
      return windowParts(boarded, definition, s, boarding)
        .filter(({ kind }) => kind === 'board' || kind === 'batten' || kind === 'curtain')
        .map(({ box }) => box);
    }
    return doorBoardingBoxes(boarded, panelFor(boarded, definition, s), boarding, s);
  };

  /** Stands the see-through result at the picked destination, tinted by the engine's answer for that spot. */
  const drawPlacementGhost = (pick: ReturnType<typeof placementPick>): void => {
    if (!pick) {
      view.placementGhost.update(undefined);
      return;
    }
    const valid = pick.refusal === undefined;
    const { result } = pick.recipe;
    const failed = new Set(pick.refusal?.cells.map((cell) => cell.join(',')));
    if (pick.destination.kind === 'run' || failed.size > 0) {
      const size: Vec3 = [s, s, s];
      if (pick.destination.kind === 'run') {
        size[1] = s * 0.3;
        size[pick.destination.axis === 'x' ? 2 : 0] = s * 0.3;
      }
      const boxes = [...placementCells(placementBounds(pick))].map((cell) => ({
        center: cell.map((value) => (value + 0.5) * s) as Vec3,
        size,
        valid: failed.size > 0 ? !failed.has(cell.join(',')) : valid,
      }));
      view.placementGhost.update({ boxes, valid });
      return;
    }
    const draw =
      'entity' in result && pick.destination.kind === 'entity'
        ? ghostPiece(result.entity, pick.destination, valid)
        : { boxes: ghostBoxes(pick.recipe, pick.destination), valid };
    view.placementGhost.update(draw);
  };
  /** The destination's footprint in blocks: the piece's turned size, the aimed cell, or the covered opening itself. */
  const placementBounds = (pick: NonNullable<ReturnType<typeof placementPick>>): { pos: Vec3; size: Vec3 } => {
    const { destination } = pick;
    if (destination.kind === 'opening') {
      const leaf = entities.byUid(destination.uid);
      return { pos: leaf?.pos ?? [0, 0, 0], size: leaf?.size ?? [0, 0, 0] };
    }
    if (destination.kind === 'run') {
      const size: Vec3 = [1, 1, 1];
      size[destination.axis === 'x' ? 0 : 2] = destination.length;
      return { pos: destination.pos, size };
    }
    if (destination.kind === 'cell') {
      return { pos: destination.pos, size: [1, 1, 1] };
    }
    const { result } = pick.recipe;
    if (!('entity' in result)) {
      return { pos: [0, 0, 0], size: [0, 0, 0] };
    }
    const def = registry.furniture.get(result.entity)!;
    return { pos: destination.pos, size: rotatedSize(def.size, rotationOf({ facing: destination.facing })) };
  };

  /** Outlines where the picked piece would stand, as the carry outline marks where a carried piece would. */
  const markPlacement = (pick: NonNullable<ReturnType<typeof placementPick>>, outline: boolean): void => {
    if (!outline) {
      view.furniture.markBounds(undefined, [0, 0, 0], [0, 0, 0]);
      return;
    }
    const { pos, size } = placementBounds(pick);
    view.furniture.markBounds(
      `place:${pick.recipe.id}`,
      [(pos[0] + size[0] / 2) * s, (pos[1] + size[1] / 2) * s, (pos[2] + size[2] / 2) * s],
      [size[0] * s, size[1] * s, size[2] * s],
    );
  };

  /** Revalidate the action independently of the aimed spot, which may still be changed after a refused preview. */
  const syncPlacementPicking = (
    visible: Readonly<HudOptionsState>,
    target: InteractionTarget | undefined,
    carry: ReturnType<typeof carryPreview>,
  ): ReturnType<typeof placementPick> | ReturnType<typeof heldPlacementPick> => {
    if (screen.isOpen || sim.dead || reading.isOpen) {
      placementPicking.end();
    }
    revalidatePlacementPicking();
    const pick = placementPick();
    if (pick) {
      markPlacement(pick, visible.interactionOutline);
    } else {
      markOutline(target, carry, visible.interactionOutline);
    }
    drawPlacementGhost(pick);
    const held = heldPlacementPick();
    if (held?.anchor) {
      const position = inventory.resolveFace(held.anchor);
      if (position) {
        const center = position.point.map((value) => value * s) as Vec3;
        view.placementGhost.update({
          boxes: [{ center, size: [s / 4, s / 4, s / 4] }],
          valid: held.refusal === undefined,
        });
      }
    }
    return held ?? pick;
  };

  /** Outlines the crosshair target, or, while carrying, where the piece would be set down. */
  const markOutline = (
    target: InteractionTarget | undefined,
    carry: ReturnType<typeof carryPreview>,
    outline: boolean,
  ): void => {
    if (!carry) {
      // Where a tap takes kit, the outline shows the kit, though the aim may be on its holder.
      const kit = target?.kind === 'vehicle' ? targetKit(inventory, target) : undefined;
      markInteractionTarget(
        target?.kind === 'vehicle' && kit ? { ...target, slot: kit.slot } : target,
        outline,
        markerServices,
      );
    } else if (outline && 'pos' in carry.spot) {
      const [x, y, z] = carry.spot.pos;
      const [w, h, d] = carry.entity.size;
      view.furniture.markBounds(
        `carry:${carry.entity.uid}`,
        [(x + w / 2) * s, (y + h / 2) * s, (z + d / 2) * s],
        [w * s, h * s, d * s],
      );
    } else {
      view.furniture.markBounds(undefined, [0, 0, 0], [0, 0, 0]);
    }
  };
  const openFurnitureMenuHint = (entity: BlockEntity, key: HintText): HintText => {
    const selected = actionMenu.choice(furnitureMenuEntries(entity));
    return selected ? html`${key}: ${selected.label} ${pieceName(entity)}` : useText(entity);
  };
  const furnitureInteractionHint = (entity: BlockEntity, part?: FurniturePart): HintText => {
    const key = keyCap(inputBindings, 'world.interact');
    if (actionMenu.isOpen('furniture', entity.uid)) {
      return openFurnitureMenuHint(entity, key);
    }
    if (entity.window) {
      return useText(entity, part);
    }
    if (furnitureActions(entity).length > 0) {
      return html`${useText(entity)} · ${fillHint(screenText.interaction.hold, { key, action: screenText.interaction.actions })}`;
    }
    return useText(entity);
  };
  const powerControlHint = ({
    entity,
    part,
  }: Extract<InteractionTarget, { kind: 'furniture' }>): HintText | undefined => {
    const control = session.power?.controlAt(entity, part);
    if (!control) {
      const press = session.power?.startAt(entity, part);
      return (
        press &&
        fillHint(screenText.charger[`${press}Hint`], {
          key: keyCap(inputBindings, 'world.interact'),
          name: pieceName(entity),
        })
      );
    }
    const use = html`${keyCap(inputBindings, 'world.interact')}: ${screenText.powerControl[control.enabled ? 'off' : 'on']} ${pieceName(entity)}`;
    if (control.refusal) {
      return fillHint(screenText.interaction.blocked, { action: use, reason: control.refusal });
    }
    // A switched-on consumer that draws nothing says why, so it cannot look switched off.
    return control.enabled && control.supply && control.supply !== 'powered'
      ? html`${use} · ${screenText.consumerSupply[control.supply]}`
      : use;
  };
  /** The solid block in the crosshair within use reach, by its condition and name. */
  const blockHint = (): HintText | undefined => {
    const hit = raycast(eye(), lookDir(), reachTuning(registry).useReachMetres / s, session.rayCells);
    const block = hit && cellCondition(engine.simulationWorld, registry, hit.block);
    return (
      block &&
      conditionedName(screenText.interaction, conditionBand(registry, block.condition), block.name.toLowerCase(), true)
    );
  };
  const placementHint = (
    pick: NonNullable<ReturnType<typeof placementPick> | ReturnType<typeof heldPlacementPick>>,
    key: HintText,
  ): HintText => {
    if (pick.refusal) {
      return pick.refusal.reason;
    }
    return 'item' in pick
      ? fillHint(lines.hints.setDown, { key, name: inventory.name(pick.item) })
      : fillHint(lines.hints.buildHere, { key, name: repairTargetName(registry, pick.recipe) });
  };
  const deadBodyHint = (id: number, key: ReturnType<typeof keyCap>): HintText | undefined => {
    const record = inventory.deadBodies.get(id);
    if (!record) {
      return undefined;
    }
    const name =
      'actor' in record.look
        ? registry.actors.get(record.look.actor)!.name
        : registry.furniture.get(record.look.type)!.name;
    return fillHint(lines.hints.activate, {
      key,
      name: record.searched ? name : fillText(lines.play.search, { furniture: name }),
    });
  };
  const groundItemHint = (item: Item, key: ReturnType<typeof keyCap>): HintText =>
    fillHint(itemMenuEntries(item).length > 0 ? lines.hints.groundItemActions : lines.hints.groundItem, {
      key,
      item: inventory.name(item),
    });
  /** What this frame's interaction hint says about a refusal, and whether the aim is on. */
  const hintReasons: string[] = [];
  let aimingOn = false;
  const sayReason = (reason: string): void => {
    hintReasons.push(reason);
  };
  const furnitureHint = (target: Extract<InteractionTarget, { kind: 'furniture' }>): HintText => {
    const sources = { inventory, text: screenText.interaction, keys: inputBindings, refused: sayReason };
    const piece = { name: () => pieceName(target.entity), switchHint: () => powerControlHint(target) };
    const held =
      pourHint({ ...sources, liquidOffer: router.offeredLiquid }, target, () => piece.switchHint() ?? piece.name()) ??
      cableHint({ ...sources, cables: session.cables }, target, piece);
    const hint = held ?? powerControlHint(target) ?? furnitureInteractionHint(target.entity, target.part);
    const fire = processHint(target.entity, inventory) ?? fireHint(target.entity, inventory);
    if (fire !== undefined) {
      return html`${hint} · ${fire}`;
    }
    // The energiser says it too: another one can keep the run live while this one is off.
    return entities.defOf(target.entity).fence
      ? html`${hint} · ${screenText.fence[session.fenceLive(target.entity) ? 'live' : 'dead']}`
      : hint;
  };
  const interactionHintFor = (
    target: InteractionTarget | undefined,
    carry: ReturnType<typeof carryPreview>,
    pick: ReturnType<typeof placementPick> | ReturnType<typeof heldPlacementPick>,
    aimedPart?: ReturnType<typeof vehiclePartHint>,
  ): HintText | undefined => {
    const key = keyCap(inputBindings, 'world.interact');
    if (pick) {
      return playPickingText(placementHint(pick, key), screenText.interaction, inputBindings, placementPicking.canTurn);
    }
    if (carry) {
      return playCarryText(
        'refusal' in carry.spot
          ? carry.spot.refusal
          : fillHint(lines.hints.setDown, { key, name: nameOf(carry.entity) }),
        screenText.interaction,
        inputBindings,
      );
    }
    // Furniture weighs its filler against its cables itself; every other aim may still meet liquid.
    if (target?.kind === 'furniture') {
      return furnitureHint(target);
    }
    const under = () => targetHint(target, key, aimedPart);
    const liquid = {
      inventory,
      text: screenText.interaction,
      keys: inputBindings,
      refused: sayReason,
      liquidOffer: router.offeredLiquid,
    };
    // An aim that is off asks nothing of the terrain.
    return (aimingOn && pourHint(liquid, target, under)) || under();
  };
  const targetHint = (
    target: Exclude<InteractionTarget, { kind: 'furniture' }> | undefined,
    key: ReturnType<typeof keyCap>,
    aimedPart: ReturnType<typeof vehiclePartHint> | undefined,
  ): HintText | undefined => {
    switch (target?.kind) {
      case 'item':
        return groundItemHint(target.item, key);
      case 'deadBody':
        return deadBodyHint(target.id, key);
      case 'body':
        return downedBodyHint(target.id);
      case 'vehicle':
        return aimedPart?.hint;
      case 'cell': {
        const [action] = cellActionsFor(inventory, engine.simulationWorld, target.cell, {
          knownRecipes: session.character.knownRecipes,
          clock: sim.clock,
        });
        return action
          ? html`${blockHint()} · ${fillHint(screenText.interaction.hold, { key, action: action.label })}`
          : blockHint();
      }
      default:
        return blockHint();
    }
  };
  /** What a tap and a hold on a doorway of the player's own seat do; see `doorwayHintLine`. */
  const doorwayHint = (target: Extract<InteractionTarget, { kind: 'doorway' }>): HintText | undefined => {
    const doorway = session.seat.doorway(target);
    if (!doorway) {
      return undefined;
    }
    const leaves = doorway.closures.flatMap((closure) => {
      const fitted = fittedOpening(inventory, target.vehicleId, closure);
      return fitted?.opening ? [{ closure, open: fitted.open, verbs: fitted.opening.verbs }] : [];
    });
    const presses = doorwayHintLine({ ...doorway, leaves });
    if (!presses) {
      return undefined;
    }
    if (presses.line === 'doorMoving') {
      return lines.vehicleParts.doorMoving;
    }
    const key = keyCap(inputBindings, 'world.interact');
    if (presses.line === 'doorwayBare') {
      return fillHint(screenText.vehicle.doorwayBare, { key });
    }
    const part = partName(target.vehicleId, presses.closure);
    return part && fillHint(screenText.vehicle[presses.line], { key, action: presses.action, part });
  };
  /** The prompt under the crosshair: from a seat what is aimed at, else what the wheel says of the starter. */
  const shownHint = (...aimed: Parameters<typeof interactionHintFor>): HintText | undefined => {
    if (!session.seat.occupied) {
      return interactionHintFor(...aimed);
    }
    const [target] = aimed;
    if (target?.kind === 'vehicle') {
      const part = partName(target.vehicleId, target.fittingId);
      return part && fillHint(screenText.vehicle.moveSeat, { key: keyCap(inputBindings, 'world.interact'), part });
    }
    if (target?.kind === 'doorway') {
      return doorwayHint(target);
    }
    const stands = driver?.prompt;
    if (stands !== 'engineOff') {
      return (
        stands && starterRefusalMessage(registry, inventory.vehicles.get(session.seat.occupied.vehicleId)!, stands)
      );
    }
    return fillHint(screenText.vehicle[stands], { starter: keyCap(inputBindings, 'drive.starter') });
  };
  /** The things aimed at that may hold a menu open; a carried piece leaves only a body's. */
  type TargetMenu = 'furniture' | 'plug' | 'body' | 'vehicle' | 'filler' | 'item';
  /** The player can walk under an open ring: once the look finds something else, the ring closes. */
  const vehicleRingAims = (
    target: Extract<InteractionTarget, { kind: 'vehicle' }>,
  ): Partial<Record<TargetMenu, number>> => {
    if (vehicleMenu && vehicleMenu.aim !== vehicleRingAim(inventory, target)) {
      return {};
    }
    return target.filler ? { filler: target.vehicleId } : { vehicle: target.vehicleId };
  };
  const menuAims = (
    target: InteractionTarget | undefined,
    carrying: boolean,
  ): Partial<Record<TargetMenu, number | undefined>> => {
    const downed = target?.kind === 'body' ? target.id : undefined;
    if (carrying) {
      return { body: downed };
    }
    switch (target?.kind) {
      case 'furniture':
        return { furniture: target.entity.window ? undefined : target.entity.uid, plug: target.entity.uid };
      case 'vehicle':
        return vehicleRingAims(target);
      case 'item':
        return { item: target.item.uid };
      default:
        return { body: downed };
    }
  };
  /**
   * A furniture, plug, body, vehicle or item menu lasts only as long as the press that opened it; picking owns the use
   * key, so it opens no ring.
   */
  const syncTargetMenus = (target: InteractionTarget | undefined, unpicked: boolean, carrying: boolean): void => {
    const pressed = unpicked && (replayPlayer !== undefined || keyboardInput.held('world.interact'));
    // From a seat the key's hold moves or gets out, so it opens no ring of the aimed part's actions.
    const aims = pressed && !session.seat.occupied ? menuAims(target, carrying) : {};
    for (const source of ['furniture', 'plug', 'body', 'vehicle', 'filler', 'item'] as const) {
      actionMenu.sync(source, aims[source], sim.paused);
    }
  };
  const promptText = (
    now: number,
    visible: Readonly<HudOptionsState>,
    seen: {
      target: InteractionTarget | undefined;
      carry: ReturnType<typeof carryPreview>;
      pick: ReturnType<typeof placementPick> | ReturnType<typeof heldPlacementPick>;
    },
  ) => {
    const { target, carry, pick } = seen;
    syncTargetMenus(target, pick === undefined, carry !== undefined);
    syncHeldActionMenu(sim.paused);
    // From a seat, and while carrying or picking, the prompt is not the aimed part's.
    const aimedPart =
      target?.kind === 'vehicle' && !(session.seat.occupied || carry || pick) ? vehiclePartHint(target) : undefined;
    hintReasons.length = 0;
    aimingOn = input.locked && visible.interaction;
    const interactionHint = shownHint(target, carry, pick, aimedPart);
    drawActionMenu(visible.interaction && input.locked && !debugTools?.buildOn);
    const climb = visible.interaction ? session.climbHint() : undefined;
    return playPromptText(
      {
        now,
        notice,
        noticeUntil,
        interactionHint,
        interactionReasons: hintReasons,
        refusalReason: aimedPart?.refusal,
        // A refusal names no key and stays plain text, so the prompt knows a denied hold's answer as the same line.
        itemActionHint: climb?.includes('{')
          ? fillHint(climb, { jump: keyCap(inputBindings, 'movement.jump') })
          : climb,
        interruption: compression.interruption,
        resting: rest.action !== undefined,
      },
      visible,
      screenText.prompt,
      inputBindings,
    );
  };

  let quickbarDrawn = '';
  const drawQuickbar = () => {
    const key = quickbarKey(quickbar, inventory, inputBindings);
    if (key !== quickbarDrawn) {
      quickbarDrawn = key;
      renderQuickbar(quickbarBox, quickbar, inventory, inputBindings);
    }
    quickbarBox.hidden = debugTools?.buildOn ?? false;
  };

  const advanceVisualFeedback = (dt: number): void => {
    input.controls.advanceFreeLook(dt);
    advanceAdsAim(dt);
    for (const event of damageEvents.read()) {
      if (event.kind === 'damage') {
        view.damage(event.amount);
      }
    }
  };

  /** A debug tool's camera or the driver's over the spectator's, as it takes the view wherever the spectator was. */
  const detachedViewOf = (): DetachedView | undefined => {
    const fromDebug = debugTools?.detachedView;
    const fromSeat = driver?.detachedView;
    if (fromDebug) {
      // A debug camera on a car keeps the ground meshed as the driver's view would.
      return fromSeat?.meshShape ? { ...fromDebug, meshShape: fromSeat.meshShape } : fromDebug;
    }
    if (fromSeat) {
      return fromSeat;
    }
    return spectator.body
      ? { position: [...spectator.body.pos], yaw: input.controls.yaw, pitch: input.controls.pitch }
      : undefined;
  };
  const detachedViewFrame = (): Pick<PlayCameraFrame, 'detachedView'> => {
    const detachedView = detachedViewOf();
    return detachedView ? { detachedView } : {};
  };
  const cameraFrame = (dt: number, held: ReturnType<typeof drawnFirearm>): PlayCameraFrame => {
    const orbitAngle = thirdPersonOrbit.angle(isPlayerThirdPersonView(thirdPersonViewEnabled, cameraDetached()));
    const look = heldLook(held);
    return {
      dt,
      body,
      paused: sim.paused,
      noclip: debugTools?.noclip ?? false,
      yaw: spectator.avatarYaw(input.controls.yaw),
      pitch: spectator.avatarPitch(input.controls.pitch),
      headYaw: spectator.enabled ? 0 : input.controls.freeLook.yaw + look.yaw,
      headPitch: spectator.enabled ? 0 : input.controls.viewPitch - input.controls.pitch + look.pitch,
      stridePhase: session.playerStridePhase,
      stance: session.stance,
      stancePose: session.stancePose,
      stanceValue: session.stanceValue,
      soleLiftMetres: session.playerSoleLiftMetres,
      lean: session.lean,
      lie: avatarLie(),
      seat: driver?.avatarSeat,
      ads: adsViewPose(),
      adsAim: adsAimShown,
      eye: eye(),
      clearHeldPoint,
      ...detachedViewFrame(),
      thirdPerson: isPlayerThirdPersonView(thirdPersonViewEnabled, cameraDetached()),
      ...thirdPersonOrbitFrame(orbitAngle),
      sightImpaired: sim.body.consequences.sightImpaired,
      drugVignette: sim.body.drugVignette,
      nightVision: wornNightVision(inventory),
      painTier: painTierDef(),
    };
  };

  let probeRateAt = 0;
  let probeRateCount = 0;
  let wayAroundProbesPerSecond = 0;
  const worldCounts = (): WorldCounts => ({
    position: body.pos,
    pending: streamer.pending,
    holes: streamer.unmeshedColumns(...(viewCentre() ?? [body.pos[0], body.pos[2]]), config.radiusChunks),
    entities: actorStore.size + [...entities.all].length + inventory.piles.size,
    actors: actorStore.size,
  });
  const updateDebugReadout = (now: number): void => {
    if (!debugTools || now - lastDebugUpdate < 250) {
      return;
    }
    lastDebugUpdate = now;
    const counts = worldCounts();
    const probes = actorSystem.wayAroundProbeCount();
    if (probeRateAt > 0) {
      wayAroundProbesPerSecond = (probes - probeRateCount) / ((now - probeRateAt) / 1000);
    }
    probeRateAt = now;
    probeRateCount = probes;
    debugTools.update(
      playReadout({
        measurements: {
          fps,
          drawSubmission: view.drawSubmission,
          frame: frameInterval.summary(),
          work: frameWork.summary(),
          seed: config.seed,
          radius: config.radiusM,
          chunks: meshes.count,
          pending: counts.pending,
          holes: counts.holes,
          actors: counts.actors,
          wayAroundProbesPerSecond,
          sounds: audio.heardSounds,
          simulationMs,
          renderMs,
          meshingQueueMs,
          entities: counts.entities,
          compression: compression.c,
          snapshotLastMs: snapshotHistory.lastMs ?? 0,
          snapshotP95Ms: snapshotHistory.p95Ms,
          snapshotCount: snapshotHistory.count,
        },
        walking: input.controls.walking,
        positionBlocks: body.pos,
        blockSize: s,
        calendar: displayCalendar(),
        chunks: engine.world.chunks.values(),
        drawn: [engine.meshes.batch],
        revealedPositions: revealActors
          ? [...actorStore.entries()].map(([, { body: actorBody }]) => actorBody.pos)
          : [],
        effects: session.character,
      }),
    );
  };

  const firearmReadiness = () => {
    const gun = session.raisableFirearm();
    // The simulation raises the gun for a press check without the ready input; see
    // `packages/engine/src/game/session.ts`, `raisedFirearm`.
    const raised =
      debugGunPose.readyHeld(input.controls.rightMouseActionHeld) || session.pressCheckedFirearm() !== undefined;
    if (!(gun && raised && hasGunPoseInput())) {
      return;
    }
    return {
      uid: gun.uid,
      progress: firearms.readyProgress(gun.uid),
      aimingDownSights: isAimedDownSights(),
      adsAim: adsAimShown,
    };
  };

  const remoteLamps = createRemoteLamps(inventory, session.cables.remoteInRange);
  const handlingPresentation = () => {
    const [job] = queue.jobs;
    return { job, progress: worldGrabProgress(inventory, job), reach: cableReach(job, entities, s) };
  };

  const throwingPresentation = () => {
    if (!router.throwingStance()) {
      return {};
    }
    const { startedAt } = session.throwCharge;
    return {
      throwing: {
        chargeProgress:
          startedAt === undefined
            ? 0
            : Math.max(0, Math.min(1, (sim.time - startedAt) / itemThrowTuning.chargeSimSeconds)),
      },
    };
  };

  const heldFrame = (dt: number, readiness: ReturnType<typeof firearmReadiness>): PlayHeldFrame => {
    const ready = shouldPlayerBlock();
    const action = playerCombat.activeMeleeAction;
    const elapsed = action
      ? Math.min(action.cooldown, action.elapsed + (sim.paused ? 0 : Math.max(0, sim.time - session.lastPlayerStep)))
      : 0;
    const pose = renderMeleePose(action, elapsed, ready, {
      leading: dominantSide(inventory.character),
      holds: claimed(registry.figures, 'player')!.holds,
    });
    const { job: handlingJob, progress: grabProgress, reach } = handlingPresentation();
    return {
      pose,
      light: spectator.enabled ? undefined : survival.lit,
      handling: {
        floorPlacement: carryFloorPlacement(),
        firearms: firearms.frames(),
        opticZoom: opticZoom.frame(zoomFirearm(), isAimedDownSights()),
        ...(readiness === undefined ? {} : { readiness }),
        aim: aim.frame,
        job: handlingJob,
        ...(grabProgress === undefined ? {} : { grab: { progress: grabProgress } }),
        ...throwingPresentation(),
        ...(session.ledge.climbing ? { climbing: session.ledge.progress } : {}),
        reach,
        remoteLamps: remoteLamps(dt),
        dt,
      },
    };
  };

  const heldLook = (held: ReturnType<typeof drawnFirearm>): { readonly yaw: number; readonly pitch: number } =>
    held ? handlingLook(held.model, held.side, held.frame) : { yaw: 0, pitch: 0 };

  const heldFirearmBore = (readiness = firearmReadiness(), held = drawnFirearm(session)) => {
    if (!held) {
      return;
    }
    const tuning = firearmsCombatTuning(registry);
    const { item, model, side, frame: heldFirearmFrame } = held;
    const firearmPose = readiness?.uid === item.uid ? readiness : undefined;
    const progress = firearmPose?.progress ?? 0;
    const viewpoint = { eye: eye(), yaw: input.controls.yaw, pitch: input.controls.pitch };
    const leadingSide = dominantSide(inventory.character);
    const twoHanded = Boolean(registry.items.get(item.type)?.twoHanded);
    const aimingDownSights = firearmPose?.aimingDownSights ?? false;
    const poseInput = {
      holds: claimed(registry.figures, 'player')!.holds,
      model,
      side,
      leadingSide,
      twoHanded,
      progress,
      aimingDownSights,
      ...heldBodyInput(side),
      aimFrame: aim.frame,
      lookPitchRadians: input.controls.pitch,
      loweredPitchRadians: tuning.loweredPitchRadians,
    };
    const basePose = heldFirearmTransform(poseInput);
    const handlingTurn = handlingRotation(model, side, heldFirearmFrame, {
      x: basePose.rootOffset[0],
      y: basePose.rootOffset[1],
    });
    // The simulation fires from the cleared muzzle, so the crosshair traces from it too.
    return clearedBore(
      firearmBoreRay({
        ...poseInput,
        ...viewpoint,
        blockSize: s,
        handlingTurn,
        handlingShift: handlingShift(model, side, heldFirearmFrame),
      }),
      clearHeldPoint,
    );
  };

  const targetAlongBore = (bore: ReturnType<typeof firearmBoreRay>) => {
    const rangeBlocks = firearmsCombatTuning(registry).shotTraceRangeBlocks;
    const surface = crosshairTarget(
      { world: engine.simulationWorld, registry, entities, isSolid: session.rayCells, blockSize: s },
      bore.origin,
      bore.direction,
      rangeBlocks,
    );
    return firearmBoreTarget({
      eye: bore.origin,
      direction: bore.direction,
      surface,
      actors: actorSystem,
      blockSize: s,
      weapon: unarmedMeleeWeapon(registry.meleeClasses),
      rangeBlocks,
    });
  };

  const crosshairScreenPosition = (bore: ReturnType<typeof firearmBoreRay> | undefined) => {
    if (!bore) {
      return;
    }
    return projectCrosshairScreenPosition(camera, inputTarget.getBoundingClientRect(), targetAlongBore(bore).point, s);
  };

  /** The scheduler's player tick (which carries noclip) is stopped by the debug freeze, so noclip flight is stepped here instead. */
  const stepFrozenNoclip = (dt: number, frozenAndPlaying: boolean): void => {
    if (
      !(
        frozenAndPlaying &&
        !replayPlayer &&
        debugTools?.noclip &&
        !spectator.enabled &&
        input.locked &&
        !input.menuPointer
      )
    ) {
      return;
    }
    session.flyNoclip({
      yaw: input.controls.yaw,
      pitch: input.controls.pitch,
      intent: input.controls.intent(),
      descend: keyboardInput.held('noclip.descend'),
      dt,
    });
  };

  /** A right click drops a held throw or cast, and does not also raise the ready stance. */
  const cancelHeldChargeOnRightClick = (): void => {
    if (sim.body.actionRefusal && session.throwCharge.active) {
      router.cancelItemThrow();
      return;
    }
    if (replayPlayer || !input.controls.consumeRightMousePressed()) {
      return;
    }
    if (session.throwCharge.active) {
      router.dispatchScreenCommand({ kind: 'item.throw.cancel' });
    } else if (session.castCharge.active) {
      router.cancelCast();
    } else {
      return;
    }
    input.controls.suppressRightMouseUntilRelease();
  };

  /** Advances the simulation one frame; returns whether the debug game freeze (M) is on. */
  const stepSimulation = (realDt: RealSeconds, menuPaused: boolean): boolean => {
    const worldReady = worldLoading.ready;
    if (worldReady) {
      cancelHeldChargeOnRightClick();
    }
    const { gameFrozen, events } = stepper.step(realDt, { menuPaused });
    for (const event of events) {
      showNotice(event.text);
    }
    if (!worldReady) {
      return false;
    }
    stepFrozenNoclip(realDt, gameFrozen && !menuPaused);
    if (spectator.body && input.locked && !input.menuPointer) {
      debugTools?.stepNoclip({
        body: spectator.body,
        scale,
        yaw: input.controls.yaw,
        pitch: input.controls.pitch,
        intent: input.controls.intent(),
        descend: keyboardInput.held('noclip.descend'),
        dt: realDt,
      });
    }
    return gameFrozen;
  };

  const updateDebugTargets = (bore: ReturnType<typeof firearmBoreRay> | undefined, nowMs: number) => {
    if (!debugTools) {
      return;
    }
    const gun = session.raisableFirearm();
    const firearmReady = gun !== undefined && isFirearmReady(gun.uid);
    const ray = debugTargetRay({
      bore,
      eye: eye(),
      lookDirection: lookDir(),
      rightMouseHeld: input.controls.rightMouseActionHeld,
      pointerLocked: input.locked,
      menuPointer: input.menuPointer,
      firearmReady,
    });
    const interactionDistanceBlocks = debugTools.interactionRayEnabled
      ? interactionTargetAt()?.distanceBlocks
      : undefined;
    debugTools.drawInteractionRay({
      origin: eye(),
      direction: lookDir(),
      reachMetres: reachTuning(registry).useReachMetres,
      frame: nowMs,
      ...(interactionDistanceBlocks === undefined ? {} : { interactionDistanceBlocks }),
    });
    const actorAim = debugTools.aimEnabled ? actorSystem.aimAt(ray.origin, ray.direction, meleeWeapon()) : undefined;
    debugTools.updateAim(actorAim);
    debugTools.updateLookedAt(ray.origin, ray.direction, input.locked);
  };

  const updateActionInputs = (now: number): void => {
    const actionRefusal = Boolean(sim.body.actionRefusal);
    const { freeLooking } = input.controls;
    if (freeLooking) {
      router.cancelItemThrow();
      throwStanceInput.cancel();
    }
    if (actionRefusal || freeLooking) {
      input.controls.reload.cancel();
      quickbarInput.cancel();
      interactInput.cancel();
      heldActionPress.cancel();
      interactionPress = undefined;
    } else {
      input.controls.reload.advance(now, router.reloadBinding());
    }
    const inputLocked = replaySample?.inputLocked ?? compression.locksInput;
    if (screen.isOpen || !currentMenuState().overlayHidden || inputLocked || sim.dead || actionRefusal || freeLooking) {
      quickbarInput.cancel();
      interactInput.cancel();
      wornLightInput.cancel();
      interactionPress = undefined;
      heldActionPress.cancel();
      emotePress.cancel();
    } else {
      quickbarInput.update(now);
      interactInput.update(now);
      heldActionPress.update(now);
      wornLightInput.update(now);
    }
    crouchProneInput.update(now, actionRefusal);
    throwStanceInput.update(now);
    updateBackquoteGesture(backquoteGesture, now);
  };

  const playerDrip = (region: BodyRegion) => sim.body.bleedingTier(region)?.drip;
  const goreFusedMass = (actor: Actor) =>
    actor.type.model === 'fused-mass' ? actorSystem.figureFor(actor.type, actor.figureSeed).fusedMass : undefined;
  // Blood holds still while the game is paused.
  const updateGore = (dt: RealSeconds): void => {
    view.gore.update(sim.paused ? 0 : dt, session.physicalSolid, {
      actors: actorStore,
      listener: body.pos,
      player: {
        pos: body.pos,
        soleLiftMetres: session.playerSoleLiftMetres,
        yaw: spectator.avatarYaw(input.controls.yaw),
        drip: playerDrip,
        thirdPerson: isPlayerFigureWhole(thirdPersonViewEnabled, cameraDetached()),
      },
      fusedMass: goreFusedMass,
    });
  };
  const waitViewAction = (): WaitViewAction | undefined => {
    const { job } = sim.actions;
    if (job?.jobType !== 'wait' || (job.stopped && compression.interruption === undefined)) {
      return undefined;
    }
    return { label: screenText.rest.waiting };
  };
  const renderRestAndWait = (messagesVisible: boolean): void => {
    const waitAction = waitViewAction();
    document.body.classList.toggle('resting', rest.action !== undefined);
    renderRest({
      root: restBox,
      action: rest.action ?? waitAction,
      canStop: rest.canStop || waitAction !== undefined,
      sim,
      messagesVisible,
      restLabels: claimed(registry.ui, 'interface')!.restLabels,
      text: screenText,
      keys: inputBindings,
    });
  };

  const showFocusNotice = focusNoticeOnce(lines, playerStart.unknownFocus);
  const observeScenarioFrame = (seconds: number): void => {
    const live = worldLoading.ready && started && !currentMenuState().paused && document.visibilityState === 'visible';
    showFocusNotice(live, showNotice);
    session.observeRunFrame(seconds, live);
  };

  /** Where the view is drawn from while it is detached from the avatar; meshing follows it. */
  const viewCentre = (): [number, number] | undefined => {
    const position = detachedViewOf()?.position;
    return position ? [position[0], position[2]] : undefined;
  };

  const prepareStreaming = (now: RealTimestamp): void => {
    keyboardInput.reconcileFocus();
    // A new character's spot streams in before the character stands there.
    // A dead character still riding keeps the world streamed around it, so its vehicle can finish.
    const [x, , z] = (session.seat.occupied ? undefined : reentry?.search.candidate) ?? body.pos;
    streamer.update(x, z, viewCentre(), detachedViewOf()?.meshShape);
    if (!worldLoading.ready && replayDriver && !replayDriver.initializeColumns()) {
      worldLoading.fail('Recorded terrain could not be initialized. Reload and choose another replay.');
    }
    if (worldLoading.ready) {
      updateActionInputs(now);
    }
  };

  const updateGuidance = () => {
    if (!guide) {
      return;
    }
    const { observe } = guide.definition;
    for (const item of Object.values(inventory.hands)) {
      if (item) {
        guide.weapons.wielded(item, registry);
      }
    }
    guide.observe({
      position: body.pos,
      yaw: input.controls.yaw,
      crouching: session.stance === 'crouching',
      doorOpen: [...entities.all].some((entity) => entity.type === observe.door && entity.open),
      searched: [...entities.all].some((entity) => entity.type === observe.searched && entity.searched),
      looted: inventory.looted.size > 0,
      wielded:
        observe.hands?.every((type) => Object.values(inventory.hands).some((item) => item?.type === type)) === true,
      lightOn: survival.lit?.type === observe.light && survival.lit?.on === true,
      litType: survival.lit?.on === true ? survival.lit.type : undefined,
      paused: currentMenuState().paused && started,
    });
    drawGuidance?.({
      inventory,
      inventoryOpen: screen.isOpen,
      lightOn: survival.lit?.type === observe.light && survival.lit?.on === true,
    });
  };

  const affordanceForFrame = (visible: Readonly<HudOptionsState>) =>
    interactionAffordance(
      interactionTargetAt,
      visible.interaction || visible.interactionOutline,
      input.locked,
      Boolean(debugTools?.buildOn),
    );
  /** What a seated look is on, where its car is drawn, which in motion is between the simulation's steps. */
  const seatedOutline = (on: Parameters<typeof session.seat.outline>[0]) => {
    const vehicle = inventory.vehicles.get(on.vehicleId);
    const box = vehicle && view.vehicles.drawnBounds(on.vehicleId, vehicle, session.seat.outline(on));
    return box && [box];
  };
  const markerServices = {
    cableParts: cablePartsOf(inventory, s),
    furniture: view.furniture,
    piles: view.piles,
    definition: (entity: BlockEntity) => entities.defOf(entity),
    body: (id: EntityId) => {
      const actor = actorStore.get(id);
      return actor && session.actors.searchBody(actor);
    },
    deadBody: (id: number) => {
      const record = inventory.deadBodies.get(id);
      return record && inventory.deadBodySearchBody(record, s);
    },
    // A seated player's targets are all of their own build, and outlined as the pick met them.
    vehiclePart: (vehicleId: number, fittingId: string, slot?: string) => {
      if (session.seat.occupied) {
        return seatedOutline({ vehicleId, fittingId });
      }
      const piece = projectedPiece(session.vehicleParts.partsOf(vehicleId), fittingId, slot);
      return piece && ('slot' in piece ? piece.aimBoxes : piece.boxes);
    },
    doorway: (at: Extract<InteractionTarget, { kind: 'doorway' }>) => seatedOutline(at),
    vehicleFiller: (vehicleId: number, fittingId: string, port: string) => {
      const vehicle = inventory.vehicles.get(vehicleId);
      const filler =
        vehicle &&
        vehicleFillers(registry, vehicle, session.vehicleParts.partsOf(vehicleId)).find(
          (cap) => cap.fittingId === fittingId && cap.port === port,
        );
      return filler && fillerBounds(filler);
    },
    blockSize: s,
  };

  const observePlaytestFrame = (elapsedReal: number, now: RealTimestamp): void => {
    playtestObserver?.afterFrame(
      { realSeconds: elapsedReal, screenOpen: screen.isOpen, visible: document.visibilityState === 'visible' },
      queue,
      session,
    );
    if (
      playtestObserver?.frame({
        realSeconds: elapsedReal,
        paused: sim.paused,
        visible: document.visibilityState === 'visible',
        compression: compression.c,
        interruption: compression.interruption,
        now,
      })
    ) {
      recording?.save();
    }
  };

  let firstPlayableFrame = true;
  let loadingSky: Parameters<typeof view.prepareLighting>[0];
  const drawingLoad = () => preparingDraw && !worldLoading.ready;
  const finishDraw = (sky: Parameters<typeof view.prepareLighting>[0], now: RealTimestamp): boolean => {
    loadingSky = sky;
    view.prepareLighting(sky, now);
    view.updateShadows(sky);
    finishLoadingFrame(worldLoading, () => updateWorldLoading(now), {
      worldFeedsSkylight: Boolean(renderer),
      skylight: () => engine.skylight?.update([camera.position.x / s, camera.position.y / s, camera.position.z / s]),
      world: () => {
        if (firstPlayableFrame) {
          performance.mark('deadvox load: first ready frame draw start');
        }
        renderMs = view.render();
        if (firstPlayableFrame) {
          firstPlayableFrame = false;
          performance.measure(
            'deadvox load: first ready frame draw',
            'deadvox load: first ready frame draw start',
            worldLoading.phases.mark('first ready frame draw end'),
          );
          if (config.debug && renderer) {
            // biome-ignore lint/suspicious/noConsole: debug load diagnostics are intentionally console-only.
            console.info(
              `deadvox load: programs ${JSON.stringify({ count: renderer.info.programs?.length ?? 0, byName: programsByName(renderer) })}`,
            );
          }
          options.onFirstPlayableFrame?.();
        }
      },
    });
    debugTools?.frameDrawn(now);
    if (worldLoading.state === 'failed') {
      return false;
    }
    if (sim.dead) {
      die(sim.dead);
    }
    return true;
  };

  const closeReadingInDarkness = () => {
    const tooDark = reading.isOpen ? session.readingLight(reading.lightAt) : undefined;
    if (tooDark) {
      reading.close();
      // A skip stopped by the same darkness already names the reason.
      if (compression.interruption === undefined) {
        showRefusal(tooDark, sim.time);
      }
    }
  };

  const worldLoops = (): WorldLoop[] => {
    const loopOf = ({ key, sound, pos }: Pick<PoweredSound, 'key' | 'sound' | 'pos'>): WorldLoop => ({
      key,
      event: sound,
      positionMetres: pos.map((v) => v * s) as Vec3,
    });
    return [
      ...(session.power?.sounds() ?? []).map(loopOf),
      ...session.turretWhines().map((whine) => ({ ...loopOf(whine), once: true })),
    ];
  };

  const updateBuriedPresentation = (): void => {
    const tuning = claimed(registry.supportTuning, 'support');
    document.body.classList.toggle('buried', body.buried !== undefined);
    document.body.style.setProperty('--buried-murk', String(body.buried ? tuning!.buriedMurk : 0));
    audio.setBuriedCutoff(body.buried ? tuning!.buriedAudioCutoffHz : undefined);
    if (tuning) {
      const vignette = tuning.buriedVignette;
      document.body.style.setProperty('--buried-vignette-strength', String(vignette.strength));
      document.body.style.setProperty('--buried-vignette-pulse-depth', String(vignette.pulseDepth));
      document.body.style.setProperty('--buried-vignette-period', `${vignette.pulsePeriodRealSeconds}s`);
      document.body.style.setProperty('--buried-vignette-color', vignette.color);
    }
  };
  const frameObserver = new FrameObserver({
    mood: engine.mood,
    shadows: engine.shadows,
    phases: framePhases,
    drawSubmission: () => view.drawSubmission,
    worldCounts,
    measures: () => ({ simulationRealMs: simulationMs, renderRealMs: renderMs, meshingQueueRealMs: meshingQueueMs }),
    simulationPaused: () => sim.paused,
    debug: () => debugTools,
  });
  const updateFrame = (now: RealTimestamp) => {
    const workStart = realNow();
    frameObserver.begin();
    const elapsedReal = Math.max(0, (now - last) / 1000);
    const dt = realDuration(Math.min(0.1, elapsedReal));
    frameInterval.record(now, now - last);
    last = now;
    observeScenarioFrame(elapsedReal);
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.05;

    const menuState = syncMenuState();
    const visible = hudVisibility(hudOptions, false, input.menuPointer);
    let mark = realNow();
    prepareStreaming(now);
    meshingQueueMs = realNow() - mark;
    playtestObserver?.beforeFrame(queue, inventory);
    mark = realNow();
    const gameFrozen = stepSimulation(dt, menuState.paused);
    updateBodyNotices();
    router.advancePendingItemThrow();
    router.syncThrowingStance();
    caseEffects.update(sim.time);
    updateGore(dt);
    impactEffects.update(dt, config.debug && debugLaserEnabled);
    advanceReentry();
    simulationMs = realNow() - mark;
    if (deathSnapshot === undefined) {
      options.saveController?.afterFrame();
    }
    updateGuidance();
    observePlaytestFrame(elapsedReal, now);
    debugTools?.advanceRagdollSweep(dt);
    debugTools?.afterSimulationStep();
    driver?.advance();
    // The tools and the driver may have taken the avatar's seat or let go of it, which changes the input context.
    keyboardInput.sync();
    const syncStart = framePhases.begin();
    const { sky } = view.syncWorld({
      calendar: sim.calendar,
      time: sim.time,
      playerEye: eye().map((coordinate) => coordinate * s) as Vec3,
      playerChest: [body.pos[0] * s, body.pos[1] * s + PLAYER_CHEST_METRES, body.pos[2] * s],
      lastActorStep: session.lastActorStep,
      acidGlobs: actorSystem.acidGlobs,
      acidPuddles: actorSystem.acidDisks,
      castProjectiles: actorSystem.castProjectiles,
      lastBackgroundStep: session.lastBackgroundStep,
      dt,
      entities,
      actors: actorStore,
      frozen: debugTools !== undefined && (actorSystem.isFrozen || gameFrozen),
      perceptionLabels: perceptionLabelsEnabled,
      seatedVehicleId: session.seat.occupied?.vehicleId,
    });
    framePhases.end('syncWorld', syncStart);
    const poseStart = framePhases.begin();
    const held = drawnFirearm(session);
    advanceVisualFeedback(dt);
    const readiness = firearmReadiness();
    view.poseFrame(cameraFrame(dt, held), $('damage'), heldFrame(dt, readiness));
    framePhases.end('pose', poseStart);
    const bore = heldFirearmBore(readiness, held);
    updateDebugTargets(bore, now);
    debugTools?.updateTransientDraw(now);
    updateDebugReadout(now);
    mark = realNow();

    const unconsciousPresentation = sim.body.unconscious && !sim.dead;
    document.body.classList.toggle('unconscious', unconsciousPresentation);
    audio.setOutputMuted(unconsciousPresentation);
    updateBuriedPresentation();
    audio.updateHeartbeat(sim.body.exertion.share * 100);
    audio.updateListener([camera.position.x, camera.position.y, camera.position.z], listenerForward());
    audio.updateLoops(worldLoops());
    audio.updateVehicleVoices(heardVehicleVoices());
    menuPointer.update();

    const affordance = affordanceForFrame(visible);
    const carry = carryPreview();
    const pick = syncPlacementPicking(visible, affordance.target, carry);
    const opticReticleVisible =
      !isPlayerFigureWhole(thirdPersonViewEnabled, cameraDetached()) && view.held.opticLensFrame?.reticle !== undefined;
    const pressChecking = session.pressCheckedFirearm() !== undefined;
    const crosshair = playCrosshairFrame(visible.crosshair, bore !== undefined, crosshairScreenPosition(bore), {
      opticReticle: opticReticleVisible,
      pressCheck: pressChecking,
    });
    debugTools?.setCrosshairVisible(visible.crosshair && !opticReticleVisible && !pressChecking);
    $('throw-stance').hidden = !throwStanceCueVisible(visible.interaction);
    renderPlayHud(
      { hud, prompt, crosshair: $('crosshair') },
      {
        hud: hudText(debugTools?.target(eye(), lookDir(), input.locked) ?? '', visible),
        crosshairVisible: crosshair.visible,
        crosshairScreenPosition: crosshair.screenPosition,
        prompt: promptText(now, visible, { target: affordance.target, carry, pick }),
      },
    );
    renderRestAndWait(visible.messages);
    const currentPresentation = handlingPresentationFor({
      job: sim.actions.job,
      queue,
      pour: queue.jobs[0] && session.pours.progress(queue.jobs[0]),
      inventory,
      simSeconds: sim.time,
      clock: sim.clock,
      compressionActive: compression.active,
      throwCharge:
        session.throwCharge.startedAt === undefined
          ? undefined
          : {
              elapsedSimSeconds: Math.max(0, sim.time - session.throwCharge.startedAt),
              chargeSimSeconds: throwChargeSimSeconds,
              minimumHoldSimSeconds: throwMinimumHoldSimSeconds,
            },
      castCharge: castChargePresentation(),
      keys: inputBindings,
    });
    screen.update();
    reading.revalidate((ownerUid) => Object.values(inventory.hands).some((item) => item?.uid === ownerUid));
    closeReadingInDarkness();
    syncReadingProgress(reading.bookUid, currentPresentation.longAction, reading.setProgress, isBookComplete);
    syncCraftPanel();
    drawQuickbar();
    quickbarBox.hidden = (debugTools?.buildOn ?? false) || !visible.quickbar;
    // A press check shows its own progress, and the label would cover the ejection port it shows.
    renderPlayHandling(
      handlingBox,
      currentPresentation,
      !screen.isOpen && visible.handling && !pressChecking,
      screenText.handling,
    );
    const continuing = finishDraw(sky, now);
    const workRealMs = realNow() - workStart;
    frameWork.record(now, workRealMs);
    frameObserver.end(now, workRealMs);
    return continuing;
  };
  const skyRoute = options.skyRoute?.({
    engine,
    keyboard: keyboardInput,
    session,
    debug: debugTools!,
    active: () =>
      started &&
      currentMenuState().overlayHidden &&
      input.locked &&
      !screen.isOpen &&
      !reading.isOpen &&
      !debugTools!.menuOpen &&
      !debugTools!.frozen &&
      !sim.dead,
  });
  const frame = guardDebugErrorFrame(
    observeRealFrame(
      (now) => {
        try {
          if (playHalted.value) {
            return false;
          }
          if (session.won) {
            win();
            return true;
          }
          // Keep the prepared scene stable while its buffers drain; streaming resumes with play.
          if (drawingLoad()) {
            last = now;
            return finishDraw(loadingSky, now);
          }
          return updateFrame(now);
        } catch (error) {
          if (worldLoading.ready) {
            throw error;
          }
          worldLoading.fail(error);
          drawWorldLoading();
          input.unlock();
          return false;
        }
      },
      () => skyRoute,
    ),
    config.debug && options.page.debugError,
    () => input.locked,
  );

  let winPresented = false;
  const win = (): void => {
    if (!winPresented) {
      winPresented = true;
      input.unlock();
      mainMenuOpen = false;
      debugTools?.closeMenus();
      reading.close();
      closeInventoryScreen();
      inventoryPanel.hidden = true;
      syncMenuState();
      prompt.hidden = true;
      actionMenu.close();
      drawActionMenu(false);
      if (!options.restore || options.restore.character.scenarioRun?.completedAtGameTimestamp === null) {
        options.saveController?.finishWin();
      }
    }
    showWin($('death'), {
      seed: sim.seed,
      run: session.scenarioRun!,
      checkpoint: options.saveController?.winCheckpointStatus ?? 'unavailable',
      checkpointMessages: screenText.winCheckpointMessages,
      text: screenText.win,
      newWorld: () => options.page.newWorld(config.seed + 1),
      exportRun: exportMetrics,
    });
  };

  /** The death the card shows, so a death is presented once while the world keeps running behind it. */
  let presentedDeath: (typeof sim)['dead'];
  /** The new character on its way in: its start's reentry baseline, spawn search and the hand chosen on the card. */
  let reentry:
    | {
        readonly baseline: ReentryDef;
        readonly search: OutwardSearch;
        readonly handedness: HandSide;
      }
    | undefined;
  const deathRoot = $('death');

  const beginReentry = (creation: CharacterCreation): void => {
    const { dead } = sim;
    // A replay plays recorded input only; admitting a live character would put play under a replay.
    if (!dead || reentry || replayPlayer) {
      return;
    }
    const { reentry: baseline } = requireStart(config.content, config.startId, config.debug);
    reentry = {
      baseline,
      search: new OutwardSearch({
        origin: engine.spawn.pos,
        heightAt: (x, z) => engine.groundAt(x, z),
        radiusMetres: baseline.blockedSpawnRadiusMetres,
        rng: sim.rng(`reentry-spawn:${dead.time}`),
        candidateAt: (metres) => standingPosition(metres, scale),
      }),
      handedness: creation.handedness(),
    };
    deathRoot.hidden = true;
    // The card's click is the gesture that may take the pointer, so the new character starts under control.
    input.lock();
  };

  /** Tries the new character's spot each frame; admits the character once a body fits there. */
  const advanceReentry = (): void => {
    // The search waits until the dead character's vehicle has come to rest and its seat has ended.
    if (!reentry || session.seat.occupied) {
      return;
    }
    const { baseline, search, handedness } = reentry;
    const spawn = search.advance((candidate) => {
      if (!engine.simulationWorld.ready(candidate[0], candidate[2])) {
        return 'unready';
      }
      return session.characterFitsAt(candidate) ? 'clear' : 'blocked';
    }, baseline.spawnAttemptsPerFrame);
    if (!spawn) {
      return;
    }
    reentry = undefined;
    session.replaceControlledCharacter({ handedness, spawn, start: baseline, debugStartKit: config.debug });
    bindControlledCharacter();
    cancelHeldInput();
    input.controls.cancel();
    keyboardInput.cancel();
    // Every pick keeps the spawn's facing, so the new character looks the way the start was authored.
    input.controls.yaw = engine.spawn.yaw;
    input.controls.pitch = 0;
    input.controls.walking = false;
    snapshotIds = { ...snapshotIds, characterId: crypto.randomUUID() };
    deathSnapshot = undefined;
    inputRecording.frozen = false;
    inputRecording.frozenEndCompression = undefined;
    inputRecording.previous = undefined;
    inputRecording.stoppedReason = undefined;
    inputRecording.recorder = startInputRecorder();
    options.saveController?.enterCharacter(snapshotIds.characterId);
    presentedDeath = undefined;
    sim.paused = syncMenuState().paused || (debugTools?.frozen ?? false);
  };

  /** Shows what happened to the controlled character; the world keeps running behind the card. */
  const die = (dead: NonNullable<(typeof sim)['dead']>) => {
    if (presentedDeath === dead) {
      return;
    }
    presentedDeath = dead;
    const { cause, time } = dead;
    const survived = elapsedGameSeconds(sim.clock, time) - elapsedGameSeconds(sim.clock, sim.enteredAt);
    if (deathSnapshot === undefined) {
      freezeInputRecording(inputRecording, sim.lastFrameCompression);
      deathSnapshot = session.snapshot(snapshotIds);
      options.saveController?.finishDeath();
      recording?.metrics.recordDeath(cause, survived);
      recording?.save();
    }
    input.unlock();
    mainMenuOpen = false;
    debugTools?.closeMenus();
    reading.close();
    closeInventoryScreen();
    inventoryPanel.hidden = true;
    syncMenuState();
    prompt.hidden = true;
    actionMenu.close();
    drawActionMenu(false);
    const summary = {
      cause,
      worldSeed: sim.seed,
      survived,
      looted: inventory.looted,
      searched: [...entities.all].filter((e) => e.searched).length,
    };
    if (guide) {
      showDeath(deathRoot, registry, summary, { act: restartPractice, label: guide.definition.chrome.restart });
      return;
    }
    // Each new character is asked for its hand the way a first character is.
    const creation = characterCreation($('new-character-options') as HTMLFieldSetElement);
    showDeath(deathRoot, registry, summary, { act: () => beginReentry(creation), creation: creation.element });
  };
  if (options.saveController) {
    snapshotIds = options.saveController.bindSession(captureSnapshot, () => sim.time, worldOptions, {
      checkpointSimSeconds: autosave.checkpointSimSeconds,
      recordSnapshotDuration: (durationMs) => snapshotHistory.add(durationMs),
    });
  }
  let frameIntercept: PlayFrameIntercept | undefined;
  startRealFrames((now) => (frameIntercept ? frameIntercept(now, frame) : frame(now)));
  return {
    enter: () => {
      audio.unlock();
      resume();
    },
    /** The play state a test page exposes to its browser stages; see `packages/deadvox/src/main.ts`, `publishPlayTest`. */
    playTest: () => ({
      engine,
      session,
      input,
      inputTarget,
      keyboardInput,
      view,
      audio,
      screen,
      screenHooks: hooks,
      reading,
      router,
      pendingPlayerTickActions,
      worldLoading,
      spectator,
      inputRecording,
      recording,
      stepper,
      debugGunPose,
      opticZoom,
      thirdPerson,
      hudOptions,
      itemThrowTuning,
      get debugTools() {
        return debugTools;
      },
      get notice() {
        return notice;
      },
      get mainMenuOpen() {
        return mainMenuOpen;
      },
      frame,
      eye,
      interactionTargetAt,
      useText,
      showNotice,
      showRefusal,
      resume,
      captureSnapshot,
      captureReplayStartState,
      measureSnapshot,
      framePacing: () => frameInterval.summary(),
      heldFirearmBore: () => heldFirearmBore(),
      /** Routes every later real frame through `intercept`, which decides whether and how play's frame runs. */
      interceptFrames: (intercept: PlayFrameIntercept) => {
        frameIntercept = intercept;
      },
    }),
  };
};
