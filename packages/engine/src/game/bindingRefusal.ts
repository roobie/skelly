// Why a binding or the stored set of them is refused: the facts, which the controls page words from content, and
// the wording developers read from content validation.

import type { Binding, FixedButton, Modifier } from '../core/inputActions.ts';

export type Refusal =
  | {
      readonly why:
        | 'unknownAction'
        | 'alternatives'
        | 'unknownKey'
        | 'unknownModifier'
        | 'modifierItself'
        | 'twoModifiers'
        | 'notStored'
        | 'notRead'
        | 'unreadable';
    }
  | { readonly why: 'browserKey'; readonly code: string; readonly use: string }
  | { readonly why: 'browserModifier'; readonly modifier: Modifier }
  | {
      readonly why: 'plainKey' | 'duplicate' | 'missingGate' | 'gateKey' | 'screenOnly' | 'storedInvalid';
      readonly action: string;
    }
  | {
      readonly why: 'fixedButton';
      readonly action: string;
      readonly code: FixedButton['code'];
      /** The button as the key labels name it. */
      readonly key: string;
    }
  | { readonly why: 'conflict'; readonly action: string; readonly other: string };

export const MODIFIER_NAMES: Readonly<Record<Modifier, string>> = {
  ctrl: 'Ctrl',
  meta: 'Cmd/Meta',
  alt: 'Alt',
  shift: 'Shift',
};

const PLAIN: Readonly<Record<string, string>> = {
  unknownAction: 'Unknown action',
  alternatives: 'Invalid binding alternatives',
  unknownKey: 'Unknown physical key',
  unknownModifier: 'Unknown modifier',
  modifierItself: 'A modifier cannot modify itself',
  twoModifiers: 'Choose at most one modifier',
  notStored: 'The browser could not store the change',
  notRead: 'The stored keys could not be read, so nothing was changed',
  unreadable: 'Keyboard preferences could not be read',
};
const OF_ACTION = {
  plainKey: 'requires an unmodified, non-modifier key',
  duplicate: 'duplicate alternative',
  missingGate: 'missing gate',
  gateKey: 'cannot share its gate key',
  screenOnly: 'works only on screens, where the mouse moves the cursor',
  storedInvalid: 'invalid stored binding',
} as const;

/** The refusal in words, naming actions by their descriptions among `bindings`. */
export const refusalText = (refusal: Refusal, bindings: readonly Pick<Binding, 'id' | 'description'>[]): string => {
  const named = (id: string) => bindings.find((binding) => binding.id === id)?.description ?? id;
  switch (refusal.why) {
    case 'browserKey':
      return refusal.use;
    case 'browserModifier':
      return `${MODIFIER_NAMES[refusal.modifier]} is browser-owned, not a game binding`;
    case 'conflict':
      return `${named(refusal.action)} conflicts with ${named(refusal.other)}`;
    case 'fixedButton':
      return `${named(refusal.action)}: ${refusal.key} is taken by a fixed pointer gesture`;
    case 'plainKey':
    case 'duplicate':
    case 'missingGate':
    case 'gateKey':
    case 'screenOnly':
    case 'storedInvalid':
      return `${named(refusal.action)}: ${OF_ACTION[refusal.why]}`;
    default:
      return PLAIN[refusal.why]!;
  }
};
