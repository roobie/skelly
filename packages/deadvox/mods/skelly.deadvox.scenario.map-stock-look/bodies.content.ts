import gauntlet from '../skelly.deadvox.scenario.gauntlet.city/gauntlet.json' with { type: 'json' };
import { CORPSE } from './templates.content.ts';

const source = gauntlet.furniture.find(({ id }) => id === 'gauntlet_dead_special_ops')!;

export default { furniture: [{ ...source, id: CORPSE }] };
