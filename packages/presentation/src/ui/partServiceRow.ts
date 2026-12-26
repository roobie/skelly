// One part service as the Work on screen reviews it, whichever kind of model it is worked on.
import type { Registry, ScreenText } from '@skelly/engine/content';
import { conditionBand, type PartServiceOption, type SpareWhere } from '@skelly/engine/inventory';
import { fillText } from '@skelly/engine/text';
import { type CraftRow, craftingText, craftTime } from './craftReadout.ts';

const spareWhereText = (where: SpareWhere, text: ScreenText['crafting']): string => {
  switch (where.kind) {
    case 'hand':
      return text.spareInHand;
    case 'worn':
      return text.spareWorn;
    case 'ground':
      return text.spareOnGround;
    case 'in':
      return fillText(text.spareIn, { container: where.container });
    default:
      throw new Error('Unknown spare place');
  }
};

/** The row of a part service the command owner offers, which owns its feasibility and refusal. */
export const partServiceRow = (registry: Registry, option: PartServiceOption): CraftRow => {
  const text = craftingText(registry);
  const itemName = registry.items.get(option.part.type)!.name;
  const { condition } = option.part;
  return {
    id: `part:${option.slot}:${option.operation}:${option.part.type}${option.itemUid === undefined ? '' : `:${option.itemUid}`}`,
    name: itemName,
    itemName,
    kind: option.operation === 'fit' ? 'fit_part' : 'remove_part',
    length: craftTime(option.timeGameMinutes, text),
    part: {
      slot: option.slot,
      ...(condition === undefined ? {} : { condition: conditionBand(registry, condition) }),
    },
    ...(option.where ? { where: spareWhereText(option.where, text) } : {}),
    reason: option.refusal,
    ...(option.somebody ? { somebody: true } : {}),
    components: [],
    qualities: option.qualities.map(({ quality, required, best }) => ({ name: quality, required, best })),
    skills: option.skills.map(({ skill, required, available }) => ({
      name: registry.skills.get(skill)!.name,
      required,
      available,
    })),
    workstation: null,
  };
};
