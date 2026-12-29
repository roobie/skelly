// biome-ignore-all lint/style/useNamingConvention: DOM code names retain their exact platform spelling.

/** Why the controls page was refused, worded from content and naming actions as its rows do. */

import type { ScreenText } from '@skelly/engine/content';
import type { Refusal } from '@skelly/engine/input';
import { fillText } from '@skelly/engine/text';
import type { ControlRow } from '../presentation/controls.ts';

const FIXED_USE = { Mouse0: 'fixedMouse0', Mouse2: 'fixedMouse2', Mouse4: 'fixedMouse4' } as const;
const MODIFIERS = { ctrl: 'Ctrl', meta: 'Cmd/Meta', alt: 'Alt', shift: 'Shift' } as const;

export const refusalSentence = (
  refusal: Refusal,
  text: ScreenText['controlsPage'],
  rows: readonly ControlRow[],
): string => {
  const named = (id: string) => rows.find((row) => row.id === id)?.name ?? id;
  switch (refusal.why) {
    case 'conflict':
      return fillText(text.refusedConflict, { action: named(refusal.action), other: named(refusal.other) });
    case 'fixedButton':
      return fillText(text.refusedFixedButton, {
        action: named(refusal.action),
        key: refusal.key,
        use: text[FIXED_USE[refusal.code]],
      });
    case 'screenOnly':
      return fillText(text.refusedScreenOnly, { action: named(refusal.action) });
    case 'plainKey':
      return fillText(text.refusedPlainKey, { action: named(refusal.action) });
    case 'duplicate':
      return fillText(text.refusedDuplicate, { action: named(refusal.action) });
    case 'missingGate':
      return fillText(text.refusedMissingGate, { action: named(refusal.action) });
    case 'gateKey':
      return fillText(text.refusedGateKey, { action: named(refusal.action) });
    case 'storedInvalid':
      return fillText(text.refusedStoredInvalid, { action: named(refusal.action) });
    case 'browserModifier':
      return fillText(text.refusedBrowserModifier, { modifier: MODIFIERS[refusal.modifier] });
    case 'browserKey':
      return fillText(text.refusedBrowserKey, { use: refusal.use });
    case 'unknownKey':
    case 'unknownModifier':
    case 'modifierItself':
      return text.refusedKey;
    case 'twoModifiers':
      return text.refusedTwoModifiers;
    case 'unknownAction':
    case 'alternatives':
      return text.refusedInvalid;
    case 'notStored':
      return text.refusedNotStored;
    case 'notRead':
      return text.refusedNotRead;
    case 'unreadable':
      return text.refusedUnreadable;
    default:
      // Unreachable while every `why` has a case; a new one fails to type-check here.
      return refusal satisfies never;
  }
};
