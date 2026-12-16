import { day, look, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import gauntlet from '../skelly.deadvox.scenario.gauntlet.start/starts.json' with { type: 'json' };

const [start] = gauntlet.starts;
if (!start) {
  throw new Error('No gauntlet start for the reticle look');
}

// The LPVO's reticle by eye at every scene render scale: the rifle comes scoped and in hand on the rooftop, so
// aiming at the open sky puts the reticle over a plain field. The iron sights come off so only the LPVO's sight
// picture shows. The scale stays the tester's own menu choice.
const row = look(start, { id: 'gauntletreticlelook', startTimeGameTimeOfDay: day.noonGameTimeOfDay });
const scopedRifle = [
  {
    id: 'rifle',
    item: 'rifle_assault',
    condition: 1,
    destination: { kind: 'hand', role: 'dominant' },
    emptySlots: ['upper.rail.1', 'handguard.rail.35'],
  },
  {
    id: 'lpvo',
    item: 'optic_lpvo_1_6x',
    condition: 1,
    destination: { kind: 'slot', parent: 'rifle', slot: 'upper.rail.7' },
  },
] as const;

export default { starts: [notSiteDefault({ ...row, kit: [...row.kit, ...scopedRifle] })] };
