import { boardingBat, buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts.content.ts';

// The office stands unlit inside, so the check starts with a lit worn lamp and a bat for the surveyors.
const lamp = { id: 'lamp', item: 'headlamp', lit: true, destination: { kind: 'worn' } } as const;

export default { starts: buildingLookStarts(layout.layouts, [lamp, boardingBat]).map(notSiteDefault) };
