import magazineModel from '../../../../packages/skelly-assets/built/skelly.firearms/gungen/magazine_stanag_30.model.json' with {
  type: 'json',
};
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const magazine = magazineModel.gun;

// The press check and the port cover by eye: the AR in hand with a full magazine fitted, so one rack puts brass in
// the chamber to show. A rack or a shot springs the cover open; it stays open through a save and a load, until the
// press check or the gun ring's shut-cover emote shuts it.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'presschecklook',
        site: 'testHouseAmalgam',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'rifle', item: 'rifle_assault', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
          {
            id: 'magazine',
            item: 'magazine_stanag_30',
            cartridges: Array.from({ length: magazine.capacity }, () => 'cartridge_5_d_56x45'),
            destination: { kind: 'slot', parent: 'rifle', slot: 'magazine' },
          },
        ],
      }),
    ),
  ],
};
