import { describe, expect, it } from 'vitest';
import { computeMenuState, computeSaveMenuState, type MenuStateInput } from '../src/ui/menuState.ts';

const base: MenuStateInput = {
  started: false,
  mainMenuOpen: true,
  inventoryOpen: false,
  debugMenuOpen: false,
  pointerLocked: false,
  dead: false,
  goLabels: { play: 'fixture play', continue: 'fixture continue' },
};

type TransitionInput = MenuStateInput & { pointerLockChanged?: boolean; resumeRequested?: boolean };

const cases: {
  name: string;
  input: TransitionInput;
  expected: Omit<
    ReturnType<typeof computeMenuState>,
    'goLabel' | 'inputContext' | 'allowsDebugMenus' | 'pauseOnAttentionLoss'
  >;
}[] = [
  {
    name: 'start: not started shows the overlay and pauses',
    input: base,
    expected: {
      started: false,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'locking the pointer after resume starts play',
    input: { ...base, mainMenuOpen: false, pointerLocked: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'Esc releases the pointer and restores the pause card',
    input: { ...base, started: true, mainMenuOpen: false, pointerLockChanged: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: true,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'F9 opens the main menu while locked',
    input: { ...base, started: true, pointerLocked: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'F9 opens the hand-back menu over death without showing resume',
    input: { ...base, started: true, dead: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
      showGo: false,
    },
  },
  {
    name: 'the pause card closes a conflicting reading surface before capturing menu input',
    input: { ...base, started: true, pointerLocked: true, readingOpen: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: true,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'inventory opens while pointer-locked',
    input: { ...base, started: true, mainMenuOpen: false, inventoryOpen: true, pointerLocked: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: true,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'inventory closes and locked play resumes',
    input: { ...base, started: true, mainMenuOpen: false, pointerLocked: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'debug menu forwards the drawn cursor without pausing play',
    input: { ...base, started: true, mainMenuOpen: false, debugMenuOpen: true, pointerLocked: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: true,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'review map keeps the debug-menu pause behavior after releasing pointer lock',
    input: {
      ...base,
      started: true,
      mainMenuOpen: false,
      reviewMapOpen: true,
      pointerLockChanged: true,
    },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'external pointer lock hides the visible pause state without a resume request',
    input: { ...base, started: true, mainMenuOpen: false, pointerLocked: true, pointerLockChanged: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'pending resume keeps the visible pause card interactive until lock arrives',
    input: { ...base, started: true, mainMenuOpen: false, resumeRequested: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'a late resume action after lock leaves the already-hidden pause state alone',
    input: { ...base, started: true, mainMenuOpen: false, pointerLocked: true, resumeRequested: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: true,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'a resume request closes the open menu when the pointer is already locked',
    input: { ...base, started: true, pointerLocked: true, resumeRequested: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: true,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'a dead resume request keeps the hand-back menu visible but hides resume',
    input: { ...base, started: true, pointerLocked: true, dead: true, resumeRequested: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
      showGo: false,
    },
  },
  {
    name: 'a resume request while locked and dead preserves menus and death overlay',
    input: {
      ...base,
      started: true,
      inventoryOpen: true,
      debugMenuOpen: true,
      pointerLocked: true,
      dead: true,
      resumeRequested: true,
    },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: true,
      debugMenuOpen: true,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: true,
      paused: false,
      showGo: false,
    },
  },
  {
    name: 'an external lock keeps the open main menu',
    input: { ...base, started: true, pointerLocked: true, pointerLockChanged: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
  {
    name: 'an external lock keeps the inventory menu',
    input: {
      ...base,
      started: true,
      mainMenuOpen: false,
      inventoryOpen: true,
      pointerLocked: true,
      pointerLockChanged: true,
    },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: true,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: true,
      overlayHidden: true,
      paused: false,
    },
  },
  {
    name: 'an external lock while dead preserves the death overlay state',
    input: { ...base, started: true, mainMenuOpen: false, pointerLocked: true, dead: true, pointerLockChanged: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
      showGo: false,
    },
  },
  {
    name: 'death hides the pause overlay',
    input: { ...base, started: true, mainMenuOpen: false, dead: true },
    expected: {
      started: true,
      mainMenuOpen: false,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: false,
      menuPointer: false,
      overlayHidden: true,
      paused: false,
      showGo: false,
    },
  },
  {
    name: 'inventory plus released pointer returns to pause menu and closes inventory',
    input: { ...base, started: true, mainMenuOpen: false, inventoryOpen: true, pointerLockChanged: true },
    expected: {
      started: true,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      closeOtherMenus: true,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
    },
  },
];

describe('title save menu transitions', () => {
  it.each([
    {
      action: 'title' as const,
      hasCompatibleSave: true,
      hasSavedData: true,
      expected: {
        showTitleControls: true,
        continueEnabled: true,
        confirmNewWorld: true,
        showError: false,
        continueRequested: false,
        newWorldRequested: false,
      },
    },
    {
      action: 'continue' as const,
      hasCompatibleSave: true,
      hasSavedData: true,
      expected: {
        showTitleControls: false,
        continueEnabled: false,
        confirmNewWorld: false,
        showError: false,
        continueRequested: true,
        newWorldRequested: false,
      },
    },
    {
      action: 'new-world' as const,
      hasCompatibleSave: false,
      hasSavedData: false,
      expected: {
        showTitleControls: false,
        continueEnabled: false,
        confirmNewWorld: false,
        showError: false,
        continueRequested: false,
        newWorldRequested: true,
      },
    },
    {
      action: 'error' as const,
      hasCompatibleSave: false,
      hasSavedData: true,
      expected: {
        showTitleControls: false,
        continueEnabled: false,
        confirmNewWorld: false,
        showError: true,
        continueRequested: false,
        newWorldRequested: false,
      },
    },
    {
      action: 'title' as const,
      hasCompatibleSave: false,
      hasSavedData: true,
      storageError: true,
      expected: {
        showTitleControls: true,
        continueEnabled: false,
        confirmNewWorld: true,
        showError: true,
        continueRequested: false,
        newWorldRequested: false,
      },
    },
  ])('resolves $action with saved-data and error guards', ({ expected, ...input }) => {
    expect(computeSaveMenuState(input)).toEqual(expected);
  });
});

describe('save controls flow through the shared menu state', () => {
  it('keeps a compatible current-version save continuable while requiring replacement confirmation', () => {
    const state = computeMenuState({
      ...base,
      saveMenu: { action: 'title', hasCompatibleSave: true, hasSavedData: true },
    });
    expect(state.saveMenu).toEqual({
      showTitleControls: true,
      continueEnabled: true,
      confirmNewWorld: true,
      showError: false,
      continueRequested: false,
      newWorldRequested: false,
    });
  });

  it('routes storage errors through the shared state without enabling Continue', () => {
    const state = computeMenuState({
      ...base,
      saveMenu: { action: 'title', hasCompatibleSave: true, hasSavedData: true, storageError: true },
    });
    expect(state.saveMenu?.continueEnabled).toBe(false);
    expect(state.saveMenu?.showError).toBe(true);
  });
});

describe('menu and pause state transitions', () => {
  it('derives the same input and menu admission for every visible card regardless of remembered intent', () => {
    const flags = [
      'started',
      'mainMenuOpen',
      'inventoryOpen',
      'readingOpen',
      'debugMenuOpen',
      'spawnMenuOpen',
      'reviewMapOpen',
      'pointerLocked',
      'dead',
      'pointerLockChanged',
      'resumeRequested',
      'titleActive',
      'loading',
    ] as const;
    const visibleIntents = new Set<string>();
    for (let bits = 0; bits < 2 ** flags.length; bits += 1) {
      const input = { ...base };
      for (const [index, flag] of flags.entries()) {
        input[flag] = Boolean(bits & (1 << index));
      }
      const state = computeMenuState(input);
      if (!state.overlayHidden) {
        expect(state.inputContext, JSON.stringify(input)).toBe(input.loading || input.titleActive ? 'title' : 'menu');
        expect(state.menuPointer).toBe(true);
        expect(state.allowsDebugMenus, JSON.stringify(input)).toBe(false);
        expect(state.pauseOnAttentionLoss).toBe(false);
        visibleIntents.add(`${state.inputContext}:${input.mainMenuOpen}:${state.allowsDebugMenus}`);
      }
    }
    expect(visibleIntents).toContain('menu:false:false');
    expect(visibleIntents).toContain('menu:true:false');
  });

  it.each([
    { owner: { debugMenuOpen: true }, context: 'debug-panel', attention: true },
    { owner: { debugMenuOpen: true, pointerLocked: true }, context: 'debug-panel', attention: false },
    { owner: { debugMenuOpen: true, spawnMenuOpen: true }, context: 'spawn', attention: true },
    { owner: { pointerLocked: true }, context: undefined, attention: false },
    { owner: { inventoryOpen: true }, context: 'inventory', attention: true },
    { owner: { inventoryOpen: true, pointerLocked: true }, context: 'inventory', attention: false },
    { owner: { readingOpen: true }, context: 'reading', attention: true },
    { owner: { readingOpen: true, pointerLocked: true }, context: 'reading', attention: false },
    { owner: { reviewMapOpen: true }, context: 'review-map', attention: false },
    { owner: { dead: true }, context: 'menu', attention: false },
  ])('keeps the active or terminal input owner when the pause card is hidden: %j', ({ owner, context, attention }) => {
    expect(
      computeMenuState({
        ...base,
        started: true,
        mainMenuOpen: false,
        debugMenuOpen: false,
        ...owner,
      }),
    ).toMatchObject({
      mainMenuOpen: false,
      overlayHidden: true,
      paused: false,
      inputContext: context,
      pauseOnAttentionLoss: attention,
      allowsDebugMenus: true,
    });
  });

  it('keeps an unlocked editing panel active until the unlock is applied as a pause intent', () => {
    const editing = { ...base, started: true, mainMenuOpen: false, debugMenuOpen: true, pointerLocked: false };
    expect(computeMenuState(editing)).toMatchObject({
      mainMenuOpen: false,
      debugMenuOpen: true,
      overlayHidden: true,
      paused: false,
      menuPointer: true,
    });
    expect(computeMenuState({ ...editing, pointerLockChanged: true })).toMatchObject({
      mainMenuOpen: true,
      debugMenuOpen: false,
      closeOtherMenus: true,
      overlayHidden: false,
      paused: true,
      menuPointer: true,
    });
  });

  it('keeps an unentered title screen visible and paused despite inventory or debug requests', () => {
    const state = computeMenuState({
      ...base,
      inventoryOpen: true,
      debugMenuOpen: true,
      titleActive: true,
      titleNewWorldLabel: 'New world',
    });
    expect(state).toMatchObject({
      started: false,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      menuPointer: true,
      overlayHidden: false,
      paused: true,
      goLabel: 'New world',
    });
  });

  it('external lock dismisses the pause state; a late resume request does not reopen it', () => {
    const visible = computeMenuState({ ...base, started: true, mainMenuOpen: false });
    expect(visible.overlayHidden).toBe(false);
    const locked = computeMenuState({
      ...base,
      started: true,
      mainMenuOpen: false,
      pointerLocked: true,
      pointerLockChanged: true,
    });
    const lateResume = computeMenuState({
      ...base,
      started: locked.started,
      mainMenuOpen: locked.mainMenuOpen,
      pointerLocked: true,
      resumeRequested: true,
    });
    expect(lateResume).toMatchObject({ mainMenuOpen: false, overlayHidden: true, paused: false, menuPointer: false });
  });

  it.each(cases)('$name', ({ input, expected }) => {
    const {
      inputContext: _owner,
      allowsDebugMenus: _admission,
      pauseOnAttentionLoss: _attention,
      ...presentation
    } = computeMenuState(input);
    expect(presentation).toEqual({ ...expected, goLabel: expect.any(String) });
  });
});
