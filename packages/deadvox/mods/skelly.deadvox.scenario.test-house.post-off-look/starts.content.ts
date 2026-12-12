import { fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'postofflook',
        site: 'testHouseLightLook',
        startTimeGameTimeOfDay: '18:00',
      }),
    ),
  ],
};
