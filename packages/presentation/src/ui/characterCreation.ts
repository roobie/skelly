import type { HandSide } from '@skelly/engine/inventory';

/** The choices a new character is made with, read when the player confirms. */
export interface CharacterCreation {
  readonly element: HTMLFieldSetElement;
  readonly handedness: () => HandSide;
}

/** Copies the first-entry creation fields, so every new character is asked the same way and its own default. */
export const characterCreation = (template: HTMLFieldSetElement): CharacterCreation => {
  const element = template.cloneNode(true) as HTMLFieldSetElement;
  element.id = 'reentry-character-options';
  element.hidden = false;
  const hand = element.querySelector<HTMLSelectElement>('select')!;
  hand.id = 'reentry-dominant-hand';
  element.querySelector('label')!.htmlFor = hand.id;
  hand.value = [...hand.options].find((option) => option.defaultSelected)!.value;
  return {
    element,
    handedness: (): HandSide => {
      if (hand.value !== 'left' && hand.value !== 'right') {
        throw new Error('Invalid dominant hand');
      }
      return hand.value;
    },
  };
};
