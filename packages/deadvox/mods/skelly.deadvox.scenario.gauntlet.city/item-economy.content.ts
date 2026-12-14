import { itemEconomy } from '../../../../tools/content/lib/economy.ts';
import gauntlet from './gauntlet.json' with { type: 'json' };

export default { itemEconomy: itemEconomy(gauntlet.items) };
