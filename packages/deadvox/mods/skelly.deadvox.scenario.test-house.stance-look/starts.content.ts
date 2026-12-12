import cylinderModel from '../../../../packages/skelly-assets/built/skelly.firearms/gungen/revolver.model.json' with {
  type: 'json',
};
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

const cylinder = cylinderModel.gun.revolver;

export default {
  starts: [
    fixture({
      id: 'stancelook',
      site: 'testHouseStanceLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        {
          id: 'revolver',
          item: 'revolver_357',
          condition: 1,
          cylinder: {
            chambers: Array.from(
              { length: cylinder.chambers },
              () => ({ state: 'round', roundType: 'cartridge_357_h_magnum' }) as const,
            ),
            aligned: 0,
            open: false,
            cocked: false,
          },
          destination: { kind: 'hand', role: 'dominant' },
        },
        {
          id: 'rounds',
          item: 'cartridge_357_h_magnum',
          count: 50,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
        },
      ],
    }),
  ],
} as const;
