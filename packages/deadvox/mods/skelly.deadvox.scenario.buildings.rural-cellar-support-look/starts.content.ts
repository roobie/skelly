import { buildingLookStarts } from '../../../../tools/content/lib/building-look.ts';
import layout from './layouts.json' with { type: 'json' };

export default {
  starts: buildingLookStarts(layout.layouts, [
    { id: 'lamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } },
  ]),
};
