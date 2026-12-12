import { fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The window covers by eye at night: the room in `layouts.jsonnet`, `test_house_window_kit`, with an oil lamp lit on
// its floor in the middle of the room, in blocks. The common kit already knows the window cover recipes, and the
// fixture's top skills mean no recipe refuses for skill.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'windowkitlook',
        site: 'testHouseWindowKitLook',
        startTimeGameTimeOfDay: '22:00',
        kit: [
          ...fixtureBase.kit,
          { id: 'roomlamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-16, 42, 36] } },
        ],
      }),
    ),
  ],
};
