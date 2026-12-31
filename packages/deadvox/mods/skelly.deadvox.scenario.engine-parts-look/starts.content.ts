import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the player's back the wrench is in reach at every car, and both hands are free.
const inPack = { kind: 'pocket', parent: 'pack', pocket: 0 } as const;
// Each car's missing part, by its near front quarter. Pile positions count half-metre cells.
const spares = (
  [
    ['starter_motor_light', -15],
    ['fuel_pump_light', -5],
    ['drive_belt_light', 5],
  ] as const
).map(([item, z]) => ({ id: `spare_${item}`, item, destination: { kind: 'pile', pos: [3, 42, z] } }) as const);

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'enginepartslook',
        site: 'enginePartsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'wrench', item: 'wrench', destination: inPack },
          ...spares,
        ],
      }),
    ),
  ],
};
