import { boardingBat, buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.json' with { type: 'json' };

// Noon, so the boards and the leaf's wear steps read in flat daylight, with a bat in hand to break the leaf.
export default { starts: buildingLookStarts(layout.layouts, [boardingBat]).map(notSiteDefault) };
