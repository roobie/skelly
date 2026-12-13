import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import fireEngine from '../fire-engine.json' with { type: 'json' };
import militaryTruck from '../military-truck.json' with { type: 'json' };
import troopCarrier from '../troop-carrier.json' with { type: 'json' };
import vehicles from '../vehicles.json' with { type: 'json' };

const release = consumed('skelly.ground-vehicles', [vehicles, troopCarrier, fireEngine, militaryTruck]);

export const releasedFiles = release.files;

export default {
  sources: [
    ...release.sources,
    {
      title: '80 CC0 RPG SFX',
      url: 'https://opengameart.org/content/80-cc0-rpg-sfx',
      author: 'rubberduck',
      licence: 'CC0-1.0',
      download: '80-CC0-RPG-SFX.zip',
      files: [
        'assets/audio/door-open-01.ogg',
        'assets/audio/door-open-02.ogg',
        'assets/audio/door-open-03.ogg',
        'assets/audio/door-close-01.ogg',
        'assets/audio/door-close-02.ogg',
        'assets/audio/door-close-03.ogg',
      ],
      changes: 'Copied from skelly.structures, which selected and converted them to 24 kHz mono Opus in Ogg containers',
    },
  ],
};
