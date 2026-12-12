import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const spares = [
  { item: 'exciter_brush_set', pos: [-13, 42, -6] },
  { item: 'governor_linkage', pos: [-11, 42, -6] },
  { item: 'field_fuse', pos: [-9, 42, -6] },
  { item: 'bearing_oiler', pos: [-7, 42, -6] },
] as const;

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'plantinstrumentslook',
        site: 'plantInstrumentsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          {
            id: 'control',
            item: 'instrument_fixture_control',
            condition: 1,
            destination: { kind: 'hand', role: 'off' },
          },
          ...spares.map(({ item, pos }) => ({ id: item, item, destination: { kind: 'pile', pos } }) as const),
        ],
      }),
    ),
  ],
};
