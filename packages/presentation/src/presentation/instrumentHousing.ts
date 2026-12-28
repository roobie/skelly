/**
 * The dark housing around an instrument's picture. It is a page element over the drawn world, so it covers what the
 * instrument does not show whatever the post effects do, and the game's own screen text stays above it.
 */

import type { Instrument } from '@skelly/engine/session';
import { instrumentFrame } from '../vehicle/instrumentView.ts';

/** Covers all of the screen but the picture of `field` on a screen of `aspect`; hidden with no instrument. */
export const showInstrumentHousing = (
  housing: HTMLElement,
  field: Instrument['field'] | undefined,
  aspect: number,
): void => {
  housing.hidden = !field;
  if (field) {
    const { width, height } = instrumentFrame(field, aspect);
    housing.style.setProperty('--picture-width', `${width * 100}%`);
    housing.style.setProperty('--picture-height', `${height * 100}%`);
  }
};
