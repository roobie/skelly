import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'savedbodylook',
        site: 'testHouseSavedBodyLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          {
            id: 'revolver',
            item: 'revolver_357',
            condition: 1,
            cylinder: {
              chambers: Array.from(
                { length: 6 },
                () => ({ state: 'round', roundType: 'cartridge_357_h_magnum' }) as const,
              ),
              aligned: 0,
              open: false,
              cocked: true,
            },
            destination: { kind: 'hand', role: 'dominant' },
          },
        ],
      }),
    ),
  ],
};
