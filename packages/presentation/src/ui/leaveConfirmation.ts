import { type RealSeconds, type RealTimestamp, realSeconds } from '@skelly/engine/sim';

export interface LeaveConfirmationState {
  readonly gameRunning: boolean;
  readonly gameDead: boolean;
  readonly mainMenuOpen: boolean;
  readonly replaying: boolean;
  readonly savingEnabled: boolean;
  readonly saveAvailable: boolean;
  readonly lastSaveCompletedAtRealTimestamp: RealTimestamp | undefined;
  readonly nowRealTimestamp: RealTimestamp;
  readonly confirmationWindowRealSeconds: RealSeconds;
}

export const shouldConfirmPageLeave = ({
  gameRunning,
  gameDead,
  mainMenuOpen,
  replaying,
  savingEnabled,
  saveAvailable,
  lastSaveCompletedAtRealTimestamp,
  nowRealTimestamp,
  confirmationWindowRealSeconds,
}: LeaveConfirmationState): boolean => {
  if (!gameRunning || gameDead || replaying || !savingEnabled) {
    return false;
  }
  if (!mainMenuOpen) {
    return true;
  }
  return (
    saveAvailable &&
    (lastSaveCompletedAtRealTimestamp === undefined ||
      realSeconds(nowRealTimestamp - lastSaveCompletedAtRealTimestamp) > confirmationWindowRealSeconds)
  );
};
