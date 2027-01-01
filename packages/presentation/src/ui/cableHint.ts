import type { ScreenText } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/input';
import type { Inventory, Item } from '@skelly/engine/inventory';
import type { createSession } from '@skelly/engine/session';
import { dominantSide, type InteractionTarget, offSide } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import { type BlockEntity, socketOf } from '@skelly/engine/world';
import { fillHint, type HintText, hintHtml as html, type KeyLabels, keyCap } from './keyCap.ts';

export interface CableHintSources {
  readonly cables: ReturnType<typeof createSession>['cables'];
  readonly inventory: Inventory;
  readonly text: ScreenText['interaction'];
  readonly keys: KeyLabels;
  /** Takes each reason a line says, so the prompt marks that line for the refused press instead of repeating it. */
  readonly refused: (reason: string) => void;
}

type Hand = 'left' | 'right';
type FurniturePart = Extract<InteractionTarget, { kind: 'furniture' }>['part'];

export const heldHands = ({
  inventory,
}: Pick<CableHintSources, 'inventory'>): { hand: Hand; item: Item; key: string }[] =>
  [
    { hand: dominantSide(inventory.character), key: 'hand.use-dominant' },
    { hand: offSide(inventory.character), key: 'hand.use-off' },
  ].flatMap(({ hand, key }) => {
    const item = inventory.hands[hand];
    return item ? [{ hand, item, key }] : [];
  });

/** A held key on the piece, or why it would be refused. */
export const heldLine = (
  { text, keys, refused }: Pick<CableHintSources, 'text' | 'keys' | 'refused'>,
  binding: string,
  action: string,
  refusal: string | undefined,
): HintText => {
  if (refusal === undefined) {
    return fillHint(text.hold, { key: keyCap(keys, binding), action });
  }
  refused(refusal);
  return fillText(text.blocked, { action, reason: refusal });
};

/** The one coil a hint offers: the lead's if there is one, else the dominant hand's before the off hand's. */
const plugLine = (sources: CableHintSources, entity: BlockEntity, part: FurniturePart): HintText | undefined => {
  const { inventory, cables } = sources;
  const lead = inventory.entities.leadPiece()?.lead.itemUid;
  const coil = heldHands(sources).find(({ item }) =>
    lead === undefined ? inventory.registry.items.get(item.type)?.cable : item.uid === lead,
  );
  const plan = coil && cables.plugAdmission(coil.hand, coil.item, entity, part);
  return (
    plan &&
    heldLine(
      sources,
      coil.key,
      actionText(inventory.registry).cables.plug,
      'refusal' in plan ? plan.refusal : undefined,
    )
  );
};

const unplugLine = (sources: CableHintSources, entity: BlockEntity, part: FurniturePart): HintText | undefined => {
  const socket = socketOf(part);
  if (socket === undefined || !part!.startsWith('plug:')) {
    return undefined;
  }
  const work = sources.cables.unplugAdmission(entity, socket);
  const label = actionText(sources.inventory.registry).cables.unplug;
  return heldLine(sources, 'world.interact', label, 'refusal' in work ? work.refusal : undefined);
};

const pairLine = (sources: CableHintSources, entity: BlockEntity): HintText | undefined => {
  const remote = heldHands(sources).find(({ item }) => sources.inventory.registry.items.get(item.type)?.remote);
  const pairing = remote && sources.cables.pairAdmission(remote.hand, remote.item, entity);
  return pairing && heldLine(sources, remote.key, pairing.label, pairing.refusal);
};

/**
 * What the hands can do with a cable or a remote at the aimed piece, under its name; undefined when they can do
 * nothing there. A switch box aimed with a remote keeps the line its switch would show.
 */
export const cableHint = (
  sources: CableHintSources,
  { entity, part }: Extract<InteractionTarget, { kind: 'furniture' }>,
  piece: { name: () => HintText; switchHint: () => HintText | undefined },
): HintText | undefined => {
  const pair = pairLine(sources, entity);
  const lines = [plugLine(sources, entity, part), unplugLine(sources, entity, part), pair].filter(
    (line) => line !== undefined,
  );
  if (lines.length === 0) {
    return undefined;
  }
  const switching = pair === undefined ? undefined : piece.switchHint();
  const joined = lines.reduce((all, line) => html`${all} · ${line}`);
  return switching ? html`${joined} · ${switching}` : html`${joined} · ${piece.name()}`;
};
