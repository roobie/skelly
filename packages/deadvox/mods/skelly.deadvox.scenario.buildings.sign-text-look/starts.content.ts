import { buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.content.ts';

export default { starts: buildingLookStarts(layout.layouts).map(notSiteDefault) };
