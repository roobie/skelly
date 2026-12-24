/** A command router's ports for a test, each refusing to be reached unless the test supplies it. */

import { PlayerControls } from '@skelly/engine/input';
import type { CommandRouterPorts } from '@skelly/engine/internal/game/commandRouter.ts';
import { baseRegistry } from './baseRegistry.ts';

export const unused = (): never => {
  throw new Error('This path does not reach this port');
};
export const unusedGesture = { keyDown: unused, keyUp: unused };

/** Reading the base registry is slow, so the ports that bring none share one. */
let shared: CommandRouterPorts['registry'] | undefined;
const sharedRegistry = (): CommandRouterPorts['registry'] => {
  shared ??= baseRegistry();
  return shared;
};

export const routerPorts = (ports: Partial<CommandRouterPorts>): CommandRouterPorts => ({
  controls: new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false }),
  registry: ports.registry ?? sharedRegistry(),
  session: unused,
  inventory: unused,
  sim: unused,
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
  worldReady: unused,
  pointerLocked: unused,
  menuPointer: unused,
  beforeSleep: unused,
  replaying: () => false,
  replayPlayer: () => undefined,
  replaySample: () => undefined,
  setReplaySample: () => undefined,
  recorder: () => undefined,
  stopRecordingForColumnOverflow: unused,
  inputContext: unused,
  pendingPlayerTickActions: { enqueue: unused, applyAtNextTick: () => undefined },
  gunPose: { active: false, readyHeld: (live) => live, aimingDownSights: (live) => live },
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
  scale: { blockSize: 1, minCy: 0 },
  pick: { worldSeed: 0, isSolid: unused, isOpaque: unused },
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
  ...ports,
});
