import { realTimestamp } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const BUNDLED_CONTENT = startupContent();

import { shouldConfirmPageLeave } from '@skelly/presentation/internal/ui/leaveConfirmation.ts';

const confirmationWindow = BUNDLED_CONTENT.registry.saves.get('autosave')!.leaveConfirmationRealSeconds;
const common = {
  gameRunning: true,
  gameDead: false,
  mainMenuOpen: false,
  replaying: false,
  savingEnabled: true,
  saveAvailable: true,
  lastSaveCompletedAtRealTimestamp: undefined,
  nowRealTimestamp: realTimestamp(100),
  confirmationWindowRealSeconds: confirmationWindow,
};

describe('page-leave confirmation', () => {
  it('confirms throughout live play, including immediately after a save', () => {
    expect(
      shouldConfirmPageLeave({
        ...common,
        lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow),
      }),
    ).toBe(true);
    expect(shouldConfirmPageLeave(common)).toBe(true);
  });

  it('does not confirm before play starts or after the player dies', () => {
    expect(shouldConfirmPageLeave({ ...common, gameRunning: false })).toBe(false);
    expect(shouldConfirmPageLeave({ ...common, gameDead: true })).toBe(false);
  });

  it('keeps the recent-save rule while the main menu is open', () => {
    const mainMenu = { ...common, mainMenuOpen: true };

    expect(
      shouldConfirmPageLeave({
        ...mainMenu,
        lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow),
      }),
    ).toBe(false);
    expect(
      shouldConfirmPageLeave({
        ...mainMenu,
        lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow - 0.001),
      }),
    ).toBe(true);
    expect(shouldConfirmPageLeave(mainMenu)).toBe(true);
  });

  it('confirms live practice without a save, but not with the main menu open', () => {
    const practice = { ...common, saveAvailable: false };
    expect(shouldConfirmPageLeave(practice)).toBe(true);
    expect(shouldConfirmPageLeave({ ...practice, mainMenuOpen: true })).toBe(false);
  });

  it('does not confirm input replay', () => {
    expect(shouldConfirmPageLeave({ ...common, replaying: true })).toBe(false);
  });
});
