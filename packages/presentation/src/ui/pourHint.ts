// The hint at a filler a held vessel can pour into, a generator's or a vehicle's.
import type { Inventory } from '@skelly/engine/inventory';
import { type createSession, fillerEndOf } from '@skelly/engine/session';
import type { InteractionTarget } from '@skelly/engine/sim';
import { coreLabel } from '@skelly/engine/text';
import { type CableHintSources, heldHands, heldLine } from './cableHint.ts';
import { type HintText, hintHtml as html } from './keyCap.ts';

export interface PourHintSources extends Pick<CableHintSources, 'text' | 'keys'> {
  readonly pours: ReturnType<typeof createSession>['pours'];
  readonly inventory: Inventory;
}

/**
 * What each hand's held vessel can do at an aimed filler, over `under`, the line the target has anyway; undefined when
 * the aim is elsewhere or neither hand holds anything to pour.
 */
export const pourHint = (
  sources: PourHintSources,
  target: InteractionTarget,
  under: () => HintText | undefined,
): HintText | undefined => {
  const end = fillerEndOf(target);
  if (!end) {
    return undefined;
  }
  const lines = heldHands(sources).flatMap(({ hand, key }) => {
    const admission = sources.pours.fillerAdmission(hand, end);
    return admission ? [heldLine(sources, key, coreLabel(sources.inventory.registry, 'pour'), admission.refusal)] : [];
  });
  if (lines.length === 0) {
    return undefined;
  }
  const joined = lines.reduce((all, line) => html`${all} · ${line}`);
  return html`${joined} · ${under()}`;
};
