import { buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.json' with { type: 'json' };

// Noon, so boards, gaps and disorder read in flat daylight.
export default { starts: buildingLookStarts(layout.layouts).map(notSiteDefault) };
