import type { Inventory } from '@skelly/engine/inventory';
import type { createSession } from '@skelly/engine/session';
import type { InteractionTarget } from '@skelly/engine/sim';
import { coreLabel } from '@skelly/engine/text';
import { FILLER_PART } from '@skelly/engine/world';
import { type CableHintSources, heldHands, heldLine } from './cableHint.ts';
import { type HintText, hintHtml as html } from './keyCap.ts';

export interface PourHintSources extends Pick<CableHintSources, 'text' | 'keys'> {
  readonly pours: ReturnType<typeof createSession>['pours'];
  readonly inventory: Inventory;
}

/**
 * What each hand's held vessel can do at an aimed filler, under the piece's switch line; undefined when the aim is
 * elsewhere or neither hand holds anything to pour.
 */
export const pourHint = (
  sources: PourHintSources,
  { entity, part }: Extract<InteractionTarget, { kind: 'furniture' }>,
  piece: { name: () => HintText; switchHint: () => HintText | undefined },
): HintText | undefined => {
  if (part !== FILLER_PART) {
    return undefined;
  }
  const lines = heldHands(sources).flatMap(({ hand, key }) => {
    const admission = sources.pours.fillerAdmission(hand, entity);
    return admission ? [heldLine(sources, key, coreLabel(sources.inventory.registry, 'pour'), admission.refusal)] : [];
  });
  if (lines.length === 0) {
    return undefined;
  }
  const joined = lines.reduce((all, line) => html`${all} · ${line}`);
  return html`${joined} · ${piece.switchHint() ?? piece.name()}`;
};
