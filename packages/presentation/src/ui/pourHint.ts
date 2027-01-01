// The hint for a held vessel: pouring at an aimed filler, a generator's or a vehicle's, or filling from aimed liquid.
import type { Inventory } from '@skelly/engine/inventory';
import type { createCommandRouter } from '@skelly/engine/session';
import type { InteractionTarget } from '@skelly/engine/sim';
import { coreLabel } from '@skelly/engine/text';
import { type CableHintSources, heldHands, heldLine } from './cableHint.ts';
import { type HintText, hintHtml as html } from './keyCap.ts';

export interface PourHintSources extends Pick<CableHintSources, 'text' | 'keys' | 'refused'> {
  readonly liquidOffer: ReturnType<typeof createCommandRouter>['offeredLiquid'];
  readonly inventory: Inventory;
}

/**
 * What each hand's held vessel can do with this aim, over `under`, the line the target has anyway; undefined when
 * neither hand's press would pour or fill.
 */
export const pourHint = (
  sources: PourHintSources,
  target: InteractionTarget | undefined,
  under: () => HintText | undefined,
): HintText | undefined => {
  const lines = heldHands(sources).flatMap(({ hand, key }) => {
    const decision = sources.liquidOffer(hand, target);
    return decision
      ? [
          heldLine(
            sources,
            key,
            coreLabel(sources.inventory.registry, decision.kind === 'pour' ? 'pour' : 'fill'),
            decision.refusal,
          ),
        ]
      : [];
  });
  if (lines.length === 0) {
    return undefined;
  }
  const joined = lines.reduce((all, line) => html`${all} · ${line}`);
  const beneath = under();
  return beneath === undefined ? joined : html`${joined} · ${beneath}`;
};
