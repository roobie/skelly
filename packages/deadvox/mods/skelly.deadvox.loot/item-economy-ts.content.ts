import { itemEconomy } from '../../../../tools/content/lib/economy.ts';
import workshopFamily from '../../../mods/skelly.basic-recipes/workshop-family.content.ts';

export default {
  itemEconomy: itemEconomy(workshopFamily.items),
};
