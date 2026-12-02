type SaveMenuAction = 'title' | 'continue' | 'new-world' | 'error';

export interface SaveMenuInput {
  action: SaveMenuAction;
  hasCompatibleSave: boolean;
  hasSavedData: boolean;
  storageError?: boolean;
}

export interface SaveMenuState {
  showTitleControls: boolean;
  continueEnabled: boolean;
  confirmNewWorld: boolean;
  showError: boolean;
  continueRequested: boolean;
  newWorldRequested: boolean;
}

export const computeSaveMenuState = (input: SaveMenuInput): SaveMenuState => ({
  showTitleControls: input.action === 'title',
  continueEnabled: input.action === 'title' && input.hasCompatibleSave && !input.storageError,
  confirmNewWorld: input.action === 'title' && input.hasSavedData,
  showError: input.action === 'error' || Boolean(input.storageError),
  continueRequested: input.action === 'continue' && input.hasCompatibleSave && !input.storageError,
  newWorldRequested: input.action === 'new-world' && !input.storageError,
});

export interface MenuStateInput {
  started: boolean;
  mainMenuOpen: boolean;
  inventoryOpen: boolean;
  readingOpen?: boolean;
  debugMenuOpen: boolean;
  spawnMenuOpen?: boolean;
  reviewMapOpen?: boolean;
  pointerLocked: boolean;
  dead: boolean;
  /** True only while handling the browser's pointerlockchange event, not on animation frames. */
  pointerLockChanged?: boolean;
  /** Resume intent is applied only while the pointer is locked, whether newly acquired or already held. */
  resumeRequested?: boolean;
  titleNewWorldLabel?: string;
  /** What the play button says before a world starts and once it runs; from the core ui content. */
  goLabels: { readonly play: string; readonly continue: string };
  /** Keeps the title screen modal until the player explicitly enters a world. */
  titleActive?: boolean;
  loading?: boolean;
  saveMenu?: SaveMenuInput;
}

export interface MenuState {
  allowsDebugMenus: boolean;
  pauseOnAttentionLoss: boolean;
  inputContext: 'title' | 'menu' | 'review-map' | 'spawn' | 'debug-panel' | 'reading' | 'inventory' | undefined;
  started: boolean;
  mainMenuOpen: boolean;
  inventoryOpen: boolean;
  debugMenuOpen: boolean;
  closeOtherMenus: boolean;
  menuPointer: boolean;
  overlayHidden: boolean;
  paused: boolean;
  goLabel: string;
  showGo?: boolean;
  saveMenu?: SaveMenuState;
}

const saveState = (input: MenuStateInput): Pick<MenuState, 'saveMenu'> =>
  input.saveMenu ? { saveMenu: computeSaveMenuState(input.saveMenu) } : {};

const goVisibility = (dead: boolean): Pick<MenuState, 'showGo'> => (dead ? { showGo: false } : {});

const requestedMainMenuHasConflict = (input: MenuStateInput): boolean =>
  !input.dead && input.mainMenuOpen && Boolean(input.inventoryOpen || input.readingOpen || input.debugMenuOpen);

const titleMenuState = (input: MenuStateInput): MenuState => ({
  allowsDebugMenus: false,
  pauseOnAttentionLoss: false,
  inputContext: 'title',
  started: false,
  mainMenuOpen: true,
  inventoryOpen: false,
  debugMenuOpen: false,
  closeOtherMenus: false,
  menuPointer: true,
  overlayHidden: false,
  paused: true,
  goLabel: input.titleNewWorldLabel ?? input.goLabels.play,
  ...saveState(input),
});

const activeMenuState = (input: MenuStateInput): MenuState => {
  const started = input.started || input.pointerLocked;
  const pointerUnlocked = pointerUnlockNeedsPause(input, started);
  const resumed = Boolean(input.pointerLocked && input.resumeRequested && !input.dead);
  const { mainMenuOpen: requestedMainMenuOpen } = input;
  const closeOtherMenus = pointerUnlocked || resumed || requestedMainMenuHasConflict(input);
  let mainMenuOpen = requestedMainMenuOpen;
  if (pointerUnlocked) {
    mainMenuOpen = true;
  } else if (resumed) {
    mainMenuOpen = false;
  }
  const inventoryOpen = closeOtherMenus ? false : input.inventoryOpen;
  const debugMenuOpen = closeOtherMenus ? false : input.debugMenuOpen;
  const readingOpen = !closeOtherMenus && Boolean(input.readingOpen);
  const overlayHidden =
    Boolean(input.reviewMapOpen) ||
    (input.pointerLocked && !mainMenuOpen) ||
    inventoryOpen ||
    readingOpen ||
    debugMenuOpen ||
    (input.dead && !mainMenuOpen);
  const inputContext = menuInputContext(input, { overlayHidden, debugMenuOpen, readingOpen, inventoryOpen });
  return {
    allowsDebugMenus: overlayHidden,
    pauseOnAttentionLoss: attentionLossPauses(input, { inventoryOpen, readingOpen, debugMenuOpen }),
    inputContext,
    started,
    mainMenuOpen,
    inventoryOpen,
    debugMenuOpen,
    closeOtherMenus,
    menuPointer:
      Boolean(input.loading) ||
      !overlayHidden ||
      inventoryOpen ||
      readingOpen ||
      debugMenuOpen ||
      Boolean(input.reviewMapOpen),
    overlayHidden,
    paused: !overlayHidden,
    goLabel: started ? input.goLabels.continue : (input.titleNewWorldLabel ?? input.goLabels.play),
    ...goVisibility(input.dead),
    ...saveState(input),
  };
};

/** Derives menu, overlay, pointer-cursor and pause presentation without reading game state. */
export const computeMenuState = (input: MenuStateInput): MenuState =>
  input.titleActive && !input.started ? titleMenuState(input) : activeMenuState(input);

function attentionLossPauses(
  input: MenuStateInput,
  surfaces: { inventoryOpen: boolean; readingOpen: boolean; debugMenuOpen: boolean },
): boolean {
  return (
    !(input.pointerLocked || input.loading || input.titleActive || input.dead || input.reviewMapOpen) &&
    (surfaces.inventoryOpen || surfaces.readingOpen || surfaces.debugMenuOpen)
  );
}

function pointerUnlockNeedsPause(input: MenuStateInput, started: boolean) {
  return Boolean(input.pointerLockChanged && started && !input.pointerLocked && !input.dead && !input.reviewMapOpen);
}

function menuInputContext(
  input: MenuStateInput,
  state: { overlayHidden: boolean; debugMenuOpen: boolean; readingOpen: boolean; inventoryOpen: boolean },
): MenuState['inputContext'] {
  if (input.loading || input.titleActive) {
    return 'title';
  }
  if (!state.overlayHidden) {
    return 'menu';
  }
  if (input.reviewMapOpen) {
    return 'review-map';
  }
  if (state.debugMenuOpen) {
    return input.spawnMenuOpen ? 'spawn' : 'debug-panel';
  }
  if (input.dead) {
    return 'menu';
  }
  if (state.readingOpen) {
    return 'reading';
  }
  return state.inventoryOpen ? 'inventory' : undefined;
}
