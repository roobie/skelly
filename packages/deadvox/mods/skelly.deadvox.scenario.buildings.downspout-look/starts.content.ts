import { buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.json' with { type: 'json' };

// Noon, so the steel's wear steps read in flat daylight. A light pack with an empty jerry can puts the climber
// between what the worn segment bears and what a sound one does, so the same climb holds on one pipe and tears the
// other.
export default {
  starts: buildingLookStarts(layout.layouts, [
    { id: 'pack', item: 'school_backpack', count: 1, destination: { kind: 'worn' } },
    { id: 'can', item: 'jerry_can', destination: { kind: 'pocket', parent: 'pack', pocket: 0 } },
  ]).map(notSiteDefault),
};
