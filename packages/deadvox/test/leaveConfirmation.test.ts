import { realTimestamp } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const BUNDLED_CONTENT = startupContent();

import { shouldConfirmPageLeave } from '@skelly/presentation/internal/ui/leaveConfirmation.ts';

const confirmationWindow = BUNDLED_CONTENT.registry.saves.get('autosave')!.leaveConfirmationRealSeconds;

describe('page-leave confirmation', () => {
  it('confirms throughout live play, including immediately after a save', () => {
    const common = {
      gameRunning: true,
      gameDead: false,
      mainMenuOpen: false,
      replaying: false,
      savingEnabled: true,
      saveAvailable: true,
      lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow),
      nowRealTimestamp: realTimestamp(100),
      confirmationWindowRealSeconds: confirmationWindow,
    };

    expect(shouldConfirmPageLeave(common)).toBe(true);
    expect(shouldConfirmPageLeave({ ...common, lastSaveCompletedAtRealTimestamp: undefined })).toBe(true);
  });

  it('does not confirm before play starts or after the player dies', () => {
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

    expect(shouldConfirmPageLeave({ ...common, gameRunning: false })).toBe(false);
    expect(shouldConfirmPageLeave({ ...common, gameDead: true })).toBe(false);
  });

  it('keeps the recent-save rule while the main menu is open', () => {
    const common = {
      gameRunning: true,
      gameDead: false,
      mainMenuOpen: true,
      replaying: false,
      savingEnabled: true,
      saveAvailable: true,
      nowRealTimestamp: realTimestamp(100),
      confirmationWindowRealSeconds: confirmationWindow,
    };

    expect(
      shouldConfirmPageLeave({ ...common, lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow) }),
    ).toBe(false);
    expect(
      shouldConfirmPageLeave({
        ...common,
        lastSaveCompletedAtRealTimestamp: realTimestamp(100 - confirmationWindow - 0.001),
      }),
    ).toBe(true);
    expect(shouldConfirmPageLeave({ ...common, lastSaveCompletedAtRealTimestamp: undefined })).toBe(true);
    expect(
      shouldConfirmPageLeave({
        ...common,
        saveAvailable: false,
        lastSaveCompletedAtRealTimestamp: undefined,
      }),
    ).toBe(false);
  });

  it('does not confirm replay and distinguishes saving being off from unavailable', () => {
    const common = {
      gameRunning: true,
      gameDead: false,
      mainMenuOpen: false,
      saveAvailable: false,
      lastSaveCompletedAtRealTimestamp: undefined,
      nowRealTimestamp: realTimestamp(100),
      confirmationWindowRealSeconds: confirmationWindow,
    };

    expect(shouldConfirmPageLeave({ ...common, replaying: true, savingEnabled: true })).toBe(false);
    expect(shouldConfirmPageLeave({ ...common, replaying: false, savingEnabled: false })).toBe(false);
    expect(shouldConfirmPageLeave({ ...common, replaying: false, savingEnabled: true })).toBe(true);
  });
});
