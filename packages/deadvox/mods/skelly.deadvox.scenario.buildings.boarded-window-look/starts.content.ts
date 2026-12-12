import { boardingBat, buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.json' with { type: 'json' };

// Noon, so glass, boards and the worn boards' wear read in flat daylight, with a bat in hand to beat
// the worn boarding in.
export default { starts: buildingLookStarts(layout.layouts, [boardingBat]).map(notSiteDefault) };
