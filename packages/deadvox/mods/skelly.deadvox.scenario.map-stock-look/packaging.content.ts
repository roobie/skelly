import { BOTTLE, TABLET, TABLET_FORM } from './templates.content.ts';

// Packaged stock of the look's own, so the look does not depend on what the production content packages: a tablet
// that comes in a bottle, as loot spawns it.
const countLine = '{count} look tablets';

export default {
  forms: [{ id: TABLET_FORM, name: 'Look tablets', countLine }],
  items: [
    {
      id: TABLET,
      name: 'Look tablet',
      category: 'medical',
      weight: 1,
      workInProgress: false,
      volumeCm3: 1,
      size: [1, 1],
      stack: 20,
      form: TABLET_FORM,
      model: 'painkillers',
      packaging: { holder: BOTTLE, count: 20 },
      analgesic: {
        takeSimSeconds: 1,
        reliefPerDose: 1,
        maxRelief: 1,
        onsetGameMinutes: 1,
        peakGameMinutes: 1,
        fadeGameMinutes: 1,
      },
    },
    {
      id: BOTTLE,
      name: 'Look bottle',
      category: 'bag',
      weight: 5,
      workInProgress: false,
      size: [1, 1],
      model: 'painkillers',
      container: {
        pockets: [{ layout: 'pile', handlingSimSeconds: 0 }],
        holds: { forms: [TABLET_FORM], oneKind: true },
        maxVolumeCm3: 40,
      },
    },
  ],
};
